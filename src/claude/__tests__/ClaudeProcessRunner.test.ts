import { describe, expect, it } from "vitest";
import { ClaudeProcessRunner } from "../ClaudeProcessRunner";

describe("ClaudeProcessRunner Windows-safe process lifecycle", () => {
  it("launches a disposable Node CLI fixture with stdin and cancels it", async () => {
    const runner = new ClaudeProcessRunner();
    const handle = await runner.spawn(process.execPath, ["-e", "process.stdin.resume(); setInterval(() => {}, 1000)"], process.cwd(), "fixture prompt");
    await new Promise((resolve) => setTimeout(resolve, 300));
    handle.kill();
    await expect(handle.exitCode).resolves.not.toBe(0);
  }, 15_000);
});
