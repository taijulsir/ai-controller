import { randomUUID } from "node:crypto";
import { resolveExecutableOnPath } from "../process/resolveCli";
import { GithubCommandRunner } from "../github/GithubCommandRunner";
import type { ApprovalBroker } from "../approval/ApprovalBroker";
import type { Database } from "../store/Database";
import type { EventBus } from "../events/EventBus";
import type { ProfileService } from "../agents/ProfileService";
import type { ConversationService } from "../agents/ConversationService";
import type { TaskQueue } from "../agents/TaskQueue";
import type { ProjectService } from "../projects/ProjectService";
import type { GitAction, GitActionRequest, TaskDto, TaskStatus } from "./contracts";
import type { ApiServices } from "./services";
import { redactSecrets } from "../security/redact";
import { FileManager } from "../files/FileManager";
import { CliProviderAdapter } from "../gitproviders/CliProviderAdapter";
import { GitProviderService } from "../gitproviders/GitProviderService";
import type { GitProviderId, MergeStrategy, ProviderVisibility } from "../gitproviders/types";
import { DockerRuntimeAdapter, type RuntimeDefinition } from "../runtime/DockerRuntimeAdapter";
import { RuntimeService, type RuntimeHistoryRecord } from "../runtime/RuntimeService";
import { EnvironmentVault, type EncryptedEnvironmentValue } from "../preview/EnvironmentVault";
import { DisabledPreviewExecutionGate, PreviewService } from "../preview/PreviewService";
import { resolveProjectPath } from "../projects/pathGuard";
import { lstat } from "node:fs/promises";
import { validateComposeSafety } from "../runtime/validateComposeSafety";

interface GitTaskInput { action: GitAction; arguments: GitActionRequest["arguments"]; approvalCorrelationId: string }
interface TaskRow { id: string; kind: string; project_id: string | null; conversation_id: string | null; status: TaskStatus; error: string | null; created_at: string; started_at: string | null; ended_at: string | null; input: string }

/** Persistent Git action worker. Every mutating operation goes through ProjectService's approval gate. */
export class GitTaskManager {
  private readonly active = new Map<string, { controller: AbortController; approvalCorrelationId: string }>();
  private started = false;
  private scheduled = false;

  constructor(
    private readonly database: Database,
    private readonly events: EventBus,
    private readonly projects: ProjectService,
    private readonly approvals: ApprovalBroker,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.database.transaction(() => this.database.connection.prepare(
      "UPDATE tasks SET status = 'interrupted', error = ?, ended_at = ? WHERE kind = 'git' AND status = 'running'",
    ).run("Git action interrupted because the controller restarted.", new Date().toISOString()));
    this.schedule();
  }

  async submit(projectId: string, request: GitActionRequest): Promise<{ taskId: string }> {
    const taskId = randomUUID();
    const input: GitTaskInput = { action: request.action, arguments: request.arguments, approvalCorrelationId: `api-git:${taskId}` };
    const createdAt = new Date().toISOString();
    this.database.transaction(() => this.database.connection.prepare(
      "INSERT INTO tasks(id, kind, project_id, status, input, created_at) VALUES (?, 'git', ?, 'queued', ?, ?)",
    ).run(taskId, projectId, JSON.stringify(input), createdAt));
    this.emit(taskId);
    this.schedule();
    return { taskId };
  }

  async cancel(taskId: string): Promise<boolean> {
    const active = this.active.get(taskId);
    if (active) {
      active.controller.abort();
      this.approvals.reject(active.approvalCorrelationId, "Git action cancelled from the paired device.");
      return true;
    }
    const changed = this.database.transaction(() => Number(this.database.connection.prepare(
      "UPDATE tasks SET status = 'cancelled', error = ?, ended_at = ? WHERE id = ? AND kind = 'git' AND status = 'queued'",
    ).run("Cancelled before execution.", new Date().toISOString(), taskId).changes));
    if (!changed) return false;
    this.emit(taskId);
    return true;
  }

  async retry(taskId: string): Promise<{ taskId: string }> {
    const row = this.database.connection.prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'git'").get(taskId) as TaskRow | undefined;
    if (!row || !["failed", "cancelled", "interrupted"].includes(row.status)) throw new Error("Only failed, cancelled, or interrupted Git actions can be retried.");
    const input = JSON.parse(row.input) as GitTaskInput;
    return this.submit(row.project_id!, { action: input.action, arguments: input.arguments });
  }

