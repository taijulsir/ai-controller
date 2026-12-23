import { describe, expect, it, vi } from "vitest";
import { RuntimeService, MemoryRuntimeHistory } from "../RuntimeService";
import type { DockerRuntimeAdapter } from "../DockerRuntimeAdapter";

function adapter() { return { health: vi.fn().mockResolvedValue({ available: true, version: "27.0" }), listContainers: vi.fn().mockResolvedValue([]), composeProjects: vi.fn().mockResolvedValue(["demo"]), usage: vi.fn().mockResolvedValue([]), action: vi.fn().mockResolvedValue("ok"), cleanupCandidates: vi.fn().mockResolvedValue([{ id: "vol1", kind: "volume" }]), remove: vi.fn().mockResolvedValue(undefined) } as unknown as DockerRuntimeAdapter; }
describe("RuntimeService", () => {
  it("uses on-demand definitions, approval, and default one-active-project limit", async () => {
    const docker = adapter(); const history = new MemoryRuntimeHistory(); const approvals = { request: vi.fn().mockResolvedValue(true) };
    const service = new RuntimeService(docker, (id) => ({ projectId: id, composeFiles: ["compose.yml"] }), approvals, history);
    await expect(service.operate("alpha", "start")).resolves.toMatchObject({ output: "ok", record: { status: "succeeded" } });
    expect(docker.action).toHaveBeenCalledOnce(); expect(approvals.request).toHaveBeenCalledWith("runtime.start", "alpha", expect.any(Object));
    expect(history.list(10)).toHaveLength(1);
  });
  it("requires distinct approvals for volume deletion", async () => {
    const docker = adapter(); const approvals = { request: vi.fn().mockResolvedValue(false) };
    const service = new RuntimeService(docker, () => undefined, approvals, new MemoryRuntimeHistory());
    await service.cleanup([{ id: "vol1", kind: "volume" }]);
    expect(approvals.request.mock.calls.map((call) => call[0])).toEqual(["runtime.volume-delete"]);
    expect(docker.remove).not.toHaveBeenCalled();
  });
  it("blocks concurrent heavy builds", async () => {
    const service = new RuntimeService(adapter(), () => undefined, { request: vi.fn() }, new MemoryRuntimeHistory());
    let release!: () => void; const first = service.admitBuild(() => new Promise<void>((resolve) => { release = resolve; }));
    await expect(service.admitBuild(async () => undefined)).rejects.toThrow(/already running/); release(); await first;
  });
});
