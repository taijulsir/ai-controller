import { describe, expect, it } from "vitest";
import { resolveCli } from "../resolveCli";
import { runProcess } from "../runProcess";

const liveAcceptance = process.env.AIC_LIVE_B0_ACCEPTANCE === "1";

describe("B0 installed CLI resolution acceptance", () => {
  it.skipIf(!liveAcceptance)("resolves and safely invokes installed Claude and Codex CLIs", async () => {
    const claude = await resolveCli("claude", "claude");
    const claudeResult = await runProcess(claude.command, [...claude.prefixArgs, "--version"], {
      cwd: process.cwd(), timeoutMs: 10_000, maxBuffer: 1024 * 1024,
    });
    expect(String(claudeResult.stdout)).toContain("Claude Code");

    const codex = await resolveCli("codex", "codex");
    const codexResult = await runProcess(codex.command, [...codex.prefixArgs, "exec", "--help"], {
      cwd: process.cwd(), timeoutMs: 10_000, maxBuffer: 4 * 1024 * 1024,
    });
    expect(String(codexResult.stdout)).toContain("exec");
  }, 30_000);
});
