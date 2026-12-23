import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Database } from "../../store/Database";
import { ConversationService } from "../ConversationService";
import { ProfileService } from "../ProfileService";

describe("ProfileService and ConversationService", () => {
  let directory: string;
  let database: Database;
  let profiles: ProfileService;
  let conversations: ConversationService;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-agent-profile-"));
    database = new Database(path.join(directory, "controller.sqlite"));
    database.connection.prepare("INSERT INTO projects(id, name, path, default_branch) VALUES ('project-1','Test',?,'main')").run(directory);
    profiles = new ProfileService(database);
    conversations = new ConversationService(database);
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("keeps each provider profile home isolated and exposes only official login commands", () => {
    const claude = profiles.create({ provider: "claude", label: "Claude A" });
    const codex = profiles.create({ provider: "codex", label: "Codex A" });
    expect(profiles.getEnvironment(claude.id).CLAUDE_CONFIG_DIR).toContain(claude.id);
    expect(profiles.getEnvironment(codex.id).CODEX_HOME).toContain(codex.id);
    expect(profiles.getEnvironment(claude.id).CODEX_HOME).toBeUndefined();
    expect(profiles.loginInstructions(claude.id).windows).toContain("claude auth login");
    expect(profiles.loginInstructions(codex.id).unix).toContain("codex login");
  });

  it("persists conversations and redacts message secrets", () => {
    const profile = profiles.create({ provider: "claude", label: "History" });
    const conversation = conversations.create("project-1", profile.id, "Build notes");
    conversations.addMessage(conversation.id, "user", "ANTHROPIC_API_KEY=fixture-secret");
    expect(conversations.get(conversation.id)).toEqual(conversation);
    const message = conversations.listMessages(conversation.id)[0];
    expect(message.content).not.toContain("fixture-secret");
    expect(conversations.list("project-1")).toHaveLength(1);
  });
});
