import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { ConfigService } from "../../config/ConfigService";
import type { IConfigService } from "../../config/interfaces";
import type { Repository } from "../../domain/repository/Repository";
import type { IRepositoryRegistry } from "../../repositories/interfaces";
import { redactSecrets } from "../../security/redact";
import { ClaudeAdapter } from "../ClaudeAdapter";

const execFileAsync = promisify(execFile);
const liveAcceptance = process.env.AIC_LIVE_B0_ACCEPTANCE === "1";

describe("B0 actual Claude CLI acceptance", () => {
  it.skipIf(!liveAcceptance)("runs one minimal prompt in a disposable repository through ClaudeAdapter", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "aic-claude-acceptance-"));
    try {
      await execFileAsync("git", ["init", "-b", "main"], { cwd, timeout: 10_000 });
      const repository: Repository = { id: "acceptance", name: "Disposable acceptance", path: cwd, defaultBranch: "main", active: true };
      const registry: IRepositoryRegistry = {
        getAllRepositories: () => [repository], getRepository: () => repository, getActiveRepository: () => repository,
        setActiveRepository: () => {}, repositoryExists: () => true, refresh: () => {},
      };
      const baseConfig = new ConfigService().getClaudeConfig();
      const config = { ...baseConfig, execution: { ...baseConfig.execution, max_execution_minutes: 1 } };
      const configService = { getClaudeConfig: () => config } as IConfigService;
      const output = await new ClaudeAdapter(configService, registry, "acceptance").execute("Reply with exactly AIC_B0_READY");
      expect(redactSecrets(output.output)).toContain("AIC_B0_READY");
      expect(output.exitCode).toBe(0);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 180_000);
});
