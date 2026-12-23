import { randomUUID } from "node:crypto";
import { Database } from "../store/Database";
import { EventBus } from "../events/EventBus";
import { redactSecrets } from "../security/redact";
import type { AgentTaskService, CreateAgentTaskRequest, Page, ProjectLock, TaskDto, TaskStatus } from "../api/contracts";
import { ConversationService } from "./ConversationService";
import { ProfileService } from "./ProfileService";
import type { AgentEvent, AgentRunner } from "./types";
import { sharedProjectLock } from "../projects/ProjectLock";

interface TaskRow {
  id: string; kind: string; project_id: string | null; conversation_id: string | null;
  status: TaskStatus; input: string; error: string | null; created_at: string; started_at: string | null; ended_at: string | null;
}
interface StoredTaskInput { profileId: string; prompt: string; mode: "read" | "edit"; conversationId?: string; retryOf?: string }
interface ActiveTask { controller: AbortController }
export interface ProjectLookup { getProject(projectId: string): { id: string; path: string; archivedAt?: string } }

/** Durable AI task queue: two global workers and a shared lock at the project boundary. */
export class TaskQueue implements AgentTaskService {
  private readonly active = new Map<string, ActiveTask>();
  private started = false;
  private scheduling = false;

  constructor(
    private readonly database: Database,
    private readonly events: EventBus,
    private readonly runners: Readonly<Record<"claude" | "codex", AgentRunner>>,
    private readonly profiles: ProfileService,
    private readonly conversations: ConversationService,
    private readonly projectLookup: ProjectLookup,
    private readonly projectLock: ProjectLock = sharedProjectLock,
    private readonly maxActive = 2,
  ) {
    if (!Number.isInteger(maxActive) || maxActive < 1 || maxActive > 2) throw new Error("AI task concurrency is capped at two workers.");
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const rows = this.database.connection.prepare("SELECT * FROM tasks WHERE status = 'running'").all() as unknown as TaskRow[];
    this.database.transaction(() => {
      for (const row of rows) {
        const reason = "Task interrupted because the controller restarted.";
        this.database.connection.prepare("UPDATE tasks SET status = 'interrupted', error = ?, ended_at = ? WHERE id = ? AND status = 'running'")
          .run(reason, new Date().toISOString(), row.id);
      }
    });
    for (const row of rows) this.emitTask(this.requireTask(row.id));
    this.schedule();
  }

  async submit(request: CreateAgentTaskRequest): Promise<{ taskId: string }> {
    return this.enqueue(request, true);
  }

  private async enqueue(request: CreateAgentTaskRequest, appendUser: boolean, retryOf?: string): Promise<{ taskId: string }> {
    if (request.mode !== "read") throw new Error("Agent write mode is disabled until the approved command broker and OS isolation are available.");
    const project = this.projectLookup.getProject(request.projectId);
    if (project.archivedAt) throw new Error("Archived projects cannot accept AI tasks.");
    const profile = this.profiles.get(request.profileId);
    if (!profile) throw new Error("AI profile was not found.");
    let conversationId = request.conversationId;
    if (conversationId) {
      const conversation = this.conversations.get(conversationId);
      if (!conversation || conversation.projectId !== request.projectId || conversation.profileId !== request.profileId) {
        throw new Error("Conversation does not match the requested project and profile.");
      }
    } else {
      conversationId = this.conversations.create(request.projectId, request.profileId).id;
    }
    const prompt = request.prompt.trim();
    if (!prompt || prompt.length > 200_000) throw new Error("Prompt must contain 1 to 200000 characters.");
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const input: StoredTaskInput = { profileId: request.profileId, prompt: redactSecrets(prompt), mode: request.mode, conversationId, ...(retryOf ? { retryOf } : {}) };
    this.database.transaction(() => {
      this.database.connection.prepare(
        "INSERT INTO tasks(id, kind, project_id, conversation_id, status, input, created_at) VALUES (?, 'agent', ?, ?, 'queued', ?, ?)",
      ).run(id, request.projectId, conversationId, JSON.stringify(input), createdAt);
      if (appendUser) this.conversations.addMessage(conversationId!, "user", prompt);
    });
    this.emitTask(this.requireTask(id));
    this.schedule();
    return { taskId: id };
  }

