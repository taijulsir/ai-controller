import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeRecord } from "../ClaudeRunner";
import { buildCodexArgs, createCodexParser, parseCodexRecord } from "../CodexRunner";
import type { AgentEvent } from "../types";

const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name), "utf8").trim().split(/\r?\n/);
const parse = (line: string, parser: (record: Record<string, unknown>) => AgentEvent[]) => parser(JSON.parse(line) as Record<string, unknown>);

describe("CLI JSONL parsers", () => {
  it("extracts Claude session, streamed text and usage events", () => {
    const events = fixture("claude-stream.jsonl").flatMap((line) => parse(line, parseClaudeRecord));
    expect(events.filter((event) => event.type === "session")).toEqual([{ type: "session", sessionId: "fixture-session" }]);
    expect(events.filter((event) => event.type === "text").map((event) => event.type === "text" ? event.text : "").join("")).toContain("AIC_B2_CLAUDE_FIXTURE");
    expect(events.filter((event) => event.type === "usage")).toHaveLength(1);
  });

  it("extracts Codex session, streamed text, tool and usage events", () => {
    const parser = createCodexParser();
    const events = fixture("codex-stream.jsonl").flatMap((line) => parse(line, parser));
    expect(events.filter((event) => event.type === "session")).toEqual([{ type: "session", sessionId: "fixture-thread" }]);
    expect(events.filter((event) => event.type === "text").map((event) => event.type === "text" ? event.text : "").join("")).toContain("AIC_B2_CODEX_FIXTURE");
    expect(events.filter((event) => event.type === "usage")).toHaveLength(1);
    expect(parseCodexRecord({ type: "item.completed", item: { type: "command_execution", command: "git status --short" } })).toEqual([
      { type: "tool", name: "command_execution", summary: "git status --short" },
    ]);
  });

  it("still parses a one-record Codex fixture through the stateless helper", () => {
    expect(parseCodexRecord({ type: "item.completed", item: { type: "agent_message", text: "hello" } })).toEqual([{ type: "text", text: "hello" }]);
  });

  it("resumes with accepted Codex flags and preserves the session's initial read-only sandbox", () => {
    expect(buildCodexArgs({ sessionId: "fixture-thread", resume: true })).toEqual(["exec", "resume", "fixture-thread", "--json", "-"]);
    expect(buildCodexArgs({ sessionId: "fixture-thread", resume: false })).toEqual(["exec", "--json", "-s", "read-only", "-"]);
  });
});
