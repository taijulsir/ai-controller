import { spawn } from "node:child_process";

export interface RuntimeContainer {
  id: string; name: string; image: string; state: string; status: string; project?: string; storageBytes?: number;
}
export interface ContainerUsage { id: string; cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; storageBytes?: number; }
export interface DockerHealth { available: boolean; version?: string; reason?: string; }
export interface RuntimeDefinition { projectId: string; composeFiles: readonly string[]; service?: string; cpuLimit?: number; memoryLimitBytes?: number; }

/** Portable Docker CLI adapter. It does not install or start Docker. */
export class DockerRuntimeAdapter {
  constructor(private readonly executable = process.platform === "win32" ? "docker.exe" : "docker", private readonly timeoutMs = 15_000) {}

  async health(): Promise<DockerHealth> {
    try {
      const version = (await this.run(["version", "--format", "{{.Server.Version}}"])).trim();
      if (!version) return { available: false, reason: "Docker CLI is present but the daemon returned no server version." };
      return { available: true, version };
    } catch (error) {
      return { available: false, reason: safeError(error) };
    }
  }

  async listContainers(all = true): Promise<readonly RuntimeContainer[]> {
    const raw = await this.run(["ps", ...(all ? ["-a"] : []), "--size", "--format", "{{json .}}"]);
    return raw.split(/\r?\n/).filter(Boolean).map((line) => {
      const row = JSON.parse(line) as Record<string, string>;
      const labels = row.Labels ?? "";
      const project = /(?:^|,)com\.docker\.compose\.project=([^,]+)/.exec(labels)?.[1];
      return { id: required(row.ID), name: required(row.Names), image: required(row.Image), state: required(row.State), status: required(row.Status), ...(project ? { project } : {}), ...(row.Size ? { storageBytes: parseSize(row.Size.split("(")[0] ?? row.Size) } : {}) };
    });
  }

  async composeProjects(): Promise<readonly string[]> {
    const raw = await this.run(["compose", "ls", "--all", "--format", "json"]);
    const rows = JSON.parse(raw || "[]") as Array<{ Name?: string }>;
    return rows.map((row) => row.Name).filter((name): name is string => Boolean(name));
  }

  async action(definition: RuntimeDefinition, action: "start" | "stop" | "restart" | "logs", tail = 200): Promise<string> {
    const base = composeArgs(definition);
    if (action === "logs") return this.run([...base, "logs", "--no-color", "--tail", String(Math.max(1, Math.min(2000, tail))), ...(definition.service ? [definition.service] : [])]);
    const output = await this.run([...base, action === "start" ? "up" : action, ...(action === "start" ? ["-d", "--no-build", ...(definition.service ? [definition.service] : [])] : definition.service ? [definition.service] : [])]);
    if ((action === "start" || action === "restart") && (definition.cpuLimit !== undefined || definition.memoryLimitBytes !== undefined)) {
      const ids = (await this.run([...base, "ps", "-q", ...(definition.service ? [definition.service] : [])])).split(/\r?\n/).filter(Boolean);
      for (const id of ids) {
        if (!/^[a-fA-F0-9]{12,64}$/.test(id)) throw new Error("Docker returned an invalid container identifier while applying resource limits.");
        await this.run(["update", ...(definition.cpuLimit === undefined ? [] : ["--cpus", String(definition.cpuLimit)]), ...(definition.memoryLimitBytes === undefined ? [] : ["--memory", `${definition.memoryLimitBytes}b`]), id]);
      }
    }
    return output;
  }

  async usage(): Promise<readonly ContainerUsage[]> {
    const raw = await this.run(["stats", "--no-stream", "--format", "{{json .}}"]);
    return raw.split(/\r?\n/).filter(Boolean).map((line) => {
      const row = JSON.parse(line) as Record<string, string>;
      return { id: required(row.ID), cpuPercent: parsePercent(row.CPUPerc), memoryBytes: parseSize(row.MemUsage.split("/")[0] ?? "0"), memoryLimitBytes: parseSize(row.MemLimit) };
    });
  }