  async get(taskId: string): Promise<TaskDto | undefined> {
    const row = this.database.connection.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow | undefined;
    return row ? toTask(row) : undefined;
  }

  async list(query: { readonly limit?: number; readonly before?: string; readonly projectId?: string } = {}): Promise<Page<TaskDto>> {
    const limit = query.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("Task list limit must be between 1 and 200.");
    const cursor = query.before?.split("|");
    const beforeAt = cursor?.length === 2 ? cursor[0] : "9999-12-31T23:59:59.999Z";
    const beforeId = cursor?.length === 2 ? cursor[1] : "~";
    const rows = this.database.connection.prepare(`
      SELECT * FROM tasks WHERE kind IN ('agent', 'git') AND (created_at < ? OR (created_at = ? AND id < ?)) AND (? IS NULL OR project_id = ?)
      ORDER BY created_at DESC, id DESC LIMIT ?
    `).all(beforeAt, beforeAt, beforeId, query.projectId ?? null, query.projectId ?? null, limit + 1) as unknown as TaskRow[];
    const hasNext = rows.length > limit;
    const items = rows.slice(0, limit).map(toTask);
    return { items, ...(hasNext && items.length ? { nextBefore: `${items.at(-1)!.createdAt}|${items.at(-1)!.id}` } : {}) };
  }

  async cancel(taskId: string): Promise<boolean> {
    const active = this.active.get(taskId);
    if (active) {
      active.controller.abort();
      return true;
    }
    const row = this.database.connection.prepare("SELECT * FROM tasks WHERE id = ? AND status = 'queued'").get(taskId) as TaskRow | undefined;
    if (!row) return false;
    this.database.transaction(() => this.database.connection.prepare(
      "UPDATE tasks SET status = 'cancelled', ended_at = ?, error = ? WHERE id = ? AND status = 'queued'",
    ).run(new Date().toISOString(), "Cancelled before execution.", taskId));
    this.emitTask(this.requireTask(taskId));
    return true;
  }

  async retry(taskId: string): Promise<{ taskId: string }> {
    const row = this.database.connection.prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'agent'").get(taskId) as TaskRow | undefined;
    if (!row || !["failed", "cancelled", "interrupted"].includes(row.status)) throw new Error("Only failed, cancelled, or interrupted tasks can be retried.");
    const input = JSON.parse(row.input) as StoredTaskInput;
    return this.enqueue({
      projectId: row.project_id!, profileId: input.profileId, ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
      prompt: input.prompt, mode: input.mode,
    }, false, taskId);
  }

  private schedule(): void {
    if (!this.started || this.scheduling) return;
    this.scheduling = true;
    queueMicrotask(() => {
      this.scheduling = false;
      while (this.active.size < this.maxActive) {
        const row = this.database.connection.prepare("SELECT * FROM tasks WHERE kind = 'agent' AND status = 'queued' ORDER BY created_at, id LIMIT 1").get() as TaskRow | undefined;
        if (!row) break;
        const controller = new AbortController();
        this.active.set(row.id, { controller });
        void this.execute(row.id, controller).finally(() => {
          this.active.delete(row.id);
          this.schedule();
        });
      }
    });
  }