  private schedule(): void {
    if (!this.started || this.scheduled || this.active.size > 0) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const row = this.database.connection.prepare("SELECT * FROM tasks WHERE kind = 'git' AND status = 'queued' ORDER BY created_at, id LIMIT 1").get() as TaskRow | undefined;
      if (!row || this.active.size > 0) return;
      const controller = new AbortController();
      const input = JSON.parse(row.input) as GitTaskInput;
      this.active.set(row.id, { controller, approvalCorrelationId: input.approvalCorrelationId });
      void this.execute(row, input, controller).finally(() => {
        this.active.delete(row.id);
        this.schedule();
      });
    });
  }

  private async execute(row: TaskRow, input: GitTaskInput, controller: AbortController): Promise<void> {
    this.database.transaction(() => this.database.connection.prepare("UPDATE tasks SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'").run(new Date().toISOString(), row.id));
    this.emit(row.id);
    let error: string | undefined;
    try {
      const project = this.projects.list().find((candidate) => candidate.id === row.project_id);
      if (!project) throw new Error("Project was removed before the Git action started.");
      await this.projects.runGitAction(
        { projectId: row.project_id!, action: input.action, arguments: input.arguments, correlationId: input.approvalCorrelationId },
        (git) => runGitAction(input.action, input.arguments, git, project.path, resolveExecutableOnPath("gh"), controller.signal),
        controller.signal,
      );
    } catch (cause) {
      if (!controller.signal.aborted) error = cause instanceof Error ? redactSecrets(cause.message) : "Git action failed.";
    }
    const status: TaskStatus = controller.signal.aborted ? "cancelled" : error ? "failed" : "succeeded";
    this.database.transaction(() => this.database.connection.prepare("UPDATE tasks SET status = ?, error = ?, ended_at = ? WHERE id = ?").run(status, error ?? null, new Date().toISOString(), row.id));
    this.emit(row.id);
  }

  private emit(taskId: string): void {
    const row = this.database.connection.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow | undefined;
    if (row) this.events.publish("task.status", { task: taskDto(row) }, { taskId: row.id, projectId: row.project_id ?? undefined });
  }
}

export interface LocalApiServices extends ApiServices {
  readonly gitTasks: GitTaskManager;
  start(): void;
}

