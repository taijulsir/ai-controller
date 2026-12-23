import { describe, expect, it } from "vitest";
import { ResourceMonitor, type ResourceSampler } from "../ResourceMonitor";

describe("ResourceMonitor", () => {
  it("enforces memory and disk thresholds before admitting work", async () => {
    let memory = 89;
    let disk = 89;
    const sampler: ResourceSampler = {
      sample: async () => ({ sampledAt: "2026-12-23T00:00:00.000Z", cpuPercent: 12, memoryPercent: memory, diskPercent: disk }),
    };
    const monitor = new ResourceMonitor(sampler, ".", { memoryRejectPercent: 90, diskRejectPercent: 90 });
    expect((await monitor.admission("task")).allowed).toBe(true);
    expect((await monitor.sample()).warnings).toEqual(["Memory use is 89.0%.", "Disk use is 89.0%."]);
    memory = 90;
    expect((await monitor.admission("task"))).toMatchObject({ allowed: false, reason: expect.stringContaining("Memory") });
    memory = 40;
    disk = 90;
    expect((await monitor.admission("clone"))).toMatchObject({ allowed: false, reason: expect.stringContaining("Disk") });
    expect((await monitor.sample()).warnings).toEqual(["Disk use is 90.0%."]);
    expect((await monitor.admission("task")).allowed).toBe(true);
  });

  it("rejects reversed or invalid threshold configuration", () => {
    const sampler: ResourceSampler = { sample: async () => ({ sampledAt: "now", cpuPercent: 0, memoryPercent: 0, diskPercent: 0 }) };
    expect(() => new ResourceMonitor(sampler, ".", { memoryWarnPercent: 95, memoryRejectPercent: 90 })).toThrow();
    expect(() => new ResourceMonitor(sampler, ".", { diskRejectPercent: 101 })).toThrow();
  });
});
