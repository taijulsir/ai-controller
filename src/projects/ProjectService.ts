import { randomUUID } from "node:crypto";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { BranchDto, CreateProjectRequest, DeleteProjectRequest, DiffDto, GitAction, GitLogEntryDto, ProjectDto, ProjectStatusDto } from "../api/contracts";
import type { ApprovalGateRequest } from "../approval/types";
import type { IApprovalGate } from "../gitorchestration/interfaces";
import { GitAdapter } from "../git/GitAdapter";
import { GitCommandRunner } from "../git/GitCommandRunner";
import type { IRepositoryRegistry } from "../repositories/interfaces";
import { Database } from "../store/Database";
import { isPathWithin, resolveContainedDirectory, resolveProjectPath } from "./pathGuard";
import { ProjectLock, sharedProjectLock } from "./ProjectLock";

const APPROVAL_ACTIONS = new Set<GitAction>([
  "commit", "push", "force-push", "merge", "rebase", "discard", "pr", "branch-delete",
]);

export interface ProjectServiceOptions {
  projectsRoot?: string;
  commandRunner?: GitCommandRunner;
  projectLock?: ProjectLock;
}

export interface GitActionContext {
  projectId: string;
  action: GitAction;
  arguments: Readonly<Record<string, string | number | boolean | null>>;
  correlationId?: string;
}

/** SQLite-backed project operations. Git mutations are run only inside an explicit approval callback. */
export class ProjectService {
  readonly projectsRoot: string;
  readonly lock: ProjectLock;
  private readonly commandRunner: GitCommandRunner;

  constructor(
    private readonly database: Database,
    private readonly registry: IRepositoryRegistry,
    private readonly approvalGate: IApprovalGate,
    options: ProjectServiceOptions = {},
  ) {
    this.projectsRoot = path.resolve(options.projectsRoot ?? process.env.AIC_PROJECTS_ROOT ?? path.join(homedir(), "ai-controller-projects"));
    this.commandRunner = options.commandRunner ?? new GitCommandRunner();
    this.lock = options.projectLock ?? sharedProjectLock;
  }

  list(): ProjectDto[] {
    return this.registry.getAllRepositories().map((repository) => {
      const row = this.database.connection.prepare("SELECT remote_url, archived_at FROM projects WHERE id = ?").get(repository.id) as { remote_url: string | null; archived_at: string | null } | undefined;
      return {
        id: repository.id, name: repository.name, path: repository.path, defaultBranch: repository.defaultBranch,
        ...(row?.remote_url ? { remoteUrl: row.remote_url } : {}), ...(row?.archived_at ? { archivedAt: row.archived_at } : {}),
      };
    });
  }

  async create(request: CreateProjectRequest): Promise<ProjectDto> {
    if (request.kind === "register") return this.registerExisting(request);
    return this.clone(request);
  }

  async registerExisting(request: Extract<CreateProjectRequest, { kind: "register" }>): Promise<ProjectDto> {
    const projectPath = await realpath(path.resolve(request.path));
    const projectStat = await stat(projectPath);
    if (!projectStat.isDirectory()) throw new Error("Project path must be a directory.");
    await this.assertGitRepository(projectPath);
    const id = randomUUID();
    this.database.connection.prepare(`
      INSERT INTO projects(id, name, path, default_branch, remote_url, archived_at) VALUES (?, ?, ?, ?, NULL, NULL)
    `).run(id, this.requireText(request.name, "Project name"), projectPath, request.defaultBranch ?? "main");
    this.registry.refresh();
    return this.requireProject(id);
  }

