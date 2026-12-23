import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../../approval/ApprovalBroker";
import { Database } from "../../store/Database";
import { EventBus } from "../../events/EventBus";
import type { ITelegramClient, ITelegramSecurity } from "../interfaces";
import { TelegramApprovalProvider } from "../TelegramApprovalProvider";
import type { OutgoingMessage, TelegramCallbackQuery } from "../types";

describe("TelegramApprovalProvider with persistent ApprovalBroker", () => {
  let directory: string;
  let database: Database;
  let broker: ApprovalBroker;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aic-telegram-broker-"));
    database = new Database(path.join(directory, "broker.sqlite"));
    database.connection.prepare("INSERT INTO projects(id, name, path, default_branch) VALUES ('project-a','Project A','C:/project-a','main')").run();
    broker = new ApprovalBroker(database, new EventBus(database), { authorizedOperatorId: "7", ttlMs: 60_000 });
  });

  afterEach(async () => {
    broker.shutdown();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("delivers the exact request and settles only the authorized Telegram operator callback", async () => {
    const messages: OutgoingMessage[] = [];
    const cleared: number[] = [];
    const client = {
      sendMessage: async (message: OutgoingMessage) => { messages.push(message); },
      sendApprovalMessage: async (message: OutgoingMessage) => { messages.push(message); return 55; },
      clearInlineKeyboard: async (_chatId: number, messageId: number) => { cleared.push(messageId); },
      answerCallbackQuery: async () => {},
    } as unknown as ITelegramClient;
    const security = { isAuthorized: (id: number) => id === 7, isAdmin: () => false } as ITelegramSecurity;
    const provider = new TelegramApprovalProvider(client, security, broker);
    const request = provider.requestApproval({
      correlationId: "telegram:42:10", repositoryId: "project-a",
      task: { type: "create-commit", input: { message: "exact title" } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const callbackData = messages[0].inlineKeyboard![0][0].callbackData;
    const approvalId = callbackData.split(":").at(-1)!;
    expect(messages[0].text).toContain("exact title");
    expect(messages[0].text).toContain("project-a");
    const callback: TelegramCallbackQuery = {
      id: "callback-1", data: `approval:approve:${approvalId}`, chatId: 42, userId: 7, messageId: 55,
    };
    await provider.handleCallback(callback);
    await expect(request).resolves.toMatchObject({ approved: true, approvedBy: "7" });
    expect(broker.getApproval(approvalId)?.status).toBe("approved");
    expect(cleared).toContain(55);
    await provider.handleCallback(callback);
    expect(broker.getApproval(approvalId)?.status).toBe("approved");
  });
});
