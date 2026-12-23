/** Shared, transport-neutral contracts for the v1 API and event stream. */

export type ProviderId = "claude" | "codex";
export type Identifier = string;
export type IsoTimestamp = string;

export interface ErrorResponse {
  readonly error: {
    readonly code: string;
    readonly message: string;
  };
}

export interface PageQuery {
  readonly limit?: number;
  readonly before?: string;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextBefore?: string;
}

export interface PairRequest {
  readonly code: string;
  readonly name: string;
}

export interface PairResponse {
  readonly deviceId: Identifier;
  readonly token: string;
}

export interface DeviceDto {
  readonly id: Identifier;
  readonly name: string;
  readonly createdAt: IsoTimestamp;
  readonly revokedAt?: IsoTimestamp;
}

export interface ProfileDto {
  readonly id: Identifier;
  readonly provider: ProviderId;
  readonly label: string;
  readonly createdAt: IsoTimestamp;
}

export interface CreateProfileRequest {
  readonly provider: ProviderId;
  readonly label: string;
}

export interface ProfileStatusDto {
  readonly profileId: Identifier;
  readonly provider: ProviderId;
  readonly loggedIn: boolean;
}

export interface ProfileLoginInstructionsDto {
  readonly provider: ProviderId;
  readonly windows: string;
  readonly unix: string;
}

export interface ProjectDto {
  readonly id: Identifier;
  readonly name: string;
  readonly path: string;
  readonly defaultBranch?: string;
  readonly remoteUrl?: string;
  readonly archivedAt?: IsoTimestamp;
}

export type CreateProjectRequest =
  | {
      readonly kind: "register";
      readonly name: string;
      readonly path: string;
      readonly defaultBranch?: string;
    }
  | {
      readonly kind: "clone";
      readonly name: string;
      readonly url: string;
      readonly destinationName?: string;
      readonly defaultBranch?: string;
    };

export interface DeleteProjectRequest {
  /** Omitted/false unregisters only. True requires a separate physical-delete approval. */
  readonly deleteFiles?: boolean;
}

/*
 * Compatibility shape retained for callers preparing project input before
 * choosing the explicit register/clone operation.
 */
export interface RegisterProjectRequest {
  readonly name: string;
  readonly path: string;
  readonly defaultBranch?: string;
  readonly remoteUrl?: string;
}

export interface ProjectStatusDto {
  readonly projectId: Identifier;
  readonly branch?: string;
  readonly clean: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly changedFiles: number;
}

export interface DiffDto {
  readonly path?: string;
  readonly diff: string;
}

export interface DiffResponse {
  readonly items: readonly DiffDto[];
}

export interface GitLogEntryDto {
  readonly hash: string;
  readonly subject: string;
  readonly author: string;
  readonly authoredAt: IsoTimestamp;
}

export interface BranchDto {
  readonly name: string;
  readonly current: boolean;
  readonly remote?: string;
}

export type GitAction = "commit" | "push" | "force-push" | "branch" | "branch-delete" | "switch" | "merge" | "rebase" | "sync" | "discard" | "pr";

