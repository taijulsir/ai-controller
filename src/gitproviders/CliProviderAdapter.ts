import { resolveExecutableOnPath } from "../process/resolveCli";
import { runProcess } from "../process/runProcess";
import type { GitProviderAdapter, GitProviderId, MergeStrategy, ProviderCommandRunner, ProviderRepository, ProviderRequest, ProviderStatus, ProviderVisibility } from "./types";

export class SafeProviderCommandRunner implements ProviderCommandRunner {
  async run(executable: string, args: readonly string[], cwd: string, signal?: AbortSignal): Promise<string> {
    const result = await runProcess(executable, [...args], { cwd, signal, timeoutMs: 60_000, maxBuffer: 2 * 1024 * 1024 });
    return String(result.stdout).trim();
  }
}

/** Uses the official gh/glab CLIs and their own login stores; controller never reads credentials. */
export class CliProviderAdapter implements GitProviderAdapter {
  constructor(readonly id: GitProviderId, private readonly runner: ProviderCommandRunner = new SafeProviderCommandRunner(), private readonly executable = id === "github" ? "gh" : "glab") {}

  async status(signal?: AbortSignal): Promise<ProviderStatus> {
    if (!resolveExecutableOnPath(this.executable)) return { provider: this.id, available: false, authenticated: false, capabilities: [], message: `${this.executable} CLI is not installed or not on PATH.` };
    try {
      await this.run(this.authStatusArgs(), signal);
      return { provider: this.id, available: true, authenticated: true, capabilities: ["repository.list", "repository.create", "request.list", "request.detail", "request.create", "request.merge"] };
    } catch {
      return { provider: this.id, available: true, authenticated: false, capabilities: ["repository.list", "repository.create", "request.list", "request.detail", "request.create", "request.merge"], message: `Sign in with the official ${this.executable} CLI on the controller host.` };
    }
  }

  async listRepositories(limit = 100, signal?: AbortSignal): Promise<readonly ProviderRepository[]> {
    const cap = boundedLimit(limit);
    const args = this.id === "github" ? ["repo", "list", "--limit", String(cap), "--json", "nameWithOwner,url,isPrivate,description"] : ["repo", "list", "--per-page", String(cap), "--output", "json"];
    const raw = parseArray(await this.run(args, signal));
    return raw.map((value) => {
      const item = object(value);
      const fullName = stringField(item, this.id === "github" ? "nameWithOwner" : "path_with_namespace", this.id === "gitlab" ? "pathWithNamespace" : "fullName");
      return { id: stringField(item, "id") || fullName, fullName, url: stringField(item, this.id === "github" ? "url" : "web_url", "webUrl"), private: item.isPrivate === true || item.visibility === "private", ...(optionalString(item.description) ? { description: optionalString(item.description)! } : {}) };
    });
  }

