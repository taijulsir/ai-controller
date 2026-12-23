export type GitProviderId = "github" | "gitlab";
export type ProviderVisibility = "private" | "public";
export type MergeStrategy = "merge" | "squash" | "rebase";

export interface ProviderRepository {
  id: string;
  fullName: string;
  url: string;
  private: boolean;
  description?: string;
}

export interface ProviderRequest {
  id: string;
  title: string;
  url: string;
  sourceBranch: string;
  targetBranch: string;
  author: string;
  state: string;
  description?: string;
}

export interface ProviderStatus {
  provider: GitProviderId;
  available: boolean;
  authenticated: boolean;
  capabilities: readonly string[];
  message?: string;
}

export interface GitProviderAdapter {
  readonly id: GitProviderId;
  status(signal?: AbortSignal): Promise<ProviderStatus>;
  listRepositories(limit?: number, signal?: AbortSignal): Promise<readonly ProviderRepository[]>;
  createRepository(input: { name: string; visibility: ProviderVisibility; description?: string }, signal?: AbortSignal): Promise<ProviderRepository>;
  listRequests(repository: string, signal?: AbortSignal): Promise<readonly ProviderRequest[]>;
  getRequest(repository: string, requestId: string, signal?: AbortSignal): Promise<ProviderRequest>;
  createRequest(repository: string, input: { title: string; description?: string; sourceBranch: string; targetBranch: string }, signal?: AbortSignal): Promise<ProviderRequest>;
  mergeRequest(repository: string, requestId: string, strategy: MergeStrategy, signal?: AbortSignal): Promise<void>;
}

export interface ProviderCommandRunner {
  run(executable: string, args: readonly string[], cwd: string, signal?: AbortSignal): Promise<string>;
}

export interface SensitiveOperationGate {
  approve(input: { operation: string; provider: GitProviderId; target: string; arguments: Readonly<Record<string, string>> }): Promise<boolean>;
}
