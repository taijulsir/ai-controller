import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { EventBus, type PersistedEvent } from "../events/EventBus";
import { Database } from "../store/Database";
import type { IApprovalCanceller, IApprovalGateDelivery, IApprovalPendingReader, IApprovalProvider } from "./interfaces";
import type { ApprovalDecision, ApprovalGateRequest, ApprovalRequest } from "./types";
import { redactSecrets, redactValue } from "../security/redact";

export type BrokerApprovalStatus = "pending" | "approved" | "denied" | "expired" | "cancelled";

export interface BrokerApproval {
  readonly id: string;
  readonly correlationId: string;
  readonly action: string;
  readonly arguments: unknown;
  readonly bindingHash: string;
  readonly projectId?: string;
  readonly authorizedOperatorId: string;
  readonly status: BrokerApprovalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly decidedAt?: string;
  readonly decidedBy?: string;
  readonly reason?: string;
}

export interface ApprovalBrokerOptions {
  /** A single configured operator; decisions from any other identity fail closed. */
  authorizedOperatorId: string;
  ttlMs?: number;
  now?: () => Date;
}

export interface ApprovalSettlementRequest {
  approvalId: string;
  operatorId: string;
  bindingHash: string;
  approved: boolean;
  reason?: string;
}

export type ApprovalSettlement =
  | { accepted: true; approval: BrokerApproval; decision: ApprovalDecision }
  | { accepted: false; reason: "not-found" | "unauthorized" | "binding-mismatch" | "already-settled" | "expired" };

export type ApprovalRequestedListener = (approval: BrokerApproval) => void;
export type ApprovalResolvedListener = (approval: BrokerApproval) => void;

interface Waiter {
  resolve: (decision: ApprovalDecision) => void;
  timer: NodeJS.Timeout;
}

type ApprovalRow = {
  id: string;
  correlation_id: string;
  action: string;
  arguments_json: string;
  binding_hash: string;
  project_id: string | null;
  authorized_operator_id: string;
  status: BrokerApprovalStatus;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
  decided_by: string | null;
  reason: string | null;
};

const DEFAULT_TTL_MS = 15 * 60_000;
const MAX_TIMER_MS = 2_147_000_000;

/** Durable transport-neutral approval service. Channels subscribe and settle by id + operator + binding hash. */
export class ApprovalBroker implements IApprovalProvider, IApprovalGateDelivery, IApprovalPendingReader, IApprovalCanceller {
  private readonly waiters = new Map<string, Waiter>();
  private readonly requestedListeners = new Set<ApprovalRequestedListener>();
  private readonly resolvedListeners = new Set<ApprovalResolvedListener>();
  private readonly now: () => Date;
  private readonly bindingKey = randomBytes(32);

