import { Database } from "../store/Database";
import { redactSecrets, redactValue } from "../security/redact";
import type { EventPayloads, EventType } from "../api/contracts";

export interface PersistedEvent<T extends EventType = EventType> {
  readonly seq: number;
  readonly type: T;
  readonly at: string;
  readonly taskId?: string;
  readonly projectId?: string;
  readonly data: EventPayloads[T];
}

export interface PublishEventOptions {
  taskId?: string;
  projectId?: string;
  at?: Date;
}

export type EventListener = (event: PersistedEvent) => void;

/** Durable ordered event log with replay and best-effort live subscriptions. */
export class EventBus {
  private readonly listeners = new Set<EventListener>();

  constructor(private readonly database: Database, private readonly retentionDays = 30) {
    if (!Number.isFinite(retentionDays) || retentionDays < 1) throw new Error("Event retention must be at least one day.");
  }

  publish<T extends EventType>(type: T, data: EventPayloads[T], options: PublishEventOptions = {}): PersistedEvent<T> {
    const event = this.database.transaction(() => this.appendWithinTransaction(type, data, options));
    this.deliver(event);
    return event;
  }

  /** Persist without notifying listeners; caller must deliver after its outer transaction commits. */
  appendWithinTransaction<T extends EventType>(type: T, data: EventPayloads[T], options: PublishEventOptions = {}): PersistedEvent<T> {
    if (!type.trim()) throw new Error("Event type is required.");
    const safeType = redactSecrets(type);
    const safeTaskId = options.taskId ? redactSecrets(options.taskId) : undefined;
    const safeProjectId = options.projectId ? redactSecrets(options.projectId) : undefined;
    const at = (options.at ?? new Date()).toISOString();
    const safeData = redactValue(data);
    const result = this.database.connection.prepare(
      "INSERT INTO events(task_id, project_id, type, data, at) VALUES (?, ?, ?, ?, ?)",
    ).run(safeTaskId ?? null, safeProjectId ?? null, safeType, JSON.stringify(safeData), at);
    return {
      seq: Number(result.lastInsertRowid), type: safeType as T, at,
      ...(safeTaskId ? { taskId: safeTaskId } : {}),
      ...(safeProjectId ? { projectId: safeProjectId } : {}),
      data: safeData as EventPayloads[T],
    };
  }

  deliver(event: PersistedEvent): void {
    const safeEvent = redactValue(event) as PersistedEvent;
    for (const listener of this.listeners) {
      try {
        listener(safeEvent);
      } catch (error) {
        console.error(`event-bus: listener failed: ${redactSecrets(error)}`);
      }
    }
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  replay(afterSeq = 0, limit = 1000): PersistedEvent[] {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new Error("afterSeq must be a non-negative safe integer.");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) throw new Error("Event replay limit must be between 1 and 5000.");
    const rows = this.database.connection.prepare(
      "SELECT seq, task_id, project_id, type, data, at FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?",
    ).all(afterSeq, limit) as Array<{ seq: number; task_id: string | null; project_id: string | null; type: string; data: string; at: string }>;
    return rows.map((row) => ({
      seq: Number(row.seq), type: row.type as EventType, at: row.at,
      ...(row.task_id ? { taskId: row.task_id } : {}),
      ...(row.project_id ? { projectId: row.project_id } : {}),
      data: redactValue(JSON.parse(row.data)) as EventPayloads[EventType],
    }));
  }

  prune(now = new Date()): number {
    const cutoff = new Date(now.getTime() - this.retentionDays * 86_400_000).toISOString();
    return this.database.transaction(() => Number(this.database.connection.prepare("DELETE FROM events WHERE at < ?").run(cutoff).changes));
  }
}
