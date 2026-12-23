import type { ApprovalBroker, BrokerApproval } from "../approval/ApprovalBroker";
import type {
  AcceptedTaskResponse, AgentTaskService, BranchDto, ConversationDto, CreateConversationRequest,
  CreateMessageRequest, CreateProfileRequest, CreateProjectRequest, DiffResponse, DeviceDto,
  DeleteProjectRequest, GitActionRequest, GitLogEntryDto, Identifier, MessageDto, Page, PageQuery, ProfileDto,
  ProfileLoginInstructionsDto, ProfileStatusDto, ProjectDto, ProjectStatusDto, TaskDto,
  FileTreeDto, FileContentDto, FileWriteRequest, FileMoveRequest, FileDeleteRequest, ExecutionCapabilityDto,
} from "./contracts";
import type { GitProviderId, MergeStrategy, ProviderRepository, ProviderRequest, ProviderStatus, ProviderVisibility } from "../gitproviders/types";
import type { RuntimeDefinition, DockerRuntimeAdapter } from "../runtime/DockerRuntimeAdapter";
import type { RuntimeHistoryRecord, RuntimeSnapshot } from "../runtime/RuntimeService";
import type { PreviewState } from "../preview/PreviewService";

export interface ProfileService {
  list(): Promise<readonly ProfileDto[]> | readonly ProfileDto[];
  create(request: CreateProfileRequest): Promise<ProfileDto>;
  remove(profileId: Identifier): Promise<boolean>;
  status(profileId: Identifier): Promise<ProfileStatusDto | undefined>;
  loginInstructions(profileId: Identifier): ProfileLoginInstructionsDto;
}

export interface ConversationService {
  list(query: PageQuery & { readonly projectId?: Identifier }): Promise<Page<ConversationDto>>;
  create(request: CreateConversationRequest): Promise<ConversationDto>;
  get(conversationId: Identifier): Promise<ConversationDto | undefined>;
  listMessages(conversationId: Identifier, query: PageQuery): Promise<Page<MessageDto>>;
  addMessage(conversationId: Identifier, request: CreateMessageRequest): Promise<{
    readonly message: MessageDto;
    readonly task: AcceptedTaskResponse;
  }>;
}

export interface ProjectService {
  list(): Promise<readonly ProjectDto[]> | readonly ProjectDto[];
  get(projectId: Identifier): Promise<ProjectDto | undefined>;
  create(request: CreateProjectRequest): Promise<ProjectDto>;
  archive(projectId: Identifier): Promise<void | ProjectDto>;
  remove(projectId: Identifier, request?: DeleteProjectRequest): Promise<boolean>;
  status(projectId: Identifier): Promise<ProjectStatusDto>;
  diff(projectId: Identifier, filePath?: string): Promise<DiffResponse>;
  log(projectId: Identifier, query: PageQuery): Promise<Page<GitLogEntryDto>>;
  branches(projectId: Identifier): Promise<readonly BranchDto[]>;
  git(projectId: Identifier, request: GitActionRequest, requestId: Identifier): Promise<AcceptedTaskResponse>;
}

export interface ApiServices {
  readonly profiles: ProfileService;
  readonly conversations: ConversationService;
  readonly projects: ProjectService;
  readonly tasks: AgentTaskService;
  readonly approvals: ApprovalBroker;
  /** Returns the operator identity approved to settle requests from this paired device, or undefined to deny. */
  readonly approvalOperatorForDevice: (deviceId: Identifier) => string | undefined;
  readonly files: {
    tree(projectId: Identifier, path?: string): Promise<FileTreeDto>;
    read(projectId: Identifier, path: string): Promise<FileContentDto>;
    write(projectId: Identifier, request: FileWriteRequest): Promise<FileContentDto>;
    move(projectId: Identifier, request: FileMoveRequest): Promise<void>;
    delete(projectId: Identifier, path: string, requestId: Identifier): Promise<boolean>;
  };
  readonly executionCapabilities: () => ExecutionCapabilityDto;
  readonly providers: {
    status(): Promise<readonly ProviderStatus[]>;
    listRepositories(provider: GitProviderId, limit?: number): Promise<readonly ProviderRepository[]>;
    createRepository(provider: GitProviderId, input: { name: string; visibility: ProviderVisibility; description?: string }): Promise<ProviderRepository>;
    listRequests(provider: GitProviderId, repository: string): Promise<readonly ProviderRequest[]>;
    getRequest(provider: GitProviderId, repository: string, requestId: string): Promise<ProviderRequest>;
    createRequest(provider: GitProviderId, repository: string, input: { title: string; description?: string; sourceBranch: string; targetBranch: string }): Promise<ProviderRequest>;
    mergeRequest(provider: GitProviderId, repository: string, requestId: string, strategy: MergeStrategy): Promise<void>;
  };
  readonly runtime: {
    snapshot(): Promise<RuntimeSnapshot>;
    definition(projectId: Identifier): RuntimeDefinition | undefined;
    setDefinition(projectId: Identifier, definition: Omit<RuntimeDefinition, "projectId">): Promise<void>;
    operate(projectId: Identifier, action: "start" | "stop" | "restart" | "logs", tail?: number): Promise<{ output: string; record: RuntimeHistoryRecord }>;
    cleanupCandidates(): Promise<readonly { id: string; kind: "container" | "image" | "network" | "volume" }[]>;
    cleanup(candidates: readonly { id: string; kind: "container" | "image" | "network" | "volume" }[]): Promise<readonly RuntimeHistoryRecord[]>;
  };
  readonly preview: { status(projectId: Identifier): Promise<PreviewState>; start(projectId: Identifier): Promise<PreviewState>; stop(projectId: Identifier): Promise<PreviewState> };
  readonly environment: { names(projectId: Identifier): readonly { name: string; updatedAt?: string }[]; set(projectId: Identifier, name: string, value: string): void; delete(projectId: Identifier, name: string): void };
}

export interface ApiDatabaseViews {
  listDevices(): readonly DeviceDto[];
}

export interface ApiAuditWriter {
  record(actor: Identifier, action: string, target: string, result: string): void;
}