  async clone(request: Extract<CreateProjectRequest, { kind: "clone" }>): Promise<ProjectDto> {
    const name = request.destinationName ?? request.name;
    if (!name || name === "." || name === ".." || /[\\/\0]/.test(name)) throw new Error("Clone destination name is invalid.");
    const remoteUrl = this.validateRemoteUrl(request.url);
    await mkdir(this.projectsRoot, { recursive: true, mode: 0o700 });
    const root = await realpath(this.projectsRoot);
    const destination = path.resolve(root, name);
    if (!isPathWithin(root, destination) || destination === root) throw new Error("Clone destination escapes the projects root.");
    try {
      await stat(destination);
      throw new Error("Clone destination already exists.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await this.commandRunner.run(root, ["clone", "--", remoteUrl, destination]);
    const projectPath = await resolveContainedDirectory(root, destination);
    const id = randomUUID();
    this.database.connection.prepare(`
      INSERT INTO projects(id, name, path, default_branch, remote_url, archived_at) VALUES (?, ?, ?, ?, ?, NULL)
    `).run(id, this.requireText(request.name, "Project name"), projectPath, request.defaultBranch ?? "main", remoteUrl);
    this.registry.refresh();
    return this.requireProject(id);
  }

  archive(projectId: string): ProjectDto {
    const project = this.requireProject(projectId);
    const archivedAt = new Date().toISOString();
    this.database.connection.prepare("UPDATE projects SET archived_at = ? WHERE id = ? AND archived_at IS NULL").run(archivedAt, projectId);
    this.registry.refresh();
    return { ...project, archivedAt };
  }

  async status(projectId: string): Promise<ProjectStatusDto> {
    const release = await this.lock.acquire(projectId, "read");
    try {
      const status = await new GitAdapter(this.registry, projectId, this.commandRunner).status();
      return {
        projectId, branch: status.branch, clean: status.isClean,
        ahead: status.ahead, behind: status.behind,
        changedFiles: status.staged.length + status.unstaged.length + status.untracked.length,
      };
    } finally { release(); }
  }

  async diff(projectId: string, relativePath?: string): Promise<DiffDto[]> {
    const project = this.requireProject(projectId);
    const release = await this.lock.acquire(projectId, "read");
    try {
      const git = new GitAdapter(this.registry, projectId, this.commandRunner);
      const changes = await git.getWorkingTreeChanges();
      if (relativePath !== undefined) await resolveProjectPath(project.path, relativePath);
      const selected = relativePath === undefined
        ? changes
        : changes.filter((change) => path.normalize(change.path) === path.normalize(relativePath));
      const results: DiffDto[] = [];
      for (const change of selected) {
        await resolveProjectPath(project.path, change.path);
        results.push({ path: change.path, diff: await git.getWorkingTreeChangeDiff(change) });
      }
      return results;
    } finally { release(); }
  }

  async history(projectId: string, limit = 50): Promise<GitLogEntryDto[]> {
    const release = await this.lock.acquire(projectId, "read");
    try {
      const commits = await new GitAdapter(this.registry, projectId, this.commandRunner).getCommitHistory(limit);
      return commits.map((commit) => ({ hash: commit.sha, subject: commit.message, author: commit.author, authoredAt: commit.date.toISOString() }));
    } finally { release(); }
  }

  async branches(projectId: string): Promise<BranchDto[]> {
    const release = await this.lock.acquire(projectId, "read");
    try {
      const git = new GitAdapter(this.registry, projectId, this.commandRunner);
      const [names, current] = await Promise.all([git.listBranches(), git.currentBranch()]);
      return names.map((name) => ({ name, current: name === current }));
    } finally { release(); }
  }

  async remove(projectId: string, request: DeleteProjectRequest = {}): Promise<boolean> {
    const project = this.requireProject(projectId);
    const unregisterCorrelationId = randomUUID();
    const unregisterApproved = await this.approvalGate.requestApproval({
      correlationId: unregisterCorrelationId, projectId,
      summary: `Unregister project "${project.name}"`,
      detail: `Remove project ${project.id} from the controller registry. Project files will be kept.`,
    });
    if (!unregisterApproved) return false;

    if (request.deleteFiles) {
      const physicalCorrelationId = randomUUID();
      const physicalApproved = await this.approvalGate.requestApproval({
        correlationId: physicalCorrelationId, projectId,
        summary: `Permanently delete project files for "${project.name}"`,
        detail: `Delete the entire registered directory ${project.path}. This is a separate destructive operation.`,
      });
      if (!physicalApproved) return false;
      const root = await realpath(this.projectsRoot).catch(() => undefined);
      const relative = root ? path.relative(root, project.path) : "";
      if (!root || !isPathWithin(root, project.path) || !relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error("Physical project deletion is allowed only below AIC_PROJECTS_ROOT.");
      }
      const safePath = await resolveContainedDirectory(root, project.path);
      await rm(safePath, { recursive: true, force: false });
    }

    this.database.connection.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
    this.registry.refresh();
    return true;
  }

  async runGitAction<T>(context: GitActionContext, operation: (git: GitAdapter) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const project = this.requireProject(context.projectId);
    const release = await this.lock.acquire(context.projectId, APPROVAL_ACTIONS.has(context.action) ? "write" : "read", signal);
    try {
      if (signal?.aborted) throw new Error("Git action was cancelled.");
      if (APPROVAL_ACTIONS.has(context.action)) {
        const exactArguments: Record<string, unknown> = { ...context.arguments };
        if (context.action === "commit") {
          const status = await new GitAdapter(this.registry, context.projectId, this.commandRunner).status();
          exactArguments.files = [...new Set([...status.staged, ...status.unstaged, ...status.untracked])].sort();
        }
        const request: ApprovalGateRequest = {
          correlationId: context.correlationId ?? randomUUID(), projectId: context.projectId,
          summary: `${context.action} project "${project.name}"`,
          detail: `Exact operation arguments and affected paths:\n${JSON.stringify(exactArguments, null, 2)}`,
        };
        if (!await this.approvalGate.requestApproval(request)) throw new Error("Git operation was denied or no authorized approval was received.");
      }
      return await operation(new GitAdapter(this.registry, context.projectId, this.commandRunner, signal));
    } finally {
      release();
    }
  }

  private requireProject(projectId: string): ProjectDto {
    const repository = this.registry.getRepository(projectId);
    const row = this.database.connection.prepare("SELECT remote_url, archived_at FROM projects WHERE id = ?").get(projectId) as { remote_url: string | null; archived_at: string | null } | undefined;
    if (!row || row.archived_at) throw new Error("Project is not registered or is archived.");
    return {
      id: repository.id, name: repository.name, path: repository.path, defaultBranch: repository.defaultBranch,
      ...(row.remote_url ? { remoteUrl: row.remote_url } : {}),
    };
  }

  private async assertGitRepository(projectPath: string): Promise<void> {
    const gitPath = path.join(projectPath, ".git");
    const info = await stat(gitPath).catch(() => undefined);
    if (!info) throw new Error("Registered project must be a Git working tree.");
  }

  private validateRemoteUrl(value: string): string {
    const url = value.trim();
    const isHttps = /^https:\/\//i.test(url);
    const isSsh = /^ssh:\/\//i.test(url) || /^[^\s/@]+@[^\s/:]+:[^\s]+$/.test(url);
    if (!isHttps && !isSsh) throw new Error("Clone URL must use HTTPS or SSH.");
    if (/\s|[\u0000-\u001f\u007f]/.test(url)) throw new Error("Clone URL contains invalid characters.");
    if (/^https:\/\//i.test(url) || /^ssh:\/\//i.test(url)) {
      const parsed = new URL(url);
      if (!parsed.hostname || parsed.password || parsed.search || parsed.hash || (isHttps && parsed.username)) {
        throw new Error("Clone URL must not contain credentials, query parameters, or fragments.");
      }
    }
    return url;
  }

  private requireText(value: string, label: string): string {
    const text = value.trim();
    if (!text || text.length > 200) throw new Error(`${label} is invalid.`);
    return text;
  }
}
