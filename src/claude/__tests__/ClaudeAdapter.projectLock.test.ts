import { describe, expect, it, vi } from "vitest";
import type { IConfigService } from "../../config/interfaces";
import type { IRepositoryRegistry } from "../../repositories/interfaces";
import { ProjectLock } from "../../projects/ProjectLock";
import { ClaudeAdapter } from "../ClaudeAdapter";
import type { ClaudeProcessHandle } from "../ClaudeProcessRunner";

describe("ClaudeAdapter shared project lock", () => {
  it("waits for a writer lock before launching the legacy Claude workflow", async () => {
    const lock = new ProjectLock();
    const releaseBlocker = await lock.acquire("project-a", "write");
    const spawn = vi.fn(async (): Promise<ClaudeProcessHandle> => ({
      stdout: (async function* () {})(), exitCode: Promise.resolve(0), getStderr: () => "", kill: () => {},
    }));
    const adapter = new ClaudeAdapter(fakeConfig(), fakeRegistry(), "project-a", { spawn } as never, lock);
    const iterator = adapter.stream("read-only prompt")[Symbol.asyncIterator]();
    const next = iterator.next();
    await Promise.resolve();
    expect(spawn).not.toHaveBeenCalled();
    releaseBlocker();
    await expect(next).resolves.toMatchObject({ done: true });
    expect(spawn).toHaveBeenCalledOnce();
  });
});

function fakeRegistry(): IRepositoryRegistry {
  const repository = { id: "project-a", name: "A", path: process.cwd(), defaultBranch: "main", active: true };
  return {
    getAllRepositories: () => [repository], getRepository: (id) => id === repository.id ? repository : (() => { throw new Error("missing"); })(),
    getActiveRepository: () => repository, setActiveRepository: () => {}, repositoryExists: () => true, refresh: () => {},
  };
}

function fakeConfig(): IConfigService {
  return {
    getControllerConfig: () => ({}) as never,
    getClaudeConfig: () => ({ provider: { name: "claude" }, cli: { executable: "claude" }, execution: { approval_mode: "plan", max_execution_minutes: 1 }, session: { resume_previous: false } }),
    getGithubConfig: () => ({}) as never,
    getTelegramConfig: () => ({}) as never,
    getRepositories: () => [],
    reload: () => {},
  };
}
