import type { EnvironmentVault } from "./EnvironmentVault";

export interface PreviewDefinition { projectId: string; command: readonly string[]; cwd: string; port?: number; idleTimeoutMs?: number; }
export interface PreviewState { projectId: string; status: "stopped" | "running" | "unavailable"; port?: number; message: string; }
export interface PreviewExecutionGate { isolationReady(): Promise<boolean> | boolean; start(definition: PreviewDefinition, env: Readonly<Record<string, string>>): Promise<{ port: number; stop(): Promise<void> }>; }

/** Fail-closed lifecycle. No server is started unless an OS-enforced isolation gate is provided and reports ready. */
export class PreviewService {
  private readonly running = new Map<string, { port: number; stop: () => Promise<void>; touchedAt: number }>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly gate: PreviewExecutionGate, private readonly environment: EnvironmentVault, private readonly definitionFor: (projectId: string) => Promise<PreviewDefinition | undefined> | PreviewDefinition | undefined, private readonly idleTimeoutMs = 30 * 60_000) {}

  async status(projectId: string): Promise<PreviewState> {
    const session = this.running.get(projectId);
    if (session) return { projectId, status: "running", port: session.port, message: "Preview process is running behind the authenticated preview gateway." };
    if (!(await this.gate.isolationReady())) return { projectId, status: "unavailable", message: "Preview execution is disabled: OS-enforced per-project process and filesystem isolation is not configured." };
    return { projectId, status: "stopped", message: "Preview is stopped." };
  }

  async start(projectId: string): Promise<PreviewState> {
    const existing = this.running.get(projectId);
    if (existing) { existing.touchedAt = Date.now(); return this.status(projectId); }
    if (!(await this.gate.isolationReady())) return this.status(projectId);
    const definition = await this.definitionFor(projectId);
    if (!definition) throw new Error("Project has no configured development command.");
    if (!definition.cwd || !definition.command.length || definition.command.some((arg) => /[\0\r\n]/.test(arg))) throw new Error("Preview definition is invalid.");
    const env: Record<string, string> = {};
    for (const name of this.environment.names(projectId)) {
      const value = this.environment.get(projectId, name);
      if (value !== undefined) env[name] = value;
    }
    const session = await this.gate.start(definition, env);
    if (!Number.isInteger(session.port) || session.port < 1 || session.port > 65535) { await session.stop(); throw new Error("Isolated preview worker returned an invalid port."); }
    this.running.set(projectId, { ...session, touchedAt: Date.now() });
    this.ensureIdleTimer();
    return this.status(projectId);
  }

  async stop(projectId: string): Promise<PreviewState> {
    const session = this.running.get(projectId);
    if (session) { this.running.delete(projectId); await session.stop(); }
    if (!this.running.size && this.timer) { clearInterval(this.timer); this.timer = undefined; }
    return { projectId, status: "stopped", message: "Preview is stopped." };
  }
  touch(projectId: string): void { const session = this.running.get(projectId); if (session) session.touchedAt = Date.now(); }
  async close(): Promise<void> { if (this.timer) clearInterval(this.timer); this.timer = undefined; await Promise.all([...this.running.keys()].map((id) => this.stop(id))); }
  private ensureIdleTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { const now = Date.now(); for (const [projectId, session] of this.running) if (now - session.touchedAt >= this.idleTimeoutMs) void this.stop(projectId); }, Math.min(this.idleTimeoutMs, 60_000));
    this.timer.unref?.();
  }
}

export class DisabledPreviewExecutionGate implements PreviewExecutionGate {
  isolationReady(): boolean { return false; }
  async start(): Promise<never> { throw new Error("Preview execution is disabled until OS-enforced isolation is configured."); }
}