  async createRepository(input: { name: string; visibility: ProviderVisibility; description?: string }, signal?: AbortSignal): Promise<ProviderRepository> {
    validateName(input.name);
    const args = this.id === "github"
      ? ["repo", "create", input.name, `--${input.visibility}`, "--confirm", ...(input.description ? ["--description", input.description] : [])]
      : ["repo", "create", input.name, "--visibility", input.visibility, ...(input.description ? ["--description", input.description] : [])];
    const output = await this.run(args, signal);
    const url = output.split(/\r?\n/).map((line) => line.trim()).find((line) => /^https:\/\//i.test(line));
    if (url) {
      try {
        const parsed = new URL(url);
        const fullName = parsed.pathname.replace(/^\//, "").replace(/\.git$/i, "");
        if (!parsed.username && !parsed.password && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)) {
          return { id: fullName, fullName, url: parsed.toString(), private: input.visibility === "private", ...(input.description ? { description: input.description } : {}) };
        }
      } catch { /* Use the bounded provider list as confirmation fallback. */ }
    }
    const repos = await this.listRepositories(100, signal);
    const found = repos.find((repo) => repo.fullName === input.name || repo.fullName.endsWith(`/${input.name}`));
    if (!found) throw new Error("Provider reported success but the new repository could not be confirmed.");
    return found;
  }

  async listRequests(repository: string, signal?: AbortSignal): Promise<readonly ProviderRequest[]> {
    repository = validateRepository(repository);
    const args = this.id === "github"
      ? ["pr", "list", "--repo", repository, "--state", "open", "--json", "number,title,url,headRefName,baseRefName,author,state,body"]
      : ["mr", "list", "--repo", repository, "--state", "opened", "--output", "json"];
    return parseArray(await this.run(args, signal)).map((value) => mapRequest(this.id, object(value)));
  }

  async getRequest(repository: string, requestId: string, signal?: AbortSignal): Promise<ProviderRequest> {
    repository = validateRepository(repository);
    validateRequestId(requestId);
    const args = this.id === "github"
      ? ["pr", "view", requestId, "--repo", repository, "--json", "number,title,url,headRefName,baseRefName,author,state,body"]
      : ["mr", "view", requestId, "--repo", repository, "--output", "json"];
    return mapRequest(this.id, object(parseJson(await this.run(args, signal))));
  }

  async createRequest(repository: string, input: { title: string; description?: string; sourceBranch: string; targetBranch: string }, signal?: AbortSignal): Promise<ProviderRequest> {
    repository = validateRepository(repository);
    for (const [label, value] of Object.entries(input)) if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${label} contains control characters.`);
    if (!input.title.trim() || !input.sourceBranch.trim() || !input.targetBranch.trim()) throw new Error("Title, source branch and target branch are required.");
    const args = this.id === "github"
      ? ["pr", "create", "--repo", repository, "--title", input.title, "--head", input.sourceBranch, "--base", input.targetBranch, "--body", input.description ?? ""]
      : ["mr", "create", "--repo", repository, "--title", input.title, "--source-branch", input.sourceBranch, "--target-branch", input.targetBranch, ...(input.description ? ["--description", input.description] : [])];
    const output = await this.run(args, signal);
    const url = output.split(/\r?\n/).find((line) => /^https:\/\//.test(line.trim()))?.trim();
    if (url) {
      const number = url.match(/\/(?:pull|merge_requests)\/(\d+)/)?.[1];
      if (number) return this.getRequest(repository, number, signal);
    }
    throw new Error("Provider did not return a verifiable pull/merge request URL.");
  }

  async mergeRequest(repository: string, requestId: string, strategy: MergeStrategy, signal?: AbortSignal): Promise<void> {
    repository = validateRepository(repository);
    validateRequestId(requestId);
    const args = this.id === "github" ? ["pr", "merge", requestId, "--repo", repository, `--${strategy}`] : ["mr", "merge", requestId, "--repo", repository, ...(strategy === "merge" ? [] : [`--${strategy}`])];
    await this.run(args, signal);
  }

  private authStatusArgs(): string[] { return this.id === "github" ? ["auth", "status"] : ["auth", "status"]; }
  private run(args: readonly string[], signal?: AbortSignal): Promise<string> { return this.runner.run(this.executable, args, process.cwd(), signal); }
}

function boundedLimit(value: number): number { return Number.isInteger(value) ? Math.max(1, Math.min(100, value)) : 50; }
function validateName(value: string): void { if (!/^[A-Za-z0-9_.-]{1,100}$/.test(value) || value === "." || value === "..") throw new Error("Repository name is invalid."); }
function validateRepository(value: string): string { const repository = value.trim(); if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || repository.startsWith("-") || repository.includes("..")) throw new Error("Repository must be a namespace/name path."); return repository; }
function validateRequestId(value: string): void { if (!/^[1-9][0-9]{0,11}$/.test(value)) throw new Error("Request ID must be a positive numeric identifier."); }
function parseJson(text: string): unknown { try { return JSON.parse(text) as unknown; } catch { throw new Error("Provider CLI returned invalid JSON."); } }
function parseArray(text: string): unknown[] { const parsed = parseJson(text); if (!Array.isArray(parsed)) throw new Error("Provider CLI returned an invalid list."); return parsed; }
function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function optionalString(value: unknown): string | undefined { return typeof value === "string" && value ? value : undefined; }
function stringField(item: Record<string, unknown>, ...keys: string[]): string { for (const key of keys) { const value = optionalString(item[key]); if (value) return value; } return ""; }
function mapRequest(provider: GitProviderId, item: Record<string, unknown>): ProviderRequest {
  const authorValue = object(item.author);
  const id = String(item.number ?? item.iid ?? item.id ?? "");
  return { id, title: stringField(item, "title"), url: stringField(item, "url", "web_url", "webUrl"), sourceBranch: stringField(item, provider === "github" ? "headRefName" : "source_branch", "sourceBranch"), targetBranch: stringField(item, provider === "github" ? "baseRefName" : "target_branch", "targetBranch"), author: stringField(authorValue, "login", "username", "name") || stringField(item, "author"), state: stringField(item, "state", "state_name", "status"), ...(optionalString(item.body) || optionalString(item.description) ? { description: optionalString(item.body) ?? optionalString(item.description) } : {}) };
}
