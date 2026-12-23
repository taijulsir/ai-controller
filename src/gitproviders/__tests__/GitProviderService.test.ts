import { describe, expect, it } from "vitest";
import { CliProviderAdapter } from "../CliProviderAdapter";
import { GitProviderService } from "../GitProviderService";
import type { ProviderCommandRunner, SensitiveOperationGate } from "../types";

class FixtureRunner implements ProviderCommandRunner {
  readonly calls: { executable: string; args: readonly string[]; cwd: string }[] = [];
  response = "[]";
  async run(executable: string, args: readonly string[], cwd: string): Promise<string> {
    this.calls.push({ executable, args, cwd });
    return this.response;
  }
}

describe("CLI Git provider service", () => {
  it("maps GitHub and GitLab list fixtures without reading credentials", async () => {
    const runner = new FixtureRunner();
    const github = new CliProviderAdapter("github", runner);
    runner.response = JSON.stringify([{ number: 9, title: "Fix parser", url: "https://github.test/o/r/pull/9", headRefName: "fix", baseRefName: "main", author: { login: "dev" }, state: "OPEN", body: "Details" }]);
    const gh = await github.listRequests("o/r");
    expect(gh[0]).toMatchObject({ id: "9", title: "Fix parser", sourceBranch: "fix", targetBranch: "main", author: "dev", state: "OPEN" });

    const gitlab = new CliProviderAdapter("gitlab", runner);
    runner.response = JSON.stringify([{ iid: 11, title: "Update build", web_url: "https://gitlab.test/g/r/-/merge_requests/11", source_branch: "build", target_branch: "main", author: { username: "qa" }, state: "opened" }]);
    const gl = await gitlab.listRequests("g/r");
    expect(gl[0]).toMatchObject({ id: "11", sourceBranch: "build", targetBranch: "main", author: "qa", state: "opened" });
    expect(runner.calls[0].args).toContain("--repo");
  });

  it("rejects provider repository option injection", async () => {
    const adapter = new CliProviderAdapter("github", new FixtureRunner());
    await expect(adapter.listRequests("--repo")).rejects.toThrow("namespace/name");
  });

  it("blocks create, merge and repository mutations without a persistent approval gate", async () => {
    const adapter = new CliProviderAdapter("github", new FixtureRunner());
    const service = new GitProviderService([adapter]);
    await expect(service.createRepository("github", { name: "new-repo", visibility: "private" })).rejects.toThrow("approval broker");
    await expect(service.createRequest("github", "org/repo", { title: "Title", sourceBranch: "feature", targetBranch: "main" })).rejects.toThrow("approval broker");
    await expect(service.mergeRequest("github", "org/repo", "12", "merge")).rejects.toThrow("approval broker");
  });

  it("binds approval to exact mutation operation, provider, target and arguments", async () => {
    const runner = new FixtureRunner();
    runner.response = "[]";
    const adapter = new CliProviderAdapter("github", runner);
    const approvals: unknown[] = [];
    const gate: SensitiveOperationGate = { async approve(input) { approvals.push(input); return true; } };
    const service = new GitProviderService([adapter], gate);
    // The CLI call is intentionally mocked; provider response verification must fail closed.
    await expect(service.createRepository("github", { name: "new-repo", visibility: "private" })).rejects.toThrow("could not be confirmed");
    expect(approvals).toEqual([{ operation: "repository.create", provider: "github", target: "new-repo", arguments: { name: "new-repo", visibility: "private" } }]);
    expect(runner.calls[0].args).toContain("--private");
  });

  it("does not run rejected approval", async () => {
    const runner = new FixtureRunner();
    const service = new GitProviderService([new CliProviderAdapter("github", runner)], { async approve() { return false; } });
    await expect(service.mergeRequest("github", "org/repo", "5", "squash")).rejects.toThrow("denied");
    expect(runner.calls).toHaveLength(0);
  });
});
