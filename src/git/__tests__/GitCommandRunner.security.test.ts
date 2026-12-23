import { describe, expect, it } from "vitest";
import { GitCommandRunner } from "../GitCommandRunner";

describe("GitCommandRunner security boundary", () => {
  it("rejects injected execution and output options before starting Git", async () => {
    const runner = new GitCommandRunner();
    await expect(runner.run(process.cwd(), ["rebase", "--exec=echo injected"])).rejects.toThrow(/prohibited option/i);
    await expect(runner.run(process.cwd(), ["show", "--output=secret.txt"])).rejects.toThrow(/prohibited option/i);
  });
});
