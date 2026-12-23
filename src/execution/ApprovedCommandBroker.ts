import { randomUUID } from "node:crypto";
import type { ProjectLock } from "../projects/ProjectLock";

export interface ApprovedCommandRequest { projectId: string; projectPath: string; executable: string; args: readonly string[]; cwd: string; timeoutMs?: number; }
export type CommandOutput = { type: "stdout" | "stderr"; text: string } | { type: "exit"; code: number | null };
export interface OsCommandSandbox {
  ready(): Promise<boolean> | boolean;
  run(request: ApprovedCommandRequest & { signal: AbortSignal; timeoutMs: number }): AsyncIterable<CommandOutput>;
}
export interface CommandApproval { requestGateApproval(request: { correlationId: string; projectId: string; summary: string; detail: string }): Promise<boolean>; }
export interface HeavyTaskAdmission { admit<T>(operation: () => Promise<T>): Promise<T>; }

const APPROVED_COMMANDS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  npm: [["test"], ["run", "test"], ["run", "build"]],
  pnpm: [["test"], ["run", "test"], ["run", "build"]],
  yarn: [["test"], ["build"]],
};

/** Broker which fails closed until an OS-enforced sandbox adapter is installed and healthy. */
export class ApprovedCommandBroker {
  constructor(private readonly sandbox: OsCommandSandbox | undefined, private readonly approvals: CommandApproval, private readonly projectLock: ProjectLock, private readonly admission: HeavyTaskAdmission, private readonly timeoutMs = 10 * 60_000) {}
  async *execute(request: ApprovedCommandRequest, signal: AbortSignal): AsyncIterable<CommandOutput> {
    validateRequest(request);
    if (!this.sandbox || !(await this.sandbox.ready())) throw new Error("Approved command execution is disabled: no verified OS-enforced project sandbox is configured.");
    if (signal.aborted) throw new Error("Command was cancelled before approval.");
    const executable = request.executable.toLowerCase().replace(/\.cmd$|\.exe$/i, "");
    const allowed = APPROVED_COMMANDS[executable]?.some((pattern) => pattern.length === request.args.length && pattern.every((part, index) => part === request.args[index]));
    if (!allowed) throw new Error("Command is not in the versioned approved command allowlist.");
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30 * 60_000) throw new Error("Command timeout is outside the allowed range.");
    const exact = { executable: request.executable, args: [...request.args], projectId: request.projectId, cwd: request.cwd, timeoutMs, policyVersion: 1 };
    const approved = await this.approvals.requestGateApproval({ correlationId: `command:${randomUUID()}`, projectId: request.projectId, summary: `Run approved ${request.executable} command`, detail: JSON.stringify(exact, null, 2) });
    if (!approved) throw new Error("Command was denied or approval was unavailable.");
    const release = await this.projectLock.acquire(request.projectId, "write", signal);
    try {
      if (signal.aborted) throw new Error("Command was cancelled before execution.");
      for await (const chunk of await this.admission.admit(() => Promise.resolve(this.sandbox!.run({ ...request, signal, timeoutMs })))) yield chunk;
    } finally { release(); }
  }
}

function validateRequest(request: ApprovedCommandRequest): void {
  if (!request.projectId || !request.projectPath || !request.cwd || request.cwd !== request.projectPath) throw new Error("Command working directory must exactly match its registered project path.");
  if (pathLike(request.cwd) !== pathLike(request.projectPath)) throw new Error("Command path does not match the project boundary.");
  if (/[\0\r\n]/.test(request.executable) || request.args.length > 32 || request.args.some((arg) => typeof arg !== "string" || /[\0\r\n]/.test(arg))) throw new Error("Command arguments are invalid.");
}
function pathLike(value: string): string { return value.replace(/[\\/]+$/, "").toLocaleLowerCase("en-US"); }
