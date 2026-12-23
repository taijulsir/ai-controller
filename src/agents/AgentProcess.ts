import { spawn } from "node:child_process";
import { buildChildEnvironment } from "../process/childEnv";
import { killProcessTree } from "../process/killTree";
import { redactSecrets } from "../security/redact";
import type { AgentEvent, AgentRunRequest } from "./types";

export type CliProvider = "claude" | "codex";
export type CliEventParser = (record: Record<string, unknown>) => AgentEvent[];

/** Shared bounded streaming process lifecycle for the two official CLI runners. */
export async function* runCliStream(
  provider: CliProvider,
  command: string,
  args: readonly string[],
  request: AgentRunRequest,
  parser: CliEventParser,
  timeoutMs = 10 * 60_000,
): AsyncGenerator<AgentEvent> {
  if (request.mode !== "read") throw new Error("Agent write mode is disabled until the approved command broker and OS isolation are available.");
  if (request.signal.aborted) throw new Error("Agent task cancelled.");
  const child = spawn(command, [...args], {
    cwd: request.cwd,
    env: buildChildEnvironment(request.env),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  const stderr: string[] = [];
  let stderrLength = 0;
  let stdoutLength = 0;
  let timedOut = false;
  let spawnError: Error | undefined;
  let closed = false;
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("close", (code, signal) => { closed = true; resolve({ code, signal }); });
  });
  child.once("error", (error) => { spawnError = error; });
  child.stdin.once("error", (error) => { spawnError = error; });
  child.stderr.on("data", (chunk: Buffer) => {
    stderrLength += chunk.length;
    if (stderrLength <= 64 * 1024) stderr.push(redactSecrets(chunk.toString("utf8")));
    else killProcessTree(child);
  });
  const timeout = setTimeout(() => { timedOut = true; killProcessTree(child); }, timeoutMs);
  const onAbort = () => killProcessTree(child);
  request.signal.addEventListener("abort", onAbort, { once: true });
  child.stdin.end(request.prompt);
  let pending = "";
  try {
    for await (const chunk of child.stdout) {
      stdoutLength += chunk.length;
      if (stdoutLength > 8 * 1024 * 1024) {
        killProcessTree(child);
        throw new Error("Agent CLI output exceeded the 8 MiB limit.");
      }
      pending += chunk.toString("utf8");
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let record: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
          record = parsed as Record<string, unknown>;
        } catch {
          // CLI JSONL can include progress text in some releases; never surface
          // an unstructured line which could include credentials or paths.
          continue;
        }
        for (const event of parser(record)) yield redactAgentEvent(event);
      }
    }
    if (pending.trim()) {
      try {
        const parsed: unknown = JSON.parse(pending.trim());
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const event of parser(parsed as Record<string, unknown>)) yield redactAgentEvent(event);
        }
      } catch { /* Ignore an incomplete final JSONL record. */ }
    }
    const result = await exit;
    if (request.signal.aborted) throw new Error("Agent task cancelled.");
    if (timedOut) throw new Error(`Agent CLI timed out after ${timeoutMs}ms.`);
    if (spawnError) throw new Error(redactSecrets(spawnError.message));
    if (result.code !== 0) {
      const detail = redactSecrets(stderr.join("").trim());
      throw new Error(detail || `${provider} CLI exited with code ${String(result.code)}.`);
    }
    yield { type: "done" };
  } finally {
    clearTimeout(timeout);
    request.signal.removeEventListener("abort", onAbort);
    if (!closed) killProcessTree(child);
  }
}

function redactAgentEvent(event: AgentEvent): AgentEvent {
  switch (event.type) {
    case "text": return { ...event, text: redactSecrets(event.text) };
    case "tool": return { ...event, name: redactSecrets(event.name), summary: redactSecrets(event.summary) };
    case "error": return { ...event, message: redactSecrets(event.message) };
    default: return event;
  }
}
