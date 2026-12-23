import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FileContentDto, FileMoveRequest, FileTreeDto, FileWriteRequest } from "../api/contracts";
import type { ProjectService } from "../projects/ProjectService";
import { resolveProjectPath } from "../projects/pathGuard";
import { redactSecrets } from "../security/redact";

const DEFAULT_MAX_BYTES = 1_048_576;
const SECRET_PART = /(^|[._-])(\.env(?:\.|$)|secrets?|credentials?|token|private|id_rsa|id_ed25519|\.npmrc|\.pypirc)([._-]|$)/i;

/** Project file operations with traversal, link, Git metadata, and secret-path checks. */
export class FileManager {
  readonly maxFileBytes: number;
  constructor(private readonly projects: ProjectService, private readonly approvalGate: { requestGateApproval(request: { correlationId: string; projectId?: string; summary: string; detail: string }): Promise<boolean> }, maxFileBytes = parseLimit(process.env.AIC_FILE_MAX_BYTES)) {
    if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || maxFileBytes > 16 * 1024 * 1024) throw new Error("File size limit must be between 1 byte and 16 MiB.");
    this.maxFileBytes = maxFileBytes;
  }

  async tree(projectId: string, relative = ""): Promise<FileTreeDto> {
    const project = this.requireProject(projectId);
    const release = await this.projects.lock.acquire(projectId, "read");
    try {
      const dir = relative ? await this.safePath(project.path, relative) : project.path;
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Requested path is not a safe project directory.");
      const entries = await readdir(dir, { withFileTypes: true });
      const items = [];
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const childPath = relative ? `${relative.replace(/[\\/]$/, "")}/${entry.name}` : entry.name;
        if (this.isProtected(childPath)) continue;
        const absolute = await this.safePath(project.path, childPath);
        const child = await lstat(absolute);
        if (child.isSymbolicLink()) continue;
        if (child.isDirectory()) items.push({ name: entry.name, path: childPath, kind: "directory" as const });
        else if (child.isFile()) items.push({ name: entry.name, path: childPath, kind: "file" as const, size: child.size });
      }
      return { projectId, path: relative, entries: items };
    } finally { release(); }
  }

  async read(projectId: string, relative: string): Promise<FileContentDto> {
    const project = this.requireProject(projectId);
    this.assertAllowed(relative);
    const release = await this.projects.lock.acquire(projectId, "read");
    try {
      const absolute = await this.safePath(project.path, relative);
      const info = await lstat(absolute);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Only regular project files can be read.");
      if (info.size > this.maxFileBytes) throw new Error(`File exceeds the configured ${this.maxFileBytes}-byte limit.`);
      const buffer = await readFile(absolute);
      if (buffer.includes(0)) throw new Error("Binary files cannot be displayed by the file manager.");
      return { projectId, path: relative, content: redactSecrets(buffer.toString("utf8")), size: buffer.byteLength };
    } finally { release(); }
  }

  async write(projectId: string, request: FileWriteRequest): Promise<FileContentDto> {
    const project = this.requireProject(projectId);
    this.assertAllowed(request.path);
    const bytes = Buffer.byteLength(request.content, "utf8");
    if (bytes > this.maxFileBytes) throw new Error(`File exceeds the configured ${this.maxFileBytes}-byte limit.`);
    const release = await this.projects.lock.acquire(projectId, "write");
    try {
      const absolute = await this.safePath(project.path, request.path);
      const existing = await lstat(absolute).catch((cause: NodeJS.ErrnoException) => cause.code === "ENOENT" ? undefined : Promise.reject(cause));
      if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error("Only regular project files can be edited.");
      if (request.expectedSize !== undefined && (existing?.size ?? 0) !== request.expectedSize) throw new Error("File changed since it was opened; reload before saving.");
      const parent = path.dirname(absolute);
      await mkdir(parent, { recursive: true });
      await this.safePath(project.path, request.path);
      await writeFile(absolute, request.content, { encoding: "utf8", flag: "w", mode: 0o600 });
      return { projectId, path: request.path, content: redactSecrets(request.content), size: bytes };
    } finally { release(); }
  }

  async move(projectId: string, request: FileMoveRequest): Promise<void> {
    const project = this.requireProject(projectId);
    this.assertAllowed(request.path); this.assertAllowed(request.destination);
    const release = await this.projects.lock.acquire(projectId, "write");
    try {
      const source = await this.safePath(project.path, request.path);
      const destination = await this.safePath(project.path, request.destination);
      const info = await lstat(source);
      if (info.isSymbolicLink()) throw new Error("Links cannot be moved by the file manager.");
      if (await lstat(destination).then(() => true, (cause: NodeJS.ErrnoException) => cause.code === "ENOENT" ? false : Promise.reject(cause))) throw new Error("Destination already exists.");
      const parent = path.dirname(destination); await mkdir(parent, { recursive: true }); await this.safePath(project.path, request.destination);
      const approved = await this.approvalGate.requestGateApproval({ correlationId: randomUUID(), projectId, summary: `Move project file ${request.path}`, detail: `Move ${request.path} to ${request.destination}. Destination must not exist.` });
      if (!approved) throw new Error("File move was not approved.");
      await rename(source, destination);
    } finally { release(); }
  }

  async delete(projectId: string, relative: string, requestId: string): Promise<boolean> {
    const project = this.requireProject(projectId);
    this.assertAllowed(relative);
    const release = await this.projects.lock.acquire(projectId, "write");
    try {
      const absolute = await this.safePath(project.path, relative);
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) throw new Error("Links cannot be deleted by the file manager.");
      const approved = await this.approvalGate.requestGateApproval({ correlationId: requestId, projectId, summary: `Delete project ${info.isDirectory() ? "directory" : "file"} ${relative}`, detail: `Permanently delete ${relative}${info.isDirectory() ? " and all of its contents" : ""}.` });
      if (!approved) return false;
      await rm(absolute, { recursive: info.isDirectory(), force: false });
      return true;
    } finally { release(); }
  }

  private requireProject(id: string) { const project = this.projects.list().find((item) => item.id === id && !item.archivedAt); if (!project) throw new Error("Project was not found or is archived."); return project; }
  private assertAllowed(relative: string): void { if (!relative || this.isProtected(relative)) throw new Error("This path is protected from file-manager access."); }
  private isProtected(relative: string): boolean { const parts = relative.split(/[\\/]/); return parts.some((part) => part === ".git" || SECRET_PART.test(part)); }
  private safePath(root: string, relative: string): Promise<string> { this.assertAllowed(relative); return resolveProjectPath(root, relative); }
}

function parseLimit(value: string | undefined): number { if (!value) return DEFAULT_MAX_BYTES; const limit = Number(value); if (!Number.isSafeInteger(limit)) throw new Error("AIC_FILE_MAX_BYTES must be a positive integer."); return limit; }
