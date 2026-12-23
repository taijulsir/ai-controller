import type {
  ApprovalDto, BranchDto, ConversationDto, CreateProjectRequest, DiffDto, DiffResponse, GitAction, GitLogEntryDto,
  HealthDto, MessageDto, Page, PairResponse, ProfileDto, ProfileLoginInstructionsDto, ProfileStatusDto, ProjectDto, ProjectStatusDto, FileTreeDto, FileContentDto, ExecutionCapabilityDto,
  ProviderId, ResourceSampleDto, ServerEvent, TaskDto,
} from "../contracts";

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

export class ApiClient {
  readonly baseUrl: string;

  constructor(baseUrl: string, private readonly token?: string, private readonly fetcher: typeof fetch = fetch) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  async pair(code: string, name: string): Promise<PairResponse> {
    return this.request("/v1/pair", { method: "POST", body: { code, name }, authenticated: false });
  }
  health(): Promise<HealthDto> { return this.request("/v1/health", { authenticated: false }); }
  resources(): Promise<ResourceSampleDto> { return this.request("/v1/resources"); }
  executionCapabilities(): Promise<ExecutionCapabilityDto> { return this.request("/v1/execution-capabilities"); }
  profiles(): Promise<Page<ProfileDto>> { return this.request("/v1/profiles"); }
  createProfile(provider: ProviderId, label: string): Promise<ProfileDto> { return this.request("/v1/profiles", { method: "POST", body: { provider, label } }); }
  profileStatus(id: string): Promise<ProfileStatusDto> { return this.request(`/v1/profiles/${encodeURIComponent(id)}/status`); }
  profileLoginInstructions(id: string): Promise<ProfileLoginInstructionsDto> { return this.request(`/v1/profiles/${encodeURIComponent(id)}/login-instructions`); }
  projects(): Promise<Page<ProjectDto>> { return this.request("/v1/projects"); }
  createProject(body: CreateProjectRequest): Promise<ProjectDto> { return this.request("/v1/projects", { method: "POST", body }); }
  archiveProject(id: string): Promise<void | ProjectDto> { return this.request(`/v1/projects/${encodeURIComponent(id)}/archive`, { method: "POST" }); }
  unregisterProject(id: string): Promise<void> { return this.request(`/v1/projects/${encodeURIComponent(id)}`, { method: "DELETE", body: {} }); }
  projectStatus(id: string): Promise<ProjectStatusDto> { return this.request(`/v1/projects/${encodeURIComponent(id)}/status`); }
  projectDiff(id: string, filePath?: string): Promise<DiffResponse> {
    const query = filePath ? `?path=${encodeURIComponent(filePath)}` : "";
    return this.request(`/v1/projects/${encodeURIComponent(id)}/diff${query}`);
  }
  projectLog(id: string): Promise<Page<GitLogEntryDto>> { return this.request(`/v1/projects/${encodeURIComponent(id)}/log?limit=30`); }
  branches(id: string): Promise<Page<BranchDto>> { return this.request(`/v1/projects/${encodeURIComponent(id)}/branches`); }
  files(id: string, directory = ""): Promise<FileTreeDto> { const query = directory ? `?path=${encodeURIComponent(directory)}` : ""; return this.request(`/v1/projects/${encodeURIComponent(id)}/files${query}`); }
  file(id: string, filePath: string): Promise<FileContentDto> { return this.request(`/v1/projects/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`); }
  saveFile(id: string, filePath: string, content: string, expectedSize?: number): Promise<FileContentDto> { return this.request(`/v1/projects/${encodeURIComponent(id)}/file`, { method: "PUT", body: { path: filePath, content, ...(expectedSize === undefined ? {} : { expectedSize }) } }); }
  moveFile(id: string, filePath: string, destination: string): Promise<{ moved: boolean }> { return this.request(`/v1/projects/${encodeURIComponent(id)}/files/move`, { method: "POST", body: { path: filePath, destination } }); }
  deleteFile(id: string, filePath: string): Promise<{ deleted: boolean }> { return this.request(`/v1/projects/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`, { method: "DELETE" }); }
  gitAction(id: string, action: GitAction, args: Readonly<Record<string, string | number | boolean | null>>): Promise<{ taskId: string }> {
    return this.request(`/v1/projects/${encodeURIComponent(id)}/git/${action}`, { method: "POST", body: { arguments: args } });
  }
  conversations(projectId?: string): Promise<Page<ConversationDto>> {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return this.request(`/v1/conversations${query}`);
  }
  createConversation(projectId: string, profileId: string, title?: string): Promise<ConversationDto> {
    return this.request("/v1/conversations", { method: "POST", body: { projectId, profileId, ...(title ? { title } : {}) } });
  }
  messages(id: string): Promise<Page<MessageDto>> { return this.request(`/v1/conversations/${encodeURIComponent(id)}/messages?limit=100`); }
  addMessage(id: string, content: string): Promise<{ taskId: string }> {
    return this.request(`/v1/conversations/${encodeURIComponent(id)}/messages`, { method: "POST", body: { content } });
  }
  tasks(projectId?: string): Promise<Page<TaskDto>> {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return this.request(`/v1/tasks${query}`);
  }
  task(id: string): Promise<TaskDto> { return this.request(`/v1/tasks/${encodeURIComponent(id)}`); }
  cancelTask(id: string): Promise<{ cancelled: boolean }> { return this.request(`/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" }); }
  retryTask(id: string): Promise<{ taskId: string }> { return this.request(`/v1/tasks/${encodeURIComponent(id)}/retry`, { method: "POST" }); }
  approvals(): Promise<Page<ApprovalDto>> { return this.request("/v1/approvals"); }
  decideApproval(id: string, bindingHash: string, decision: "approve" | "deny"): Promise<{ approval: ApprovalDto }> {
    return this.request(`/v1/approvals/${encodeURIComponent(id)}`, { method: "POST", body: { decision, bindingHash } });
  }

  websocketUrl(): string { return `${this.baseUrl.replace(/^http/, "ws")}/v1/ws`; }

  connectEvents(since: number, onEvent: (event: ServerEvent) => void, onState?: (state: "connecting" | "open" | "closed" | "error") => void): () => void {
    if (!this.token) throw new ApiError(401, "Pair this device before opening the event stream.");
    let stopped = false;
    let latestSeq = since;
    let socket: WebSocket | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    const open = (): void => {
      if (stopped) return;
      onState?.("connecting");
      socket = new WebSocket(this.websocketUrl());
      socket.onopen = () => {
        delay = 500;
        onState?.("open");
        socket?.send(JSON.stringify({ type: "auth", token: this.token, since: latestSeq }));
      };
      socket.onmessage = (message) => {
        try {
          const event = JSON.parse(String(message.data)) as ServerEvent;
          if (!Number.isSafeInteger(event.seq) || event.seq <= latestSeq) return;
          latestSeq = event.seq;
          onEvent(event);
        } catch { /* Ignore malformed server frames and keep the connection alive. */ }
      };
      socket.onerror = () => onState?.("error");
      socket.onclose = () => {
        onState?.("closed");
        if (!stopped) {
          retryTimer = setTimeout(open, delay);
          delay = Math.min(delay * 2, 10_000);
        }
      };
    };
    open();
    return () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      socket?.close();
    };
  }

  private async request<T>(path: string, options: { method?: string; body?: unknown; authenticated?: boolean } = {}): Promise<T> {
    if (options.authenticated !== false && !this.token) throw new ApiError(401, "Pair this device before continuing.");
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: {
          ...(options.authenticated === false ? {} : { authorization: `Bearer ${this.token}` }),
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch {
      throw new ApiError(0, "Cannot reach the controller. Check the address and network, then retry.");
    }
    if (response.status === 204) return undefined as T;
    const payload = await response.json().catch(() => undefined) as { error?: { code?: string; message?: string } } | undefined;
    if (!response.ok) throw new ApiError(response.status, payload?.error?.message ?? `Request failed (${response.status}).`, payload?.error?.code);
    return payload as T;
  }
}

export function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(trimmed)) throw new Error("Enter an HTTP or HTTPS controller address.");
  const parsed = new URL(trimmed);
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("Controller address must not contain credentials, a query, or a fragment.");
  return parsed.toString().replace(/\/+$/, "");
}
