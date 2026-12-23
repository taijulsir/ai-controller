import { resolveCli } from "../process/resolveCli";
import { runCliStream, type CliEventParser } from "./AgentProcess";
import type { AgentEvent, AgentRunRequest, AgentRunner } from "./types";

export function createCodexParser(): CliEventParser {
  const streamedItems = new Set<string>();
  return (record) => parseCodexRecord(record, streamedItems);
}

export function buildCodexArgs(request: Pick<AgentRunRequest, "sessionId" | "resume">): string[] {
  // `exec resume --help` does not expose a sandbox override. The session was
  // created on the initial turn with `-s read-only`; resume keeps that saved
  // session policy, so do not pass unsupported or weaker flags here.
  return request.sessionId && request.resume
    ? ["exec", "resume", request.sessionId, "--json", "-"]
    : ["exec", "--json", "-s", "read-only", "-"];
}

export function parseCodexRecord(record: Record<string, unknown>, streamedItems = new Set<string>()): AgentEvent[] {
  const events: AgentEvent[] = [];
  const type = typeof record.type === "string" ? record.type : "";
  if (type === "thread.started" && typeof record.thread_id === "string") {
    events.push({ type: "session", sessionId: record.thread_id });
  }
  if (type === "item.delta") {
    const delta = typeof record.delta === "string" ? record.delta : undefined;
    const itemId = typeof record.item_id === "string" ? record.item_id : undefined;
    if (delta) events.push({ type: "text", text: delta });
    if (itemId) streamedItems.add(itemId);
  }
  if (type === "item.completed" || type === "item.updated") {
    const item = record.item && typeof record.item === "object" ? record.item as Record<string, unknown> : undefined;
    if (item?.type === "agent_message") {
      const text = typeof item.text === "string" ? item.text : typeof item.content === "string" ? item.content : undefined;
      const itemId = typeof item.id === "string" ? item.id : undefined;
      if (text && (!itemId || !streamedItems.has(itemId))) events.push({ type: "text", text });
    } else if (item && typeof item.type === "string" && /command_execution|function_call|mcp_tool_call/.test(item.type)) {
      events.push({ type: "tool", name: item.type, summary: typeof item.command === "string" ? item.command : "Tool activity" });
    }
  }
  if (type === "turn.completed") {
    const usage = record.usage && typeof record.usage === "object" ? record.usage as Record<string, unknown> : undefined;
    if (usage) {
      const inputTokens = typeof usage.input_tokens === "number" ? usage.input_tokens : undefined;
      const outputTokens = typeof usage.output_tokens === "number" ? usage.output_tokens : undefined;
      if (inputTokens !== undefined || outputTokens !== undefined) events.push({ type: "usage", ...(inputTokens !== undefined ? { inputTokens } : {}), ...(outputTokens !== undefined ? { outputTokens } : {}) });
    }
  }
  if (type === "error" || type === "turn.failed") {
    const message = typeof record.message === "string" ? record.message : typeof record.error === "string" ? record.error : "Codex reported an error.";
    events.push({ type: "error", message });
  }
  return events;
}

/** Read-only Codex CLI runner. Workspace writes and shell access remain disabled. */
export class CodexRunner implements AgentRunner {
  readonly provider = "codex" as const;
  constructor(private readonly executable?: string, private readonly timeoutMs = 10 * 60_000) {}

  async *run(request: AgentRunRequest): AsyncGenerator<AgentEvent> {
    if (!request.env.CODEX_HOME) throw new Error("Codex profile environment is required.");
    const cli = await resolveCli("codex", this.executable);
    const args = buildCodexArgs(request);
    yield* runCliStream("codex", cli.command, [...cli.prefixArgs, ...args], request, createCodexParser(), this.timeoutMs);
  }
}
