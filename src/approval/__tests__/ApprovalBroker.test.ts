import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../ApprovalBroker";
import { Database } from "../../store/Database";
import { EventBus } from "../../events/EventBus";

describe("ApprovalBroker", () => {
  let directory: string;
  let filePath: string;
  let database: Database;
  let events: EventBus;
  let broker: ApprovalBroker;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-approval-test-"));
    filePath = path.join(directory, "approval.sqlite");
    database = new Database(filePath);
    database.connection.prepare("INSERT INTO projects(id, name, path, default_branch) VALUES ('project-a','A','C:/a','main'), ('project-b','B','C:/b','main'), ('project-r','R','C:/r','main'), ('repo','Repo','C:/repo','main')").run();
    events = new EventBus(database);
    broker = new ApprovalBroker(database, events, { authorizedOperatorId: "operator-1", ttlMs: 60_000 });
  });

  afterEach(async () => {
    broker.shutdown();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("stores independent exact requests and accepts only the first valid atomic decision", async () => {
    const firstWait = broker.requestApproval({
      correlationId: "telegram:42:10", repositoryId: "project-a",
      task: { type: "create-commit", input: { message: "first" } },
    });
    const secondWait = broker.requestApproval({
      correlationId: "telegram:42:11", repositoryId: "project-b",
      task: { type: "create-commit", input: { message: "second" } },
    });
    const [first, second] = broker.listPending();
    expect(first.id).not.toBe(second.id);
    expect(first.action).toBe("create-commit");
    expect(first.arguments).toEqual({ input: { message: "first" } });
    expect(first.projectId).toBe("project-a");
    expect(first.authorizedOperatorId).toBe("operator-1");

    await expect(broker.decide({ approvalId: first.id, operatorId: "other", bindingHash: first.bindingHash, approved: true }))
      .resolves.toMatchObject({ accepted: false, reason: "unauthorized" });
    await expect(broker.decide({ approvalId: first.id, operatorId: "operator-1", bindingHash: "wrong", approved: true }))
      .resolves.toMatchObject({ accepted: false, reason: "binding-mismatch" });

    const decisions = await Promise.all([
      broker.decide({ approvalId: first.id, operatorId: "operator-1", bindingHash: first.bindingHash, approved: true }),
      broker.decide({ approvalId: first.id, operatorId: "operator-1", bindingHash: first.bindingHash, approved: false }),
    ]);
    expect(decisions.filter((item) => item.accepted)).toHaveLength(1);
    expect(decisions.filter((item) => !item.accepted)).toHaveLength(1);
    expect(await firstWait).toMatchObject({ approved: true, approvedBy: "operator-1" });

    const secondRecord = broker.getApproval(second.id)!;
    const secondDecision = await broker.decide({ approvalId: second.id, operatorId: "operator-1", bindingHash: secondRecord.bindingHash, approved: false });
    expect(secondDecision).toMatchObject({ accepted: true, decision: { approved: false } });
    await expect(secondWait).resolves.toMatchObject({ approved: false });
    await expect(broker.decide({ approvalId: first.id, operatorId: "operator-1", bindingHash: first.bindingHash, approved: true }))
      .resolves.toMatchObject({ accepted: false, reason: "already-settled" });
  });

  it("expires approvals and refuses a replay after expiry", async () => {
    let current = new Date("2026-12-23T00:00:00.000Z");
    broker.shutdown();
    broker = new ApprovalBroker(database, events, { authorizedOperatorId: "operator-1", ttlMs: 100, now: () => current });
    const waiting = broker.requestGateApproval({ correlationId: "gate-1", summary: "rebase", detail: "project-a: main -> feature", projectId: "project-a" });
    const approval = broker.listPending()[0];
    current = new Date(current.getTime() + 101);
    expect(broker.listPending()).toHaveLength(0);
    await expect(waiting).resolves.toBe(false);
    await expect(broker.decide({ approvalId: approval.id, operatorId: "operator-1", bindingHash: approval.bindingHash, approved: true }))
      .resolves.toMatchObject({ accepted: false, reason: "expired" });
  });

  it("expires unresolved rows during restart recovery and persists request/resolution events", async () => {
    const waiting = broker.requestApproval({
      correlationId: "telegram:42:99", repositoryId: "project-r",
      task: { type: "push-changes" },
    });
    const approval = broker.listPending()[0];
    broker.shutdown();
    await expect(waiting).resolves.toMatchObject({ approved: false });
    database.close();

    database = new Database(filePath);
    events = new EventBus(database);
    broker = new ApprovalBroker(database, events, { authorizedOperatorId: "operator-1" });
    expect(broker.getApproval(approval.id)?.status).toBe("expired");
    expect(events.replay().filter((event) => JSON.stringify(event.data).includes(approval.id)).map((event) => event.type))
      .toEqual(["approval.requested", "approval.resolved"]);
  });

  it("redacts secrets before persistence and channel delivery", async () => {
    let delivered = "";
    broker.onRequested((approval) => { delivered = JSON.stringify(approval); });
    const waiting = broker.requestApproval({
      correlationId: "telegram:42:ANTHROPIC_API_KEY=hidden-value", repositoryId: "repo",
      task: { type: "create-commit", input: { message: "ANTHROPIC_API_KEY=hidden-value" } },
    });
    const approval = broker.listPending()[0];
    const databaseDump = JSON.stringify(database.connection.prepare("SELECT * FROM approvals").all());
    expect(delivered).not.toContain("hidden-value");
    expect(databaseDump).not.toContain("hidden-value");
    expect(databaseDump).not.toContain("ANTHROPIC_API_KEY=hidden-value");
    await broker.decide({ approvalId: approval.id, operatorId: "operator-1", bindingHash: approval.bindingHash, approved: false });
    await expect(waiting).resolves.toMatchObject({ approved: false });
  });
});