  async cleanupCandidates(): Promise<readonly { id: string; kind: "container" | "image" | "network" | "volume" }[]> {
    const result: Array<{ id: string; kind: "container" | "image" | "network" | "volume" }> = [];
    const [containers, images, networks, volumes] = await Promise.all([
      this.run(["ps", "-aq", "--filter", "status=exited"]),
      this.run(["images", "-q", "--filter", "dangling=true"]),
      this.run(["network", "ls", "-q", "--filter", "dangling=true"]),
      this.run(["volume", "ls", "-q", "--filter", "dangling=true"]),
    ]);
    for (const [kind, text] of [["container", containers], ["image", images], ["network", networks], ["volume", volumes]] as const) {
      for (const id of text.split(/\r?\n/).filter(Boolean)) result.push({ id, kind });
    }
    return result;
  }

  async remove(candidate: { id: string; kind: "container" | "image" | "network" | "volume" }): Promise<void> {
    const group = candidate.kind === "container" ? "container" : candidate.kind;
    await this.run([group, "rm", candidate.id]);
  }

  private run(args: readonly string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, [...args], { shell: false, windowsHide: true, env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DOCKER_CONFIG: process.env.DOCKER_CONFIG, DOCKER_HOST: process.env.DOCKER_HOST, DOCKER_CONTEXT: process.env.DOCKER_CONTEXT, DOCKER_CERT_PATH: process.env.DOCKER_CERT_PATH, DOCKER_TLS_VERIFY: process.env.DOCKER_TLS_VERIFY, DOCKER_API_VERSION: process.env.DOCKER_API_VERSION } });
      let stdout = ""; let stderr = ""; let settled = false;
      const finish = (error?: Error): void => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(stdout); };
      const timer = setTimeout(() => { child.kill(); finish(new Error("Docker command timed out.")); }, this.timeoutMs);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; if (stdout.length > 4_000_000) { child.kill(); finish(new Error("Docker output exceeded the limit.")); } });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; if (stderr.length > 64_000) stderr = stderr.slice(-64_000); });
      child.once("error", () => finish(new Error("Docker CLI is unavailable.")));
      child.once("close", (code) => code === 0 ? finish() : finish(new Error(`Docker command failed (${code}): ${stderr.slice(-1000)}`)));
    });
  }
}

function composeArgs(definition: RuntimeDefinition): string[] {
  if (!definition.projectId || definition.projectId.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(definition.projectId)) throw new Error("Invalid runtime project identifier.");
  if (!definition.composeFiles.length) throw new Error("At least one Compose file is required.");
  const args = ["compose", "--project-name", `aic-${definition.projectId}`];
  for (const file of definition.composeFiles) {
    if (!file || file.startsWith("-") || /[\0\r\n]/.test(file)) throw new Error("Invalid Compose file path.");
    args.push("-f", file);
  }
  return args;
}
function required(value: string | undefined): string { if (value === undefined) throw new Error("Docker returned incomplete JSON."); return value; }
function parsePercent(value: string | undefined): number { const n = Number.parseFloat(value ?? ""); return Number.isFinite(n) ? n : 0; }
function parseSize(value: string): number { const match = /^\s*([\d.]+)\s*([KMGT]?i?B)?\s*$/i.exec(value); if (!match) return 0; const unit = (match[2] ?? "B").toUpperCase(); const power = { B: 0, KB: 1, KIB: 1, MB: 2, MIB: 2, GB: 3, GIB: 3, TB: 4, TIB: 4 }[unit] ?? 0; return Math.round(Number(match[1]) * 1024 ** power); }
function safeError(error: unknown): string { return error instanceof Error ? error.message.replace(/(token|password|secret)=\S+/gi, "$1=[REDACTED]") : "Docker unavailable."; }