export function createLocalApiServices(options: {
  database: Database; events: EventBus; profiles: ProfileService; conversations: ConversationService;
  tasks: TaskQueue; projects: ProjectService; approvals: ApprovalBroker; operatorId: string;
}): LocalApiServices {
  const gitTasks = new GitTaskManager(options.database, options.events, options.projects, options.approvals);
  const files = new FileManager(options.projects, options.approvals);
  const providers = new GitProviderService([new CliProviderAdapter("github"), new CliProviderAdapter("gitlab")], {
    approve: ({ operation, provider, target, arguments: args }) => options.approvals.requestGateApproval({
      correlationId: `provider:${randomUUID()}`, summary: `${provider} ${operation}: ${target}`,
      detail: `Exact provider action arguments:\n${JSON.stringify(args, null, 2)}`,
    }),
  });
  const runtimeHistory = {
    append(record: RuntimeHistoryRecord) {
      options.database.connection.prepare("INSERT INTO runtime_history(id, project_id, action, status, at, detail) VALUES (?, ?, ?, ?, ?, ?)")
        .run(record.id, record.projectId, record.action, record.status, record.at, record.detail ? redactSecrets(record.detail) : null);
    },
    list(limit: number): readonly RuntimeHistoryRecord[] {
      const rows = options.database.connection.prepare("SELECT * FROM runtime_history ORDER BY at DESC LIMIT ?").all(Math.max(1, Math.min(limit, 100))) as Array<{ id: string; project_id: string; action: string; status: RuntimeHistoryRecord["status"]; at: string; detail: string | null }>;
      return rows.map((row) => ({ id: row.id, projectId: row.project_id, action: row.action, status: row.status, at: row.at, ...(row.detail ? { detail: redactSecrets(row.detail) } : {}) }));
    },
  };
  const docker = new DockerRuntimeAdapter();
  const getRuntimeDefinition = (projectId: string): RuntimeDefinition | undefined => {
    const row = options.database.connection.prepare("SELECT * FROM runtime_definitions WHERE project_id = ?").get(projectId) as { compose_files_json: string; service: string | null; cpu_limit: number | null; memory_limit_bytes: number | null } | undefined;
    return row ? { projectId, composeFiles: JSON.parse(row.compose_files_json) as string[], ...(row.service ? { service: row.service } : {}), ...(row.cpu_limit === null ? {} : { cpuLimit: row.cpu_limit }), ...(row.memory_limit_bytes === null ? {} : { memoryLimitBytes: row.memory_limit_bytes }) } : undefined;
  };
  const runtime = new RuntimeService(docker, getRuntimeDefinition, {
    request: (action, projectId, detail) => options.approvals.requestGateApproval({ correlationId: `runtime:${randomUUID()}`, projectId: projectId === "docker" ? undefined : projectId, summary: action, detail: JSON.stringify(detail) }),
  }, runtimeHistory);
  const environmentStore = {
    put(value: EncryptedEnvironmentValue) { options.database.connection.prepare("INSERT INTO environment_values(project_id,name,nonce,tag,ciphertext,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(project_id,name) DO UPDATE SET nonce=excluded.nonce,tag=excluded.tag,ciphertext=excluded.ciphertext,updated_at=excluded.updated_at").run(value.projectId, value.name, value.nonce, value.tag, value.ciphertext, value.updatedAt); },
    get(projectId: string, name: string): EncryptedEnvironmentValue | undefined { const row = options.database.connection.prepare("SELECT * FROM environment_values WHERE project_id=? AND name=?").get(projectId, name) as { project_id: string; name: string; nonce: string; tag: string; ciphertext: string; updated_at: string } | undefined; return row ? { projectId: row.project_id, name: row.name, nonce: row.nonce, tag: row.tag, ciphertext: row.ciphertext, updatedAt: row.updated_at } : undefined; },
    listNames(projectId: string): readonly string[] { return (options.database.connection.prepare("SELECT name FROM environment_values WHERE project_id=? ORDER BY name").all(projectId) as Array<{ name: string }>).map((row) => row.name); },
    delete(projectId: string, name: string) { options.database.connection.prepare("DELETE FROM environment_values WHERE project_id=? AND name=?").run(projectId, name); },
  };
  const environment = new EnvironmentVault(environmentStore, { getKey: () => { const value = process.env.AIC_ENV_ENCRYPTION_KEY_BASE64; if (!value) return undefined; try { return Buffer.from(value, "base64"); } catch { return undefined; } } });
  const preview = new PreviewService(new DisabledPreviewExecutionGate(), environment, () => undefined);
  const services: ApiServices = {
    profiles: {
      list: () => options.profiles.list(),
      create: async (request) => options.profiles.create(request),
      remove: async (id) => options.profiles.delete(id),
      status: (id) => options.profiles.status(id),
      loginInstructions: (id) => options.profiles.loginInstructions(id),
    },
    conversations: {
      list: async (query) => ({ items: query.projectId
        ? options.conversations.list(query.projectId, query.limit ?? 100)
        : options.conversations.listAll(query.limit ?? 100) }),
      create: async (request) => options.conversations.create(request.projectId, request.profileId, request.title),
      get: async (id) => options.conversations.get(id),
      listMessages: async (id, query) => ({ items: options.conversations.listMessages(id, query.limit ?? 500) }),
      addMessage: async (id, request) => {
        const conversation = options.conversations.get(id);
        if (!conversation) throw new Error("Conversation was not found.");
        const task = await options.tasks.submit({ projectId: conversation.projectId, conversationId: id, profileId: conversation.profileId, prompt: request.content, mode: "read" });
        const messages = options.conversations.listMessages(id, 2000);
        const message = [...messages].reverse().find((candidate) => candidate.role === "user");
        if (!message) throw new Error("User message was not persisted.");
        return { message, task };
      },
    },
    projects: {
      list: () => options.projects.list(),
      get: async (id) => options.projects.list().find((project) => project.id === id),
      create: (request) => options.projects.create(request),
      archive: async (id) => options.projects.archive(id),
      remove: (id, request) => options.projects.remove(id, request),
      status: (id) => options.projects.status(id),
      diff: async (id, filePath) => ({ items: await options.projects.diff(id, filePath) }),
      log: async (id, query) => ({ items: await options.projects.history(id, query.limit ?? 50) }),
      branches: (id) => options.projects.branches(id),
      git: (id, request) => gitTasks.submit(id, request),
    },
    tasks: {
      submit: (request) => options.tasks.submit(request),
      get: async (id) => options.tasks.get(id),
      list: (query) => options.tasks.list(query),
      cancel: async (id) => await gitTasks.cancel(id) || options.tasks.cancel(id),
      retry: async (id) => {
        const task = await options.tasks.get(id);
        return task?.kind === "git" ? gitTasks.retry(id) : options.tasks.retry(id);
      },
    },
    approvals: options.approvals,
    approvalOperatorForDevice: () => options.operatorId,
    files,
    executionCapabilities: () => ({
      aiEdit: "disabled", commandBroker: "disabled", terminal: "disabled",
      reason: "No OS-enforced per-project sandbox or broker-aware Claude/Codex approval adapter is installed. Remote terminal also requires a supported PTY helper and explicit reauthentication.",
    }),
    providers: {
      status: () => providers.status(),
      listRepositories: (provider, limit) => providers.listRepositories(provider, limit),
      createRepository: (provider, input) => providers.createRepository(provider, input),
      listRequests: (provider, repository) => providers.listRequests(provider, repository),
      getRequest: (provider, repository, requestId) => providers.getRequest(provider, repository, requestId),
      createRequest: (provider, repository, input) => providers.createRequest(provider, repository, input),
      mergeRequest: (provider, repository, requestId, strategy) => providers.mergeRequest(provider, repository, requestId, strategy),
    },
    runtime: {
      snapshot: () => runtime.snapshot(),
      definition: (id) => getRuntimeDefinition(id),
      async setDefinition(projectId, definition) {
        const project = options.projects.list().find((item) => item.id === projectId && !item.archivedAt);
        if (!project) throw new Error("Project was not found or is archived.");
        if (!definition.composeFiles.length || definition.composeFiles.length > 4) throw new Error("Provide between one and four Compose files.");
        const files: string[] = [];
        for (const relative of definition.composeFiles) {
          const absolute = await resolveProjectPath(project.path, relative);
          const info = await lstat(absolute);
          if (!info.isFile() || info.isSymbolicLink() || !/\.(?:ya?ml)$/i.test(absolute)) throw new Error("Compose files must be regular YAML files inside the project.");
          await validateComposeSafety(project.path, absolute);
          files.push(absolute);
        }
        if (definition.service && !/^[A-Za-z0-9_.-]{1,128}$/.test(definition.service)) throw new Error("Compose service name is invalid.");
        if (definition.cpuLimit !== undefined && (!Number.isFinite(definition.cpuLimit) || definition.cpuLimit < 0.1 || definition.cpuLimit > 64)) throw new Error("CPU limit must be between 0.1 and 64 cores.");
        if (definition.memoryLimitBytes !== undefined && (!Number.isSafeInteger(definition.memoryLimitBytes) || definition.memoryLimitBytes < 64 * 1024 * 1024 || definition.memoryLimitBytes > 64 * 1024 ** 3)) throw new Error("Memory limit must be between 64 MiB and 64 GiB.");
        options.database.connection.prepare("INSERT INTO runtime_definitions(project_id,compose_files_json,service,cpu_limit,memory_limit_bytes,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET compose_files_json=excluded.compose_files_json,service=excluded.service,cpu_limit=excluded.cpu_limit,memory_limit_bytes=excluded.memory_limit_bytes,updated_at=excluded.updated_at")
          .run(projectId, JSON.stringify(files), definition.service ?? null, definition.cpuLimit ?? null, definition.memoryLimitBytes ?? null, new Date().toISOString());
      },
      operate: (id, action, tail) => runtime.operate(id, action, tail),
      cleanupCandidates: () => docker.cleanupCandidates(),
      cleanup: (candidates) => runtime.cleanup(candidates),
    },
    preview: { status: (id) => preview.status(id), start: (id) => preview.start(id), stop: (id) => preview.stop(id) },
    environment: {
      names: (id) => environment.names(id).map((name) => ({ name })),
      set: (id, name, value) => environment.set(id, name, value),
      delete: (id, name) => environment.delete(id, name),
    },
  };
  return Object.assign(services, { gitTasks, start: () => gitTasks.start() });
}

