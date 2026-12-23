import { DockerRuntimeAdapter, type ContainerUsage, type DockerHealth, type RuntimeContainer, type RuntimeDefinition } from "./DockerRuntimeAdapter";

export interface RuntimeHistoryRecord { id: string; projectId: string; action: string; status: "succeeded" | "failed" | "denied"; at: string; detail?: string; }
export interface RuntimeHistoryStore { append(record: RuntimeHistoryRecord): void; list(limit: number): readonly RuntimeHistoryRecord[]; }
export interface RuntimeApproval { request(action: string, projectId: string, detail: Readonly<Record<string, unknown>>): Promise<boolean>; }
export interface RuntimeLimits { maxActiveProjectEnvironments: number; maxHeavyBuilds: number; defaultCpuLimit?: number; defaultMemoryLimitBytes?: number; }
export interface RuntimeSnapshot { health: DockerHealth; containers: readonly RuntimeContainer[]; composeProjects: readonly string[]; usage: readonly ContainerUsage[]; history: readonly RuntimeHistoryRecord[]; }

/** Docker lifecycle facade. Caller supplies project definitions and durable history/approval adapters. */
export class RuntimeService {
  private readonly active = new Map<string, number>();
  private readonly starting = new Set<string>();
  private heavyBuilds = 0;
  readonly limits: RuntimeLimits;
  constructor(
    private readonly docker: DockerRuntimeAdapter,
    private readonly definitionFor: (projectId: string) => Promise<RuntimeDefinition | undefined> | RuntimeDefinition | undefined,
    private readonly approvals: RuntimeApproval,
    private readonly history: RuntimeHistoryStore,
    limits: Partial<RuntimeLimits> = {},
  ) {
    this.limits = { maxActiveProjectEnvironments: 1, maxHeavyBuilds: 1, ...limits };
    if (!Number.isSafeInteger(this.limits.maxActiveProjectEnvironments) || this.limits.maxActiveProjectEnvironments < 1 || !Number.isSafeInteger(this.limits.maxHeavyBuilds) || this.limits.maxHeavyBuilds < 1) throw new Error("Runtime limits must be positive integers.");
  }

  async snapshot(): Promise<RuntimeSnapshot> {
    const health = await this.docker.health();
    if (!health.available) return { health, containers: [], composeProjects: [], usage: [], history: this.history.list(100) };
    const [containers, composeProjects, usage] = await Promise.all([this.docker.listContainers(), this.docker.composeProjects(), this.docker.usage()]);
    return { health, containers, composeProjects, usage, history: this.history.list(100) };
  }

  async operate(projectId: string, action: "start" | "stop" | "restart" | "logs", tail?: number): Promise<{ output: string; record: RuntimeHistoryRecord }> {
    const definition = await this.definitionFor(projectId);
    if (!definition) throw new Error("This project has no approved runtime definition.");
    const health = await this.docker.health();
    if (!health.available) throw new Error(health.reason ?? "Docker is unavailable.");
    if (action === "start" || action === "restart") {
      if (this.starting.has(projectId)) throw new Error("A runtime action is already pending for this project.");
      const snapshot = await this.snapshot();
      const currentName = `aic-${projectId}`;
      const otherProjects = new Set(snapshot.containers.filter((c) => c.state.toLowerCase() === "running" && c.project && c.project !== currentName).map((c) => c.project));
      for (const pending of this.starting) if (pending !== projectId) otherProjects.add(`aic-${pending}`);
      if (otherProjects.size >= this.limits.maxActiveProjectEnvironments) throw new Error("The active project environment limit has been reached.");
      this.starting.add(projectId);
    }
    let approved = false;
    try { approved = await this.approvals.request(`runtime.${action}`, projectId, { projectId, composeFiles: definition.composeFiles, service: definition.service ?? null }); }
    catch (error) { this.starting.delete(projectId); throw error; }
    if (!approved) { this.starting.delete(projectId); return { output: "", record: this.record(projectId, action, "denied", "Approval denied.") }; }
    const current = this.active.get(projectId) ?? 0;
    this.active.set(projectId, current + 1);
    try {
      const output = await this.docker.action(definition, action, tail);
      return { output, record: this.record(projectId, action, "succeeded") };
    } catch (error) { return { output: "", record: this.record(projectId, action, "failed", error instanceof Error ? error.message : "Runtime action failed.") }; }
    finally { this.starting.delete(projectId); if (current === 0) this.active.delete(projectId); else this.active.set(projectId, current); }
  }

  async cleanup(candidates: readonly { id: string; kind: "container" | "image" | "network" | "volume" }[]): Promise<readonly RuntimeHistoryRecord[]> {
    const records: RuntimeHistoryRecord[] = [];
    const available = new Set((await this.docker.cleanupCandidates()).map((item) => `${item.kind}:${item.id}`));
    for (const candidate of candidates) {
      if (!available.has(`${candidate.kind}:${candidate.id}`)) throw new Error("Cleanup candidate is no longer available or is not an unused resource.");
      if (candidate.kind === "volume") {
        const volumeApproved = await this.approvals.request("runtime.volume-delete", "docker", { id: candidate.id, kind: candidate.kind });
        if (!volumeApproved) { records.push(this.record("docker", "cleanup-volume", "denied", candidate.id)); continue; }
      }
      const approved = await this.approvals.request("runtime.cleanup", "docker", { id: candidate.id, kind: candidate.kind });
      if (!approved) { records.push(this.record("docker", `cleanup-${candidate.kind}`, "denied", candidate.id)); continue; }
      try { await this.docker.remove(candidate); records.push(this.record("docker", `cleanup-${candidate.kind}`, "succeeded", candidate.id)); }
      catch (error) { records.push(this.record("docker", `cleanup-${candidate.kind}`, "failed", error instanceof Error ? error.message : candidate.id)); }
    }
    return records;
  }

  async admitBuild<T>(operation: () => Promise<T>): Promise<T> {
    if (this.heavyBuilds >= this.limits.maxHeavyBuilds) throw new Error("A heavy build is already running.");
    this.heavyBuilds++;
    try { return await operation(); } finally { this.heavyBuilds--; }
  }

  private record(projectId: string, action: string, status: RuntimeHistoryRecord["status"], detail?: string): RuntimeHistoryRecord {
    const record = { id: crypto.randomUUID(), projectId, action, status, at: new Date().toISOString(), ...(detail ? { detail } : {}) };
    this.history.append(record);
    return record;
  }
}

export class MemoryRuntimeHistory implements RuntimeHistoryStore {
  private records: RuntimeHistoryRecord[] = [];
  append(record: RuntimeHistoryRecord): void { this.records.push(record); if (this.records.length > 1000) this.records.shift(); }
  list(limit: number): readonly RuntimeHistoryRecord[] { return this.records.slice(-Math.max(1, Math.min(limit, 100))).reverse(); }
}