  private async execute(taskId: string, controller: AbortController): Promise<void> {
    const row = this.requireTask(taskId);
    const input = JSON.parse(row.input) as StoredTaskInput;
    const startedAt = new Date().toISOString();
    this.database.transaction(() => this.database.connection.prepare(
      "UPDATE tasks SET status = 'running', started_at = ?, error = NULL WHERE id = ? AND status = 'queued'",
    ).run(startedAt, taskId));
    this.emitTask(this.requireTask(taskId));
    let release: (() => void) | undefined;
    let output = "";
    let taskError: string | undefined;
    try {
      const project = this.projectLookup.getProject(row.project_id!);
      if (project.archivedAt) throw new Error("Project was archived before this task started.");
      release = await this.projectLock.acquire(row.project_id!, input.mode === "edit" ? "write" : "read", controller.signal);
      if (controller.signal.aborted) throw new Error("Agent task cancelled.");
      const profile = this.profiles.get(input.profileId);
      if (!profile) throw new Error("AI profile was deleted before this task started.");
      const env = this.profiles.getEnvironment(profile.id);
      const conversation = row.conversation_id ? this.conversations.get(row.conversation_id) : undefined;
      let sessionId = conversation ? this.database.connection.prepare("SELECT cli_session_id FROM conversations WHERE id = ?").get(conversation.id) as { cli_session_id: string | null } : undefined;
      const initial = !sessionId?.cli_session_id;
      const requestedSessionId = sessionId?.cli_session_id ?? randomUUID();
      const runner = this.runners[profile.provider];
      for await (const event of runner.run({
        prompt: input.prompt, cwd: project.path, env, sessionId: requestedSessionId, resume: !initial,
        mode: input.mode, signal: controller.signal,
      })) {
        this.publishAgentEvent(taskId, row.project_id!, event);
        if (event.type === "session") {
          if (row.conversation_id) this.database.connection.prepare("UPDATE conversations SET cli_session_id = ? WHERE id = ?").run(event.sessionId, row.conversation_id);
        } else if (event.type === "text") output += event.text;
        else if (event.type === "error") taskError = event.message;
      }
      if (!controller.signal.aborted && !taskError && row.conversation_id && output) this.conversations.addMessage(row.conversation_id, "assistant", output);
    } catch (error) {
      if (!controller.signal.aborted) taskError = error instanceof Error ? redactSecrets(error.message) : "Agent task failed.";
    } finally {
      release?.();
    }
    const status: TaskStatus = controller.signal.aborted ? "cancelled" : taskError ? "failed" : "succeeded";
    const endedAt = new Date().toISOString();
    this.database.transaction(() => this.database.connection.prepare(
      "UPDATE tasks SET status = ?, error = ?, ended_at = ? WHERE id = ?",
    ).run(status, taskError ?? null, endedAt, taskId));
    this.emitTask(this.requireTask(taskId));
  }

  private publishAgentEvent(taskId: string, projectId: string, event: AgentEvent): void {
    if (event.type === "text") this.events.publish("agent.text", { text: event.text }, { taskId, projectId });
    else if (event.type === "tool") this.events.publish("agent.tool", { name: event.name, summary: event.summary }, { taskId, projectId });
    else if (event.type === "usage") this.events.publish("agent.usage", { inputTokens: event.inputTokens, outputTokens: event.outputTokens }, { taskId, projectId });
    else if (event.type === "error") this.events.publish("error", { code: "agent_error", message: event.message }, { taskId, projectId });
  }

  private emitTask(row: TaskRow): void {
    this.events.publish("task.status", { task: toTask(row) }, { taskId: row.id, projectId: row.project_id ?? undefined });
  }

  private requireTask(taskId: string): TaskRow {
    const row = this.database.connection.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow | undefined;
    if (!row) throw new Error("Task was not found.");
    return row;
  }
}

function toTask(row: TaskRow): TaskDto {
  return {
    id: row.id, kind: row.kind, ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.conversation_id ? { conversationId: row.conversation_id } : {}), status: row.status,
    ...(row.error ? { error: redactSecrets(row.error) } : {}), createdAt: row.created_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}), ...(row.ended_at ? { endedAt: row.ended_at } : {}),
  };
}
