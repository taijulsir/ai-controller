import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { killProcessTree } from "../process/killTree";
import { redactSecrets } from "../security/redact";
import type { ApprovedCommandRequest, CommandOutput, OsCommandSandbox } from "./ApprovedCommandBroker";
import { isVerifiedWorkerCapabilities, parseWorkerFrame, WORKER_PROTOCOL_VERSION, type WorkerCapabilitiesRequest, type WorkerCommandRequest, type WorkerFrame } from "./workerProtocol";

export interface WslWorkerOptions {
  readonly distribution: string;
  readonly workerPath: string;
  readonly projectsRoot: string;
  readonly executable?: string;
}

export interface WslWorkerTransport {
  request(request: WorkerCapabilitiesRequest | WorkerCommandRequest, signal: AbortSignal): AsyncIterable<WorkerFrame>;
}

/** WSL transport for the fail-closed Linux bubblewrap worker. Provider tasks are not supported by this command adapter. */
export class WslBubblewrapSandbox implements OsCommandSandbox {
  private verified = false;
  constructor(private readonly options: WslWorkerOptions, private readonly testTransport?: WslWorkerTransport) {
    if (!options.distribution.trim() || !options.workerPath.startsWith("/")) throw new Error("WSL distribution and absolute worker path are required.");
    if (!path.win32.isAbsolute(options.projectsRoot)) throw new Error("A Windows projects root is required for the WSL worker.");
  }

  async ready(): Promise<boolean> {
    try {
      const request: WorkerCapabilitiesRequest = { version: WORKER_PROTOCOL_VERSION, requestId: randomUUID(), operation: "capabilities" };
      for await (const frame of this.request(request, new AbortController().signal)) {
        if (frame.type === "capabilities" && isVerifiedWorkerCapabilities(frame.capabilities)) this.verified = true;
      }
      return this.verified;
    } catch { this.verified = false; return false; }
  }

  async *run(request: ApprovedCommandRequest & { signal: AbortSignal; timeoutMs: number }): AsyncIterable<CommandOutput> {
    if (!this.verified) throw new Error("WSL worker isolation has not passed its readiness probe.");
    if (request.signal.aborted) throw new Error("Worker command was cancelled before launch.");
    const projectPath = mapWindowsProjectPath(request.projectPath, this.options.projectsRoot);
    const command: WorkerCommandRequest = {
      version: WORKER_PROTOCOL_VERSION, requestId: randomUUID(), operation: "command", projectId: request.projectId,
      projectPath, executable: request.executable.replace(/\.cmd$|\.exe$/i, ""), args: [...request.args], timeoutMs: request.timeoutMs,
    };
    let completed = false;
    for await (const frame of this.request(command, request.signal)) {
      if (frame.type === "stdout" || frame.type === "stderr") yield { type: frame.type, text: redactSecrets(frame.text) };
      else if (frame.type === "exit") { completed = true; yield { type: "exit", code: frame.code }; }
      else if (frame.type === "error") throw new Error(redactSecrets(frame.message));
    }
    if (!completed) throw new Error("WSL worker exited without a command completion frame.");
  }

  private request(request: WorkerCapabilitiesRequest | WorkerCommandRequest, signal: AbortSignal): AsyncIterable<WorkerFrame> {
    return this.testTransport ? this.testTransport.request(request, signal) : this.invoke(request, signal);
  }

  private async *invoke(request: WorkerCapabilitiesRequest | WorkerCommandRequest, signal: AbortSignal) {
    const executable = this.options.executable ?? "wsl.exe";
    const child = spawn(executable, ["--distribution", this.options.distribution, "--exec", "python3", "-I", this.options.workerPath], {
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    let stderr = "";
    let stdoutBytes = 0;
    let spawnError: Error | undefined;
    let timedOut = false;
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    child.once("error", (error) => { spawnError = error; });
    child.stdin.once("error", (error) => { spawnError = error; });
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-8192); });
    const onAbort = () => killProcessTree(child);
    signal.addEventListener("abort", onAbort, { once: true });
    const timeoutMs = request.operation === "command" ? request.timeoutMs + 30_000 : 15_000;
    const timeout = setTimeout(() => { timedOut = true; killProcessTree(child); }, timeoutMs);
    child.stdin.end(`${JSON.stringify(request)}\n`);
    let pending = "";
    try {
      for await (const chunk of child.stdout) {
        stdoutBytes += chunk.length;
        if (stdoutBytes > 8 * 1024 * 1024) { killProcessTree(child); throw new Error("WSL worker output exceeded its limit."); }
        pending += chunk.toString("utf8");
        const lines = pending.split(/\r?\n/); pending = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) yield parseWorkerFrame(line, request.requestId);
      }
      if (pending.trim()) yield parseWorkerFrame(pending.trim(), request.requestId);
      await closed;
      if (signal.aborted) throw new Error("WSL worker request cancelled.");
      if (timedOut) throw new Error("WSL worker request exceeded its host-side timeout.");
      if (spawnError) throw new Error(redactSecrets(spawnError.message));
      if (child.exitCode !== 0) throw new Error(redactSecrets(stderr.trim()) || `WSL worker exited with ${String(child.exitCode)}.`);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      if (child.exitCode === null) killProcessTree(child);
    }
  }
}

export function mapWindowsProjectPath(projectPath: string, rootPath: string): string {
  const project = path.win32.resolve(projectPath);
  const root = path.win32.resolve(rootPath);
  const relative = path.win32.relative(root, project);
  if (!relative || relative === ".." || relative.startsWith(`..${path.win32.sep}`) || path.win32.isAbsolute(relative)) throw new Error("Project is outside the configured WSL worker root.");
  const match = /^([a-z]):\\(.*)$/i.exec(project);
  if (!match) throw new Error("WSL worker projects must be on a drive-mounted Windows path.");
  return `/mnt/${match[1]!.toLowerCase()}/${match[2]!.replace(/\\/g, "/")}`;
}
