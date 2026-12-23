import { describe, expect, it } from "vitest";
import { isVerifiedWorkerCapabilities, parseWorkerFrame } from "../workerProtocol";
import { mapWindowsProjectPath, WslBubblewrapSandbox, type WslWorkerTransport } from "../WslBubblewrapSandbox";

describe("WSL worker protocol and path mapping", () => {
  it("accepts only matching bounded request frames", () => {
    expect(parseWorkerFrame(JSON.stringify({ requestId: "id", type: "stdout", text: "ok" }), "id"))
      .toEqual({ requestId: "id", type: "stdout", text: "ok" });
    expect(() => parseWorkerFrame(JSON.stringify({ requestId: "other", type: "exit", code: 0 }), "id")).toThrow(/request id/);
    expect(() => parseWorkerFrame(JSON.stringify({ requestId: "id", type: "stdout", text: "x".repeat(65 * 1024) }), "id")).toThrow(/limit/);
  });

  it("requires every isolation bit and provider execution remains disabled", () => {
    const complete = { version: 1, worker: "linux-bwrap", isolationProbe: "passed", bubblewrap: true, networkIsolation: true, processRestrictions: true,
      projectWritable: true, gitReadOnly: true, credentialsHidden: true, providerExecution: "disabled" };
    expect(isVerifiedWorkerCapabilities(complete)).toBe(true);
    expect(isVerifiedWorkerCapabilities({ ...complete, gitReadOnly: false })).toBe(false);
    expect(isVerifiedWorkerCapabilities({ ...complete, providerExecution: "enabled" })).toBe(false);
  });

  it("maps only children of the configured Windows projects root", () => {
    expect(mapWindowsProjectPath("C:\\Projects\\demo", "C:\\Projects")).toBe("/mnt/c/Projects/demo");
    expect(() => mapWindowsProjectPath("C:\\Other\\demo", "C:\\Projects")).toThrow(/outside/);
    expect(() => mapWindowsProjectPath("D:\\Projects\\demo", "C:\\Projects")).toThrow(/outside/);
  });

  it("keeps provider and execution capability disabled without calling WSL", async () => {
    const sandbox = new WslBubblewrapSandbox({ distribution: "Ubuntu", workerPath: "/opt/aic/aic_worker.py", projectsRoot: "C:\\Projects" }, {
      async *request() { throw new Error("worker not installed"); },
    });
    await expect(sandbox.ready()).resolves.toBe(false);
    await expect(async () => { for await (const _ of sandbox.run({ projectId: "p", projectPath: "C:\\Projects\\demo", cwd: "C:\\Projects\\demo", executable: "npm", args: ["test"], timeoutMs: 1000, signal: new AbortController().signal })) { /* no output */ } }).rejects.toThrow(/has not passed/);
  });

  it("streams only redacted output from an isolation-verified worker", async () => {
    const transport: WslWorkerTransport = {
      async *request(request) {
        if (request.operation === "capabilities") {
          yield { requestId: request.requestId, type: "capabilities", capabilities: { version: 1, worker: "linux-bwrap", isolationProbe: "passed", bubblewrap: true, networkIsolation: true, processRestrictions: true, projectWritable: true, gitReadOnly: true, credentialsHidden: true, providerExecution: "disabled" } };
        } else {
          yield { requestId: request.requestId, type: "stdout", text: "API_TOKEN=supersecret" };
          yield { requestId: request.requestId, type: "exit", code: 0 };
        }
      },
    };
    const sandbox = new WslBubblewrapSandbox({ distribution: "Ubuntu", workerPath: "/opt/aic/aic_worker.py", projectsRoot: "C:\\Projects" }, transport);
    await expect(sandbox.ready()).resolves.toBe(true);
    const output = [];
    for await (const frame of sandbox.run({ projectId: "p", projectPath: "C:\\Projects\\demo", cwd: "C:\\Projects\\demo", executable: "npm", args: ["test"], timeoutMs: 1000, signal: new AbortController().signal })) output.push(frame);
    expect(output).toEqual([{ type: "stdout", text: "API_TOKEN=[REDACTED]" }, { type: "exit", code: 0 }]);
  });
});
