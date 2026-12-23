import { describe, expect, it } from "vitest";
import { runProcess } from "../runProcess";

describe("runProcess cancellation", () => {
  it("kills the process tree and rejects an aborted process", async () => {
    const controller = new AbortController();
    const execution = runProcess(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
      cwd: process.cwd(), timeoutMs: 5_000, maxBuffer: 1024, signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    await expect(execution).rejects.toThrow("Process was cancelled.");
  });
});
