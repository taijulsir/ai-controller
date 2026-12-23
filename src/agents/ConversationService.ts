import { randomUUID } from "node:crypto";
import { Database } from "../store/Database";
import { redactSecrets } from "../security/redact";
import type { ConversationDto, MessageDto } from "../api/contracts";

interface ConversationRow { id: string; project_id: string; profile_id: string; title: string; created_at: string }
interface MessageRow { id: string; conversation_id: string; role: "user" | "assistant" | "system"; content: string; created_at: string }

/** Durable conversation metadata and redacted message history. */
export class ConversationService {
  constructor(private readonly database: Database) {}

  create(projectId: string, profileId: string, title?: string): ConversationDto {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const safeTitle = redactSecrets(title?.trim() || "New conversation").slice(0, 160);
    this.database.transaction(() => this.database.connection.prepare(
      "INSERT INTO conversations(id, project_id, profile_id, title, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(id, projectId, profileId, safeTitle, createdAt));
    return { id, projectId, profileId, title: safeTitle, createdAt };
  }

  get(conversationId: string): ConversationDto | undefined {
    const row = this.database.connection.prepare("SELECT * FROM conversations WHERE id = ?").get(conversationId) as ConversationRow | undefined;
    return row ? toConversation(row) : undefined;
  }

  list(projectId: string, limit = 100): ConversationDto[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("Conversation list limit must be between 1 and 500.");
    const rows = this.database.connection.prepare(
      "SELECT * FROM conversations WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    ).all(projectId, limit) as unknown as ConversationRow[];
    return rows.map(toConversation);
  }

  listAll(limit = 100): ConversationDto[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("Conversation list limit must be between 1 and 500.");
    const rows = this.database.connection.prepare(
      "SELECT * FROM conversations ORDER BY created_at DESC, id DESC LIMIT ?",
    ).all(limit) as unknown as ConversationRow[];
    return rows.map(toConversation);
  }

  addMessage(conversationId: string, role: MessageDto["role"], content: string): MessageDto {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const safeContent = redactSecrets(content);
    this.database.transaction(() => this.database.connection.prepare(
      "INSERT INTO messages(id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(id, conversationId, role, safeContent, createdAt));
    return { id, conversationId, role, content: safeContent, createdAt };
  }

  listMessages(conversationId: string, limit = 500): MessageDto[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw new Error("Message list limit must be between 1 and 2000.");
    const rows = this.database.connection.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, id LIMIT ?",
    ).all(conversationId, limit) as unknown as MessageRow[];
    return rows.map((row) => ({ id: row.id, conversationId: row.conversation_id, role: row.role, content: redactSecrets(row.content), createdAt: row.created_at }));
  }
}

function toConversation(row: ConversationRow): ConversationDto {
  return { id: row.id, projectId: row.project_id, profileId: row.profile_id, title: redactSecrets(row.title), createdAt: row.created_at };
}