  constructor(
    private readonly database: Database,
    private readonly events: EventBus,
    private readonly options: ApprovalBrokerOptions,
  ) {
    if (!options.authorizedOperatorId.trim()) throw new Error("ApprovalBroker requires a configured authorized operator id.");
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TIMER_MS) throw new Error("Approval expiry must be a positive supported timer duration.");
    this.now = options.now ?? (() => new Date());
    this.expireUnresolvedOnStartup();
  }

  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    const task = request.task as unknown as Record<string, unknown>;
    const args = Object.fromEntries(Object.entries(task).filter(([key]) => key !== "type"));
    return this.createApproval(request.correlationId, request.task.type, args, request.repositoryId);
  }

  requestGateApproval(request: ApprovalGateRequest): Promise<boolean> {
    return this.createApproval(request.correlationId, request.summary, { summary: request.summary, detail: request.detail }, request.projectId)
      .then((decision) => decision.approved);
  }

  getApproval(approvalId: string): BrokerApproval | undefined {
    this.expireDue();
    const row = this.database.connection.prepare("SELECT * FROM approvals WHERE id = ?").get(approvalId) as ApprovalRow | undefined;
    return row ? this.toRecord(row) : undefined;
  }

  listPending(limit = 100): BrokerApproval[] {
    this.expireDue();
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("Approval list limit must be between 1 and 1000.");
    const rows = this.database.connection.prepare(
      "SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at ASC, id ASC LIMIT ?",
    ).all(limit) as ApprovalRow[];
    return rows.map((row) => this.toRecord(row));
  }

  onRequested(listener: ApprovalRequestedListener): () => void {
    this.requestedListeners.add(listener);
    return () => this.requestedListeners.delete(listener);
  }

  onResolved(listener: ApprovalResolvedListener): () => void {
    this.resolvedListeners.add(listener);
    return () => this.resolvedListeners.delete(listener);
  }

  async decide(request: ApprovalSettlementRequest): Promise<ApprovalSettlement> {
    this.expireDue();
    const now = this.now();
    let event: PersistedEvent | undefined;
    const result = this.database.transaction((): ApprovalSettlement => {
      const row = this.database.connection.prepare("SELECT * FROM approvals WHERE id = ?").get(request.approvalId) as ApprovalRow | undefined;
      if (!row) return { accepted: false, reason: "not-found" };
      if (row.authorized_operator_id !== request.operatorId) return { accepted: false, reason: "unauthorized" };
      if (row.binding_hash !== request.bindingHash) return { accepted: false, reason: "binding-mismatch" };
      if (row.status !== "pending") return { accepted: false, reason: row.status === "expired" ? "expired" : "already-settled" };
      if (Date.parse(row.expires_at) <= now.getTime()) {
        this.expireRowWithinTransaction(row, now);
        const expired = this.toRecord(this.database.connection.prepare("SELECT * FROM approvals WHERE id = ?").get(row.id) as ApprovalRow);
        event = this.events.appendWithinTransaction("approval.resolved", { approval: expired }, { projectId: row.project_id ?? undefined, at: now });
        return { accepted: false, reason: "expired" };
      }
      const status: BrokerApprovalStatus = request.approved ? "approved" : "denied";
      const reason = request.approved ? null : redactSecrets(request.reason ?? "Rejected by authorized operator.");
      const update = this.database.connection.prepare(`
        UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?, reason = ?
        WHERE id = ? AND status = 'pending' AND expires_at > ? AND authorized_operator_id = ? AND binding_hash = ?
      `).run(status, now.toISOString(), request.operatorId, reason, request.approvalId, now.toISOString(), request.operatorId, request.bindingHash);
      if (Number(update.changes) !== 1) return { accepted: false, reason: "already-settled" };
      const settled = this.database.connection.prepare("SELECT * FROM approvals WHERE id = ?").get(request.approvalId) as ApprovalRow;
      const approval = this.toRecord(settled);
      event = this.events.appendWithinTransaction("approval.resolved", { approval }, { projectId: approval.projectId, at: now });
      return { accepted: true, approval, decision: request.approved
        ? { approved: true, approvedBy: request.operatorId }
        : { approved: false, reason: reason ?? undefined } };
    });
    if (event) this.events.deliver(event);
    if (result.accepted) this.settleWaiter(request.approvalId, result.decision);
    else if (result.reason === "expired") this.settleWaiter(request.approvalId, { approved: false, reason: "Approval request expired." });
    if (event) this.notifyResolved(request.approvalId);
    return result;
  }

  isPending(correlationId: string): boolean {
    this.expireDue();
    return Number((this.database.connection.prepare(
      "SELECT COUNT(*) AS count FROM approvals WHERE correlation_id = ? AND status = 'pending'",
    ).get(redactSecrets(correlationId)) as { count: number }).count) > 0;
  }

  reject(correlationId: string, reason = "Cancelled by operator."): boolean {
    this.expireDue();
    const safeReason = redactSecrets(reason);
    const row = this.database.connection.prepare(
      "SELECT * FROM approvals WHERE correlation_id = ? AND status = 'pending' ORDER BY created_at ASC, id ASC LIMIT 1",
    ).get(redactSecrets(correlationId)) as ApprovalRow | undefined;
    if (!row) return false;
    let event: PersistedEvent | undefined;
    const now = this.now();
    const cancelled = this.database.transaction(() => {
      const update = this.database.connection.prepare(
        "UPDATE approvals SET status = 'cancelled', decided_at = ?, decided_by = 'system:cancel', reason = ? WHERE id = ? AND status = 'pending' AND expires_at > ?",
      ).run(now.toISOString(), safeReason, row.id, now.toISOString());
      if (Number(update.changes) !== 1) return false;
      const approval = this.toRecord(this.database.connection.prepare("SELECT * FROM approvals WHERE id = ?").get(row.id) as ApprovalRow);
      event = this.events.appendWithinTransaction("approval.resolved", { approval }, { projectId: row.project_id ?? undefined, at: now });
      return true;
    });
    if (event) this.events.deliver(event);
    if (cancelled) {
      this.settleWaiter(row.id, { approved: false, reason: safeReason });
      this.notifyResolved(row.id);
    }
    return cancelled;
  }

  /** Leave pending rows durable so a newly constructed broker can expire them during process restart recovery. */
  shutdown(): void {
    for (const [id, waiter] of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve({ approved: false, reason: "Approval broker stopped." });
      this.waiters.delete(id);
    }
  }

  private createApproval(correlationId: string, action: string, rawArguments: unknown, projectId?: string): Promise<ApprovalDecision> {
    this.expireDue();
    const id = randomUUID();
    const safeCorrelationId = redactSecrets(correlationId);
    const now = this.now();
    const expiresAt = new Date(now.getTime() + (this.options.ttlMs ?? DEFAULT_TTL_MS));
    const authorizedOperatorId = this.options.authorizedOperatorId;
    const safeAction = redactSecrets(action);
    const safeProjectId = projectId ? redactSecrets(projectId) : undefined;
    const bindingHash = createHmac("sha256", this.bindingKey).update(JSON.stringify({ id, action, arguments: rawArguments, projectId: projectId ?? null, authorizedOperatorId })).digest("hex");
    const safeArguments = redactValue(rawArguments);
    const argsJson = JSON.stringify(safeArguments);
    let event!: PersistedEvent;
    const record = this.database.transaction(() => {
      this.database.connection.prepare(`
        INSERT INTO approvals(id, correlation_id, action, arguments_json, binding_hash, project_id, authorized_operator_id, status, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(id, safeCorrelationId, safeAction, argsJson, bindingHash, safeProjectId ?? null, authorizedOperatorId, now.toISOString(), expiresAt.toISOString());
      const approval: BrokerApproval = {
        id, correlationId: safeCorrelationId, action: safeAction, arguments: safeArguments, bindingHash,
        ...(safeProjectId ? { projectId: safeProjectId } : {}), authorizedOperatorId, status: "pending",
        createdAt: now.toISOString(), expiresAt: expiresAt.toISOString(),
      };
      event = this.events.appendWithinTransaction("approval.requested", { approval }, { projectId: safeProjectId, at: now });
      return approval;
    });

    return new Promise<ApprovalDecision>((resolve) => {
      const timer = setTimeout(() => this.expireApproval(id), this.options.ttlMs ?? DEFAULT_TTL_MS);
      this.waiters.set(id, { resolve, timer });
      this.events.deliver(event);
      for (const listener of this.requestedListeners) {
        try { listener(record); }
        catch (error) { console.error(`approval-broker: request listener failed: ${String(redactValue(error))}`); }
      }
    });
  }

  private expireUnresolvedOnStartup(): void {
    const now = this.now();
    const expired: PersistedEvent[] = [];
    this.database.transaction(() => {
      const pending = this.database.connection.prepare("SELECT * FROM approvals WHERE status = 'pending'").all() as ApprovalRow[];
      for (const row of pending) {
        this.expireRowWithinTransaction(row, now);
        const approval = this.toRecord(this.database.connection.prepare("SELECT * FROM approvals WHERE id = ?").get(row.id) as ApprovalRow);
        expired.push(this.events.appendWithinTransaction("approval.resolved", { approval }, { projectId: row.project_id ?? undefined, at: now }));
      }
    });
    for (const event of expired) this.events.deliver(event);
  }

  private expireDue(): void {
    const now = this.now();
    const expired: Array<{ id: string; event: PersistedEvent }> = [];
    this.database.transaction(() => {
      const rows = this.database.connection.prepare("SELECT * FROM approvals WHERE status = 'pending' AND expires_at <= ?").all(now.toISOString()) as ApprovalRow[];
      for (const row of rows) {
        this.expireRowWithinTransaction(row, now);
        const approval = this.toRecord(this.database.connection.prepare("SELECT * FROM approvals WHERE id = ?").get(row.id) as ApprovalRow);
        expired.push({ id: row.id, event: this.events.appendWithinTransaction("approval.resolved", { approval }, { projectId: row.project_id ?? undefined, at: now }) });
      }
    });
    for (const item of expired) {
      this.events.deliver(item.event);
      this.settleWaiter(item.id, { approved: false, reason: "Approval request expired." });
      this.notifyResolved(item.id);
    }
  }

  private expireApproval(id: string): void {
    const record = this.getApproval(id);
    if (record?.status === "pending") this.expireDue();
  }

  private expireRowWithinTransaction(row: ApprovalRow, now: Date): void {
    this.database.connection.prepare(
      "UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'",
    ).run(now.toISOString(), row.id);
  }

  private settleWaiter(id: string, decision: ApprovalDecision): void {
    const waiter = this.waiters.get(id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.waiters.delete(id);
    waiter.resolve(decision);
  }

  private notifyResolved(id: string): void {
    const approval = this.getApproval(id);
    if (!approval) return;
    for (const listener of this.resolvedListeners) {
      try { listener(approval); }
      catch (error) { console.error(`approval-broker: resolve listener failed: ${String(redactValue(error))}`); }
    }
  }

  private toRecord(row: ApprovalRow): BrokerApproval {
    return {
      id: row.id, correlationId: row.correlation_id, action: row.action,
      arguments: redactValue(JSON.parse(row.arguments_json)), bindingHash: row.binding_hash,
      ...(row.project_id ? { projectId: row.project_id } : {}), authorizedOperatorId: row.authorized_operator_id,
      status: row.status, createdAt: row.created_at, expiresAt: row.expires_at,
      ...(row.decided_at ? { decidedAt: row.decided_at } : {}), ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
      ...(row.reason ? { reason: String(redactValue(row.reason)) } : {}),
    };
  }
}
