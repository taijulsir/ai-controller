import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Database } from "../../store/Database";
import { EventBus } from "../../events/EventBus";
import { ConversationService } from "../ConversationService";
import { ProfileService } from "../ProfileService";
import { TaskQueue } from "../TaskQueue";
import type { AgentRunner } from "../types";

describe("TaskQueue", () => {
  let directory: string;
  let database: Database;
  let profiles: ProfileService;
  let conversations: ConversationService;
  let events: EventBus;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-agent-queue-"));
    database = new Database(path.join(directory, "controller.sqlite"));
    database.connection.prepare("INSERT INTO projects(id, name, path, default_branch) VALUES ('project-1','Test',?,'main')").run(directory);
    profiles = new ProfileService(database);
    conversations = new ConversationService(database);
    events = new EventBus(database);
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("persists tasks, runs at most two, and leaves a third queued until capacity is free", async () => {
    let started = 0;
    let maximum = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const runner: AgentRunner = {
      provider: "claude",
      async *run() {
        started++;
        maximum = Math.max(maximum, started);
        await held;
        started--;
        yield { type: "text", text: "safe response" };
      },
    };
    const profile = profiles.create({ provider: "claude", label: "Disposable" });
    const queue = new TaskQueue(database, events, { claude: runner, codex: { ...runner, provider: "codex" } }, profiles, conversations,
      { getProject: (id) => ({ id, path: directory }) }, { acquire: async () => () => {} });
    await queue.start();
    const tasks = await Promise.all([1, 2, 3].map((n) => queue.submit({ projectId: "project-1", profileId: profile.id, prompt: `Question ${n}`, mode: "read" })));
    await waitFor(() => started === 2);
    expect(maximum).toBe(2);
    expect((await queue.get(tasks[2].taskId))?.status).toBe("queued");
    release();
    await waitFor(async () => (await queue.get(tasks[2].taskId))?.status === "succeeded");
    expect((await queue.list({ projectId: "project-1", limit: 10 })).items).toHaveLength(3);
    expect(events.replay().filter((event) => event.type === "agent.text")).toHaveLength(3);
  });

  it("marks tasks left running at restart as interrupted and does not resume them", async () => {
    const profile = profiles.create({ provider: "codex", label: "Restart test" });
    const conversation = conversations.create("project-1", profile.id);
    database.connection.prepare(
      "INSERT INTO tasks(id, kind, project_id, conversation_id, status, input, created_at, started_at) VALUES ('lost-task','agent','project-1',?,'running','{}','now','now')",
    ).run(conversation.id);
    const neverRun: AgentRunner = { provider: "codex", async *run() { throw new Error("must not resume an unknown in-flight process"); } };
    const queue = new TaskQueue(database, events, { claude: neverRun, codex: neverRun }, profiles, conversations,
      { getProject: (id) => ({ id, path: directory }) }, { acquire: async () => () => {} });
    await queue.start();
    expect((await queue.get("lost-task"))?.status).toBe("interrupted");
    expect(events.replay().filter((event) => event.type === "task.status")).toHaveLength(1);
  });

  it("rejects write mode while command brokering and OS isolation are absent", async () => {
    const profile = profiles.create({ provider: "claude", label: "Read only" });
    const runner: AgentRunner = { provider: "claude", async *run() { yield { type: "done" }; } };
    const queue = new TaskQueue(database, events, { claude: runner, codex: { ...runner, provider: "codex" } }, profiles, conversations,
      { getProject: (id) => ({ id, path: directory }) }, { acquire: async () => () => {} });
    await expect(queue.submit({ projectId: "project-1", profileId: profile.id, prompt: "change a file", mode: "edit" }))
      .rejects.toThrow(/write mode is disabled/);
  });

  it("retries a failed task without duplicating the original user message", async () => {
    let attempts = 0;
    const runner: AgentRunner = {
      provider: "claude",
      async *run() {
        attempts++;
        if (attempts === 1) throw new Error("fixture failure");
        yield { type: "text", text: "retry succeeded" };
      },
    };
    const profile = profiles.create({ provider: "claude", label: "Retry" });
    const queue = new TaskQueue(database, events, { claude: runner, codex: { ...runner, provider: "codex" } }, profiles, conversations,
      { getProject: (id) => ({ id, path: directory }) }, { acquire: async () => () => {} });
    await queue.start();
    const first = await queue.submit({ projectId: "project-1", profileId: profile.id, prompt: "try once", mode: "read" });
    await waitFor(async () => (await queue.get(first.taskId))?.status === "failed");
    const retry = await queue.retry(first.taskId);
    await waitFor(async () => (await queue.get(retry.taskId))?.status === "succeeded");
    const task = database.connection.prepare("SELECT input FROM tasks WHERE id = ?").get(retry.taskId) as { input: string };
    expect(JSON.parse(task.input).retryOf).toBe(first.taskId);
    const messages = conversations.listMessages((await queue.get(first.taskId))!.conversationId!);
    expect(messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(messages.filter((message) => message.role === "assistant")).toHaveLength(1);
  });
});

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let index = 0; index < 100; index++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Condition did not become true before test timeout.");
}
