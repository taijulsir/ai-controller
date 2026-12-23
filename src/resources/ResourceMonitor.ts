import { cpus, freemem, totalmem } from "node:os";
import { statfs } from "node:fs/promises";
import type { ResourceSampleDto } from "../api/contracts";

export interface ResourceThresholds {
  memoryWarnPercent: number;
  memoryRejectPercent: number;
  diskWarnPercent: number;
  diskRejectPercent: number;
}

export interface ResourceSampler {
  sample(path: string): Promise<ResourceSampleDto>;
}

const DEFAULT_THRESHOLDS: ResourceThresholds = {
  memoryWarnPercent: 75,
  memoryRejectPercent: 90,
  diskWarnPercent: 80,
  diskRejectPercent: 90,
};

export class SystemResourceSampler implements ResourceSampler {
  private previousCpu = readCpu();

  async sample(path: string): Promise<ResourceSampleDto> {
    const currentCpu = readCpu();
    const cpuPercent = cpuDeltaPercent(this.previousCpu, currentCpu);
    this.previousCpu = currentCpu;
    const disk = await statfs(path);
    const diskTotal = Number(disk.blocks) * Number(disk.bsize);
    const diskFree = Number(disk.bavail) * Number(disk.bsize);
    return {
      sampledAt: new Date().toISOString(),
      cpuPercent,
      memoryPercent: totalmem() === 0 ? 0 : ((totalmem() - freemem()) / totalmem()) * 100,
      diskPercent: diskTotal === 0 ? 0 : ((diskTotal - diskFree) / diskTotal) * 100,
    };
  }
}

export class ResourceMonitor {
  readonly thresholds: ResourceThresholds;
  constructor(
    private readonly sampler: ResourceSampler = new SystemResourceSampler(),
    private readonly samplePath = process.cwd(),
    thresholds: Partial<ResourceThresholds> = {},
  ) {
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...thresholds };
    for (const value of Object.values(this.thresholds)) {
      if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error("Resource thresholds must be between 0 and 100.");
    }
    if (this.thresholds.memoryWarnPercent > this.thresholds.memoryRejectPercent || this.thresholds.diskWarnPercent > this.thresholds.diskRejectPercent) {
      throw new Error("Resource warning thresholds must not exceed rejection thresholds.");
    }
  }

  async sample(): Promise<ResourceSampleDto> {
    const sample = await this.sampler.sample(this.samplePath);
    const warnings: string[] = [];
    if (sample.memoryPercent >= this.thresholds.memoryWarnPercent) warnings.push(`Memory use is ${sample.memoryPercent.toFixed(1)}%.`);
    if (sample.diskPercent >= this.thresholds.diskWarnPercent) warnings.push(`Disk use is ${sample.diskPercent.toFixed(1)}%.`);
    return { ...sample, ...(warnings.length ? { warnings } : {}) };
  }

  async admission(kind: "task" | "clone" | "build"): Promise<{ allowed: boolean; reason?: string; sample: ResourceSampleDto }> {
    const sample = await this.sample();
    if (sample.memoryPercent >= this.thresholds.memoryRejectPercent) {
      return { allowed: false, reason: `Memory use is ${sample.memoryPercent.toFixed(1)}%; task admission is paused at ${this.thresholds.memoryRejectPercent}%.`, sample };
    }
    if ((kind === "clone" || kind === "build") && sample.diskPercent >= this.thresholds.diskRejectPercent) {
      return { allowed: false, reason: `Disk use is ${sample.diskPercent.toFixed(1)}%; ${kind} admission is paused at ${this.thresholds.diskRejectPercent}%.`, sample };
    }
    return { allowed: true, sample };
  }
}

interface CpuCounters { idle: number; total: number; }
function readCpu(): CpuCounters {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    idle += cpu.times.idle;
    total += Object.values(cpu.times).reduce((sum, value) => sum + value, 0);
  }
  return { idle, total };
}

function cpuDeltaPercent(previous: CpuCounters, current: CpuCounters): number {
  const total = current.total - previous.total;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, (1 - (current.idle - previous.idle) / total) * 100));
}
