import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { buildChildEnvironment } from "../childEnv";
import { killProcessTree } from "../killTree";
import { resolveCli } from "../resolveCli";

const liveAcceptance = process.env.AIC_LIVE_B0_ACCEPTANCE === "1";
const execFileAsync = promisify(execFile);

describe("B0 safe Codex CLI acceptance", () => {
  it.skipIf(!liveAcceptance)("runs one read-only prompt in a disposable repository", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "aic-codex-acceptance-"));
    let child: ReturnType<typeof spawn> | undefined;
    try {
      await execFileAsync("git", ["init", "-b", "main"], { cwd, timeout: 10_000 });
      const cli = await resolveCli("codex", "codex");
      child = spawn(cli.command, [...cli.prefixArgs, "exec", "--json", "-s", "read-only", "-"], {
        cwd, env: buildChildEnvironment(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      });
      let output = "";
      let stderr = "";
      child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.stdin!.end("Reply with exactly AIC_CODEX_READONLY_READY");
      const code = await new Promise<number | null>((resolve, reject) => {
        const timeout = setTimeout(() => {
          killProcessTree(child!);
          reject(new Error("Codex read-only prompt exceeded 45 seconds."));
        }, 45_000);
        child!.once("error", (error) => { clearTimeout(timeout); reject(error); });
        child!.once("close", (exitCode) => { clearTimeout(timeout); resolve(exitCode); });
      });
      expect(code).toBe(0);
      expect(output.includes("AIC_CODEX_READONLY_READY")).toBe(true);
      expect(stderr.length < 128 * 1024).toBe(true);
    } finally {
      if (child && child.exitCode === null) killProcessTree(child);
      await rm(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});
