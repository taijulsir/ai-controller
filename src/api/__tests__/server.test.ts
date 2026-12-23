import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../../approval/ApprovalBroker";
import { Database } from "../../store/Database";
import { EventBus } from "../../events/EventBus";
import type { ResourceSampler } from "../../resources/ResourceMonitor";
import { createApiServer } from "../server";
import type { ApiServices } from "../services";

describe("B4 local API", () => {
  let directory: string;
  let database: Database;
  let events: EventBus;
  let broker: ApprovalBroker;
  let server: Awaited<ReturnType<typeof createApiServer>>;
  let services: ApiServices;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-api-test-"));
    database = new Database(path.join(directory, "api.sqlite"));
    events = new EventBus(database);
    broker = new ApprovalBroker(database, events, { authorizedOperatorId: "owner-1", ttlMs: 60_000 });
    services = fakeServices(broker);
    const sampler: ResourceSampler = { sample: async () => ({ sampledAt: new Date().toISOString(), cpuPercent: 1, memoryPercent: 20, diskPercent: 30 }) };
    server = await createApiServer({ database, events, services, pairingCode: "12345678", resourceSampler: sampler, resourcePath: directory, replayLimit: 1, onPairingCode: () => {} });
  });

  afterEach(async () => {
    broker.shutdown();
    await server.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("requires auth, pairs once, stores only a token hash, and revokes access", async () => {
    expect((await server.app.inject({ method: "GET", url: "/v1/profiles" })).statusCode).toBe(401);
    expect((await server.app.inject({ method: "POST", url: "/v1/pair", payload: { code: "00000000", name: "phone" } })).statusCode).toBe(401);
    const paired = await server.app.inject({ method: "POST", url: "/v1/pair", payload: { code: "12345678", name: "phone" } });
    expect(paired.statusCode).toBe(201);
    const { deviceId, token } = paired.json<{ deviceId: string; token: string }>();
    const stored = JSON.stringify(database.connection.prepare("SELECT token_hash FROM devices").all());
    expect(stored).not.toContain(token);
    expect((await server.app.inject({ method: "GET", url: "/v1/profiles", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    expect((await server.app.inject({ method: "DELETE", url: `/v1/devices/${deviceId}`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(204);
    expect((await server.app.inject({ method: "GET", url: "/v1/profiles", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
  });

  it("refuses a non-loopback bind address", async () => {
    await expect(createApiServer({ database, events, services, host: "0.0.0.0", onPairingCode: () => {} })).rejects.toThrow(/loopback/);
  });

  it("exposes authenticated B7 file and capability routes and B8/B9 runtime state", async () => {
    const paired = await server.app.inject({ method: "POST", url: "/v1/pair", payload: { code: "12345678", name: "phone" } });
    const { token } = paired.json<{ token: string }>();
    const headers = { authorization: `Bearer ${token}` };
    expect((await server.app.inject({ method: "GET", url: "/v1/execution-capabilities", headers })).json()).toMatchObject({ aiEdit: "disabled", commandBroker: "disabled", terminal: "disabled" });
    expect((await server.app.inject({ method: "GET", url: "/v1/runtime", headers })).json()).toMatchObject({ health: { available: false }, containers: [] });
    expect((await server.app.inject({ method: "GET", url: "/v1/projects/p1/files", headers })).json()).toMatchObject({ projectId: "p1", entries: [] });
    expect((await server.app.inject({ method: "GET", url: "/v1/projects/p1/file?path=hello.ts", headers })).json()).toMatchObject({ path: "hello.ts", content: "" });
    expect((await server.app.inject({ method: "GET", url: "/v1/providers/status", headers })).statusCode).toBe(200);
    expect((await server.app.inject({ method: "GET", url: "/v1/projects/p1/preview", headers })).json()).toMatchObject({ status: "unavailable" });
  });

  it("authenticates a WebSocket with its first message, replays events, and closes it on revocation", async () => {
    const paired = await server.app.inject({ method: "POST", url: "/v1/pair", payload: { code: "12345678", name: "phone" } });
    const { deviceId, token } = paired.json<{ deviceId: string; token: string }>();
    const old = events.publish("agent.text", { text: "before connect" });
    const second = events.publish("agent.text", { text: "second replay" });
    const socket = await server.app.injectWS("/v1/ws");
    const replayMessages = new Promise<Array<Record<string, unknown>>>((resolve) => {
      const received: Array<Record<string, unknown>> = [];
      const listener = (data: { toString(): string }) => {
        received.push(JSON.parse(data.toString()) as Record<string, unknown>);
        if (received.length === 2) { socket.off("message", listener); resolve(received); }
      };
      socket.on("message", listener);
    });
    socket.send(JSON.stringify({ type: "auth", token, since: old.seq - 1 }));
    const replayed = await replayMessages;
    expect(replayed[0]).toMatchObject({ seq: old.seq, type: "agent.text" });
    expect(replayed[1]).toMatchObject({ seq: second.seq, data: { text: "second replay" } });

    const liveMessage = new Promise<string>((resolve) => socket.once("message", (data) => resolve(data.toString())));
    const live = events.publish("agent.text", { text: "live" });
    expect(JSON.parse(await liveMessage)).toMatchObject({ seq: live.seq, data: { text: "live" } });
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));
    await server.app.inject({ method: "DELETE", url: `/v1/devices/${deviceId}`, headers: { authorization: `Bearer ${token}` } });
    expect(await closed).toBe(4001);
  });

  it("settles an approval only for a mapped operator and emits the redacted durable event", async () => {
    const paired = await server.app.inject({ method: "POST", url: "/v1/pair", payload: { code: "12345678", name: "phone" } });
    const { token } = paired.json<{ token: string }>();
    const waiting = broker.requestGateApproval({ correlationId: "api-test", summary: "push", detail: "main -> origin/main" });
    const approval = broker.listPending()[0];
    const denied = await server.app.inject({ method: "POST", url: `/v1/approvals/${approval.id}`, headers: { authorization: `Bearer ${token}` }, payload: { decision: "approve", bindingHash: "0".repeat(64) } });
    expect(denied.statusCode).toBe(409);
    const accepted = await server.app.inject({ method: "POST", url: `/v1/approvals/${approval.id}`, headers: { authorization: `Bearer ${token}` }, payload: { decision: "approve", bindingHash: approval.bindingHash } });
    expect(accepted.statusCode).toBe(200);
    await expect(waiting).resolves.toBe(true);
    expect(events.replay().at(-1)).toMatchObject({ type: "approval.resolved" });
    expect(Number((database.connection.prepare("SELECT COUNT(*) AS count FROM audit WHERE action='approval.approve'").get() as { count: number }).count)).toBe(2);
  });
});

function fakeServices(approvals: ApprovalBroker): ApiServices {
  return {
    profiles: {
      list: () => [], create: async () => { throw new Error("unused"); }, remove: async () => false, status: async () => undefined,
      loginInstructions: () => ({ provider: "claude", windows: "claude auth login", unix: "claude auth login" }),
    },
    conversations: {
      list: async () => ({ items: [] }), create: async () => { throw new Error("unused"); }, get: async () => undefined,
      listMessages: async () => ({ items: [] }), addMessage: async () => { throw new Error("unused"); },
    },
    projects: {
      list: () => [], get: async () => undefined, create: async () => { throw new Error("unused"); }, archive: async () => undefined,
      remove: async () => false, status: async () => { throw new Error("unused"); }, diff: async () => { throw new Error("unused"); },
      log: async () => ({ items: [] }), branches: async () => [], git: async () => { throw new Error("unused"); },
    },
    tasks: {
      submit: async () => ({ taskId: "task" }), get: async () => undefined, list: async () => ({ items: [] }), cancel: async () => false, retry: async () => ({ taskId: "task" }),
    },
    approvals,
    approvalOperatorForDevice: () => "owner-1",
    files: {
      tree: async (projectId, path = "") => ({ projectId, path, entries: [] }),
      read: async (projectId, path) => ({ projectId, path, content: "", size: 0 }),
      write: async (projectId, request) => ({ projectId, path: request.path, content: request.content, size: Buffer.byteLength(request.content) }),
      move: async () => {}, delete: async () => true,
    },
    executionCapabilities: () => ({ aiEdit: "disabled", commandBroker: "disabled", terminal: "disabled", reason: "not available" }),
    providers: {
      status: async () => [], listRepositories: async () => [], createRepository: async () => { throw new Error("unused"); },
      listRequests: async () => [], getRequest: async () => { throw new Error("unused"); }, createRequest: async () => { throw new Error("unused"); }, mergeRequest: async () => {},
    },
    runtime: {
      snapshot: async () => ({ health: { available: false, reason: "Docker unavailable" }, containers: [], composeProjects: [], usage: [], history: [] }),
      definition: () => undefined, setDefinition: async () => {}, operate: async () => ({ output: "", record: { id: "r1", projectId: "p1", action: "start", status: "denied", at: new Date().toISOString() } }),
      cleanupCandidates: async () => [], cleanup: async () => [],
    },
    preview: { status: async (projectId) => ({ projectId, status: "unavailable", message: "disabled" }), start: async (projectId) => ({ projectId, status: "unavailable", message: "disabled" }), stop: async (projectId) => ({ projectId, status: "stopped", message: "stopped" }) },
    environment: { names: () => [], set: () => {}, delete: () => {} },
  };
}
