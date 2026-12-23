import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Database } from "../../store/Database";
import { EventBus } from "../EventBus";

describe("EventBus", () => {
  let directory: string;
  let filePath: string;
  let database: Database;
  let bus: EventBus;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-events-test-"));
    filePath = path.join(directory, "events.sqlite");
    database = new Database(filePath);
    bus = new EventBus(database, 30);
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("persists increasing sequence numbers and replays in order across restart", () => {
    const delivered: number[] = [];
    database.connection.prepare("INSERT INTO tasks(id, kind, status, input, created_at) VALUES ('task-1','test','running','{}','now')").run();
    bus.subscribe((event) => delivered.push(event.seq));
    const first = bus.publish("task.status", { task: { id: "task-1", kind: "test", status: "running", createdAt: "now" } });
    const second = bus.publish("agent.text", { text: "ANTHROPIC_API_KEY=never-persist-this" }, { taskId: "task-1" });
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(delivered).toEqual([first.seq, second.seq]);
    expect(JSON.stringify(bus.replay(0))).not.toContain("never-persist-this");
    expect(bus.replay(first.seq).map((event) => event.seq)).toEqual([second.seq]);

    database.close();
    database = new Database(filePath);
    bus = new EventBus(database);
    const third = bus.publish("task.status", { task: { id: "task-1", kind: "test", status: "succeeded", createdAt: "now" } });
    expect(third.seq).toBeGreaterThan(second.seq);
    expect(bus.replay(second.seq).map((event) => event.seq)).toEqual([third.seq]);
  });

  it("prunes old events while retaining recent events and monotonic ids", () => {
    const oldAt = new Date("2020-01-01T00:00:00.000Z");
    const recentAt = new Date("2026-12-23T00:00:00.000Z");
    const sample = { sampledAt: "now", cpuPercent: 1, memoryPercent: 2, diskPercent: 3 };
    const old = bus.publish("resource.sample", { ...sample, sampledAt: oldAt.toISOString() }, { at: oldAt });
    const recent = bus.publish("resource.sample", { ...sample, sampledAt: recentAt.toISOString() }, { at: recentAt });
    expect(bus.prune(new Date("2026-12-23T00:00:00.000Z"))).toBe(1);
    const next = bus.publish("resource.sample", sample);
    expect(bus.replay(0).map((event) => event.type)).toEqual(["resource.sample", "resource.sample"]);
    expect(next.seq).toBeGreaterThan(recent.seq);
    expect(old.seq).toBeLessThan(recent.seq);
  });
});