/** `arguments` are the exact action arguments shown to the approval operator. */
export interface GitActionRequest {
  readonly action: GitAction;
  readonly arguments: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AcceptedTaskResponse {
  readonly taskId: Identifier;
}

export interface CreateAgentTaskRequest {
  readonly projectId: Identifier;
  readonly conversationId?: Identifier;
  readonly profileId: Identifier;
  readonly prompt: string;
  readonly mode: "read" | "edit";
}

export interface AgentTaskService {
  submit(request: CreateAgentTaskRequest): Promise<AcceptedTaskResponse>;
  get(taskId: Identifier): Promise<TaskDto | undefined>;
  list(query: PageQuery & { readonly projectId?: Identifier }): Promise<Page<TaskDto>>;
  cancel(taskId: Identifier): Promise<boolean>;
  retry(taskId: Identifier): Promise<AcceptedTaskResponse>;
}

/** Shared read/write lock boundary used by agent tasks and project Git operations. */
export interface ProjectLock {
  acquire(projectId: Identifier, mode: "read" | "write", signal?: AbortSignal): Promise<() => void>;
}

export interface ConversationDto {
  readonly id: Identifier;
  readonly projectId: Identifier;
  readonly profileId: Identifier;
  readonly title: string;
  readonly createdAt: IsoTimestamp;
}

export interface CreateConversationRequest {
  readonly projectId: Identifier;
  readonly profileId: Identifier;
  readonly title?: string;
}

export interface MessageDto {
  readonly id: Identifier;
  readonly conversationId: Identifier;
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly createdAt: IsoTimestamp;
}

export interface CreateMessageRequest {
  readonly content: string;
}

export type TaskStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";

export interface TaskDto {
  readonly id: Identifier;
  readonly kind: string;
  readonly projectId?: Identifier;
  readonly conversationId?: Identifier;
  readonly status: TaskStatus;
  readonly error?: string;
  readonly createdAt: IsoTimestamp;
  readonly startedAt?: IsoTimestamp;
  readonly endedAt?: IsoTimestamp;
}

export interface ApprovalDto {
  readonly id: Identifier;
  readonly taskId?: Identifier;
  readonly action: string;
  /** Redacted, exact arguments bound to this approval request. */
  readonly arguments: unknown;
  readonly projectId?: Identifier;
  readonly authorizedOperatorId: Identifier;
  readonly bindingHash: string;
  readonly status: "pending" | "approved" | "denied" | "expired" | "cancelled";
  readonly createdAt: IsoTimestamp;
  readonly expiresAt: IsoTimestamp;
  readonly decidedAt?: IsoTimestamp;
  readonly decidedBy?: Identifier;
  readonly reason?: string;
}

export interface DecideApprovalRequest {
  readonly decision: "approve" | "deny";
  readonly bindingHash: string;
}

export interface HealthDto {
  readonly status: "ok";
  readonly version: string;
  readonly uptimeSeconds: number;
}

export interface ResourceSampleDto {
  readonly sampledAt: IsoTimestamp;
  readonly cpuPercent: number;
  readonly memoryPercent: number;
  readonly diskPercent: number;
  readonly warnings?: readonly string[];
}

export interface FileEntryDto { readonly name: string; readonly path: string; readonly kind: "file" | "directory"; readonly size?: number }
export interface FileTreeDto { readonly projectId: Identifier; readonly path: string; readonly entries: readonly FileEntryDto[] }
export interface FileContentDto { readonly projectId: Identifier; readonly path: string; readonly content: string; readonly size: number }
export interface FileWriteRequest { readonly path: string; readonly content: string; readonly expectedSize?: number }
export interface FileMoveRequest { readonly path: string; readonly destination: string }
export interface FileDeleteRequest { readonly path: string }
export interface ExecutionCapabilityDto { readonly aiEdit: "disabled"; readonly commandBroker: "disabled"; readonly terminal: "disabled"; readonly reason: string }

export interface WebSocketAuthMessage {
  readonly type: "auth";
  readonly token: string;
  readonly since?: number;
}

export interface EventPayloads {
  readonly "task.status": { readonly task: TaskDto };
  readonly "agent.text": { readonly text: string };
  readonly "agent.tool": { readonly name: string; readonly summary: string };
  readonly "agent.usage": { readonly inputTokens?: number; readonly outputTokens?: number };
  readonly "approval.requested": { readonly approval: ApprovalDto };
  readonly "approval.resolved": { readonly approval: ApprovalDto };
  readonly "resource.sample": ResourceSampleDto;
  readonly error: { readonly code: string; readonly message: string };
}

export type EventType = keyof EventPayloads;

export type ServerEvent = {
  readonly [K in EventType]: {
    readonly seq: number;
    readonly type: K;
    readonly at: IsoTimestamp;
    readonly taskId?: Identifier;
    readonly projectId?: Identifier;
    readonly data: EventPayloads[K];
  }
}[EventType];
