/** Stable provider-neutral types shared by agent runners and orchestration. */

export type AgentEvent =
  | { readonly type: "session"; readonly sessionId: string }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool"; readonly name: string; readonly summary: string }
  | { readonly type: "usage"; readonly inputTokens?: number; readonly outputTokens?: number }
  | { readonly type: "done" }
  | { readonly type: "error"; readonly message: string };

export interface AgentRunRequest {
  readonly prompt: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly sessionId?: string;
  readonly resume?: boolean;
  readonly mode: "read" | "edit";
  readonly signal: AbortSignal;
}

export interface AgentRunner {
  readonly provider: "claude" | "codex";
  run(request: AgentRunRequest): AsyncIterable<AgentEvent>;
}
