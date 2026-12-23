import { describe, expect, it, vi } from "vitest";
import { DisabledPreviewExecutionGate, PreviewService } from "../PreviewService";
import { EnvironmentVault, type EnvironmentStore } from "../EnvironmentVault";

describe("PreviewService", () => {
  it("keeps preview disabled when OS isolation is unavailable", async () => {
    const store: EnvironmentStore = { put() {}, get: () => undefined, listNames: () => [], delete() {} };
    const service = new PreviewService(new DisabledPreviewExecutionGate(), new EnvironmentVault(store, { getKey: () => Buffer.alloc(32) }), () => ({ projectId: "p", command: ["npm", "run", "dev"], cwd: "." }));
    await expect(service.start("p")).resolves.toMatchObject({ status: "unavailable" });
  });
  it("tracks and stops an isolated preview worker", async () => {
    const stop = vi.fn().mockResolvedValue(undefined); const store: EnvironmentStore = { put() {}, get: () => undefined, listNames: () => [], delete() {} };
    const gate = { isolationReady: () => true, start: vi.fn().mockResolvedValue({ port: 4000, stop }) };
    const service = new PreviewService(gate, new EnvironmentVault(store, { getKey: () => Buffer.alloc(32) }), () => ({ projectId: "p", command: ["npm", "run", "dev"], cwd: "." }));
    await expect(service.start("p")).resolves.toMatchObject({ status: "running", port: 4000 }); await service.stop("p"); expect(stop).toHaveBeenCalledOnce();
  });
});
