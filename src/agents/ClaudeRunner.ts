import { resolveCli } from "../process/resolveCli";
import { runCliStream } from "./AgentProcess";
import type { AgentEvent, AgentRunRequest, AgentRunner } from "./types";

interface ClaudeRecord extends Record<string, unknown> {
  type?: string;
  session_id?: string;
  event?: { type?: string; delta?: { type?: string; text?: string } };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  usage?: { input_tokens?: number; output_tokens?: number };
  result?: string;
  is_error?: boolean;
  subtype?: string;
}

export function parseClaudeRecord(record: Record<string, unknown>): AgentEvent[] {
  const value = record as ClaudeRecord;
  const events: AgentEvent[] = [];
  if (value.type === "system" && value.subtype === "init" && typeof value.session_id === "string") {
    events.push({ type: "session", sessionId: value.session_id });
  }
  if (value.type === "stream_event" && value.event?.type === "content_block_delta" && value.event.delta?.type === "text_delta" && typeof value.event.delta.text === "string") {
    events.push({ type: "text", text: value.event.delta.text });
  }
  if (value.type === "result") {
    const usage = value.usage ?? value.message?.usage;
    if (usage && (typeof usage.input_tokens === "number" || typeof usage.output_tokens === "number")) {
      events.push({ type: "usage", ...(typeof usage.input_tokens === "number" ? { inputTokens: usage.input_tokens } : {}), ...(typeof usage.output_tokens === "number" ? { outputTokens: usage.output_tokens } : {}) });
    }
    if (value.is_error) events.push({ type: "error", message: typeof value.result === "string" ? value.result : `Claude reported ${value.subtype ?? "an error"}.` });
  }
  return events;
}

/** Read-only Claude Code CLI runner. No tools, shell, MCP servers, or edit mode are enabled. */
export class ClaudeRunner implements AgentRunner {
  readonly provider = "claude" as const;
  constructor(private readonly executable?: string, private readonly timeoutMs = 10 * 60_000) {}

  async *run(request: AgentRunRequest): AsyncGenerator<AgentEvent> {
    if (!request.env.CLAUDE_CONFIG_DIR) throw new Error("Claude profile environment is required.");
    const cli = await resolveCli("claude", this.executable);
    const args = [
      "--print", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--permission-mode", "plan", "--tools", "", "--disallowedTools", "Bash", "--strict-mcp-config",
      ...(request.sessionId ? [request.resume ? "--resume" : "--session-id", request.sessionId] : []),
    ];
    yield* runCliStream("claude", cli.command, [...cli.prefixArgs, ...args], request, parseClaudeRecord, this.timeoutMs);
  }
}
