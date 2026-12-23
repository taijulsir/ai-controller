import { describe, expect, it } from "vitest";
import { runCliStream } from "../AgentProcess";
import { parseClaudeRecord } from "../ClaudeRunner";
import type { AgentRunRequest } from "../types";

const request = (mode: "read" | "edit" = "read"): AgentRunRequest => ({
  prompt: "minimal fixture prompt",
  cwd: process.cwd(),
  env: { CLAUDE_CONFIG_DIR: process.cwd() },
  mode,
  signal: new AbortController().signal,
});

describe("Agent CLI process boundary", () => {
  it("writes the prompt to stdin, closes it, parses JSONL and emits done", async () => {
    const script = "let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>process.stdout.write(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:s}}})+'\\n'))";
    const events = [];
    for await (const event of runCliStream("claude", process.execPath, ["-e", script], request(), parseClaudeRecord, 3000)) events.push(event);
    expect(events).toEqual([{ type: "text", text: "minimal fixture prompt" }, { type: "done" }]);
  });

  it("fails closed before process start when edit mode is requested", async () => {
    const iterator = runCliStream("claude", process.execPath, ["-e", "process.exit(0)"], request("edit"), parseClaudeRecord, 3000);
    await expect(iterator.next()).rejects.toThrow(/write mode is disabled/);
  });
});
