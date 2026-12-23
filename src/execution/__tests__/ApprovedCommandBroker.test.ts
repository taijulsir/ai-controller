import { describe, expect, it, vi } from "vitest";
import { ApprovedCommandBroker, type CommandOutput, type OsCommandSandbox } from "../ApprovedCommandBroker";
import { ProjectLock } from "../../projects/ProjectLock";
import { SingleHeavyTaskAdmission } from "../SingleHeavyTaskAdmission";

describe("ApprovedCommandBroker", () => {
  it("fails closed without a ready OS sandbox before requesting approval", async () => {
    const approve = vi.fn().mockResolvedValue(true);
    const broker = new ApprovedCommandBroker(undefined, { requestGateApproval: approve }, new ProjectLock(), { admit: (operation) => operation() });
    await expect(collect(broker.execute(command(), new AbortController().signal))).rejects.toThrow(/OS-enforced/);
    expect(approve).not.toHaveBeenCalled();
  });
  it("binds approval to the exact allowlisted command and streams sandbox output", async () => {
    const approval = vi.fn().mockResolvedValue(true);
    const sandbox: OsCommandSandbox = { ready: () => true, async *run(request) { expect(request.timeoutMs).toBe(600_000); yield { type: "stdout", text: "passed" }; yield { type: "exit", code: 0 }; } };
    const broker = new ApprovedCommandBroker(sandbox, { requestGateApproval: approval }, new ProjectLock(), { admit: (operation) => operation() });
    await expect(collect(broker.execute(command(), new AbortController().signal))).resolves.toEqual([{ type: "stdout", text: "passed" }, { type: "exit", code: 0 }]);
    expect(String(approval.mock.calls[0]?.[0].detail)).toContain('"args": [\n    "run",\n    "test"\n  ]');
  });
  it("rejects unapproved arguments and directories before approval", async () => {
    const approval = vi.fn().mockResolvedValue(true);
    const sandbox: OsCommandSandbox = { ready: () => true, async *run() {} };
    const broker = new ApprovedCommandBroker(sandbox, { requestGateApproval: approval }, new ProjectLock(), { admit: (operation) => operation() });
    await expect(collect(broker.execute({ ...command(), args: ["test", "--", "--run=malicious"] }, new AbortController().signal))).rejects.toThrow(/allowlist/);
    await expect(collect(broker.execute({ ...command(), cwd: "C:\\outside" }, new AbortController().signal))).rejects.toThrow(/project path/);
    await expect(collect(broker.execute({ ...command(), executable: "git.exe", args: ["push"] }, new AbortController().signal))).rejects.toThrow(/allowlist/);
    await expect(collect(broker.execute({ ...command(), args: ["run", "test", "--", "git push"] }, new AbortController().signal))).rejects.toThrow(/allowlist/);
    expect(approval).not.toHaveBeenCalled();
  });
  it("does not start a sandbox command when approval is denied", async () => {
    const run = vi.fn(async function* () { yield { type: "exit" as const, code: 0 }; });
    const sandbox: OsCommandSandbox = { ready: () => true, run };
    const broker = new ApprovedCommandBroker(sandbox, { requestGateApproval: async () => false }, new ProjectLock(), { admit: (operation) => operation() });
    await expect(collect(broker.execute(command(), new AbortController().signal))).rejects.toThrow(/denied/);
    expect(run).not.toHaveBeenCalled();
  });
  it("rejects cancellation before approval and before launch", async () => {
    const approval = vi.fn().mockResolvedValue(true);
    const run = vi.fn(async function* () { yield { type: "exit" as const, code: 0 }; });
    const sandbox: OsCommandSandbox = { ready: () => true, run };
    const broker = new ApprovedCommandBroker(sandbox, { requestGateApproval: approval }, new ProjectLock(), { admit: (operation) => operation() });
    const controller = new AbortController(); controller.abort();
    await expect(collect(broker.execute(command(), controller.signal))).rejects.toThrow(/cancelled/);
    expect(approval).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
  it("admits only one heavy build or test at a time and releases after errors", async () => {
    const admission = new SingleHeavyTaskAdmission();
    let release!: () => void;
    const active = admission.admit(() => new Promise<void>((resolve) => { release = resolve; }));
    await expect(admission.admit(async () => undefined)).rejects.toThrow(/already active/);
    release(); await active;
    await expect(admission.admit(async () => "available")).resolves.toBe("available");
  });
});
function command() { return { projectId: "p1", projectPath: "C:\\work\\p1", cwd: "C:\\work\\p1", executable: "npm.cmd", args: ["run", "test"] as const }; }
async function collect(events: AsyncIterable<CommandOutput>): Promise<CommandOutput[]> { const result: CommandOutput[] = []; for await (const event of events) result.push(event); return result; }
