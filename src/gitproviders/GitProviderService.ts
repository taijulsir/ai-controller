import type { GitProviderAdapter, GitProviderId, MergeStrategy, ProviderRepository, ProviderRequest, ProviderStatus, ProviderVisibility, SensitiveOperationGate } from "./types";

/** Provider writes are fail-closed unless the caller supplies an approval gate. */
export class GitProviderService {
  private readonly providers: ReadonlyMap<GitProviderId, GitProviderAdapter>;
  constructor(adapters: readonly GitProviderAdapter[], private readonly gate?: SensitiveOperationGate) {
    this.providers = new Map(adapters.map((adapter) => [adapter.id, adapter]));
  }
  status(signal?: AbortSignal): Promise<readonly ProviderStatus[]> { return Promise.all([...this.providers.values()].map((provider) => provider.status(signal))); }
  listRepositories(provider: GitProviderId, limit?: number, signal?: AbortSignal): Promise<readonly ProviderRepository[]> { return this.get(provider).listRepositories(limit, signal); }
  listRequests(provider: GitProviderId, repository: string, signal?: AbortSignal): Promise<readonly ProviderRequest[]> { return this.get(provider).listRequests(validateRepository(repository), signal); }
  getRequest(provider: GitProviderId, repository: string, requestId: string, signal?: AbortSignal): Promise<ProviderRequest> { return this.get(provider).getRequest(validateRepository(repository), requestId, signal); }
  async createRepository(provider: GitProviderId, input: { name: string; visibility: ProviderVisibility; description?: string }): Promise<ProviderRepository> {
    await this.approve(provider, "repository.create", input.name, { name: input.name, visibility: input.visibility });
    return this.get(provider).createRepository(input);
  }
  async createRequest(provider: GitProviderId, repository: string, input: { title: string; description?: string; sourceBranch: string; targetBranch: string }): Promise<ProviderRequest> {
    const target = validateRepository(repository);
    await this.approve(provider, "request.create", target, input);
    return this.get(provider).createRequest(target, input);
  }
  async mergeRequest(provider: GitProviderId, repository: string, requestId: string, strategy: MergeStrategy): Promise<void> {
    const target = `${validateRepository(repository)}#${requestId}`;
    await this.approve(provider, "request.merge", target, { requestId, strategy });
    await this.get(provider).mergeRequest(validateRepository(repository), requestId, strategy);
  }
  private get(provider: GitProviderId): GitProviderAdapter { const adapter = this.providers.get(provider); if (!adapter) throw new Error(`Provider ${provider} is not configured.`); return adapter; }
  private async approve(provider: GitProviderId, operation: string, target: string, args: Readonly<Record<string, string>>): Promise<void> {
    if (!this.gate) throw new Error("Provider mutations are disabled because the persistent approval broker is not connected.");
    if (!await this.gate.approve({ operation, provider, target, arguments: args })) throw new Error("Provider operation was denied or approval was unavailable.");
  }
}

function validateRepository(value: string): string {
  const repository = value.trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || repository.startsWith("-") || repository.includes("..")) throw new Error("Repository must be a namespace/name path.");
  return repository;
}