async function runGitAction(
  action: GitAction,
  args: GitActionRequest["arguments"],
  git: import("../git/GitAdapter").GitAdapter,
  cwd: string,
  githubExecutable?: string,
  signal?: AbortSignal,
): Promise<void> {
  const text = (key: string): string => {
    const value = args[key];
    if (typeof value !== "string" || !value.trim()) throw new Error(`Git action requires a non-empty ${key}.`);
    return value.trim();
  };
  switch (action) {
    case "commit": await git.stageAll(); await git.commit(text("message")); return;
    case "push": await git.push(); return;
    case "force-push": await git.forcePushWithLease(); return;
    case "branch": await git.createBranch(text("name")); return;
    case "branch-delete": await git.deleteBranch(text("name")); return;
    case "switch": await git.checkout(text("name")); return;
    case "merge": await git.mergeBranch(text("name")); return;
    case "rebase": await git.rebase(text("onto")); return;
    case "discard": await git.restoreFromHead([text("path")]); return;
    case "pr": {
      if (!githubExecutable) throw new Error("GitHub CLI was not found; pull request creation is unavailable.");
      const branch = (await git.currentBranch()).trim();
      await new GithubCommandRunner().run(githubExecutable, cwd, [
        "pr", "create", "--title", text("title"), "--body", text("body"), "--head", branch,
        ...(typeof args.base === "string" && args.base ? ["--base", args.base] : []),
      ], signal);
      return;
    }
    case "sync": throw new Error("Git sync action is not enabled by the local service adapter yet.");
  }
}

function taskDto(row: TaskRow): TaskDto {
  return {
    id: row.id, kind: row.kind, ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.conversation_id ? { conversationId: row.conversation_id } : {}), status: row.status,
    ...(row.error ? { error: redactSecrets(row.error) } : {}), createdAt: row.created_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}), ...(row.ended_at ? { endedAt: row.ended_at } : {}),
  };
}
