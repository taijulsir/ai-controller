import { describe, expect, it } from "vitest";
import { TelegramApprovalProvider } from "../TelegramApprovalProvider";
import type { ITelegramClient, ITelegramSecurity } from "../interfaces";
import type { OutgoingMessage, TelegramCallbackQuery } from "../types";

describe("TelegramApprovalProvider", () => {
  it("uses distinct one-use approval ids bound to the requesting chat", async () => {
    const sent: OutgoingMessage[] = [];
    const client = {
      sendMessage: async (message: OutgoingMessage) => { sent.push(message); },
      sendApprovalMessage: async (message: OutgoingMessage) => { sent.push(message); return sent.length; },
      clearInlineKeyboard: async () => {},
      answerCallbackQuery: async () => {},
    } as unknown as ITelegramClient;
    const security = { isAuthorized: (id: number) => id === 7, isAdmin: () => false } as ITelegramSecurity;
    const provider = new TelegramApprovalProvider(client, security);
    const task = (message: string) => provider.requestApproval({
      correlationId: "telegram:42:1", repositoryId: "project-a",
      task: { type: "create-commit", input: { message } },
    });
    const first = task("first");
    const second = task("second");
    await Promise.resolve();
    const firstId = sent[0].inlineKeyboard![0][0].callbackData.split(":").at(-1)!;
    const secondId = sent[1].inlineKeyboard![0][0].callbackData.split(":").at(-1)!;
    expect(firstId).not.toBe(secondId);
    expect(sent[0].text).toContain("first");
    expect(sent[1].text).toContain("second");
    const callback: TelegramCallbackQuery = { id: "cb", chatId: 42, userId: 7, data: `approval:approve:${firstId}` };
    await provider.handleCallback(callback);
    await expect(first).resolves.toMatchObject({ approved: true, approvedBy: "7" });
    await provider.handleCallback(callback);
    expect(provider.isPending("telegram:42:1")).toBe(true);
    await provider.handleCallback({ id: "cb-2", chatId: 42, userId: 7, data: `approval:approve:${secondId}` });
    await expect(second).resolves.toBeDefined();
  });

  it("routes unique internal request ids only to the configured operator chat", async () => {
    const sent: OutgoingMessage[] = [];
    const client = {
      sendMessage: async (message: OutgoingMessage) => { sent.push(message); },
      sendApprovalMessage: async (message: OutgoingMessage) => { sent.push(message); return 9; },
      clearInlineKeyboard: async () => {},
      answerCallbackQuery: async () => {},
    } as unknown as ITelegramClient;
    const security = { isAuthorized: (id: number) => id === 7, isAdmin: () => false } as ITelegramSecurity;
    const provider = new TelegramApprovalProvider(client, security, undefined, 42);
    const decision = provider.requestGateApproval({ correlationId: "recovery-plan-unique-id", summary: "Abort rebase", detail: "project-a" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent[0].chatId).toBe(42);
    const id = sent[0].inlineKeyboard![0][0].callbackData.split(":").at(-1)!;
    await provider.handleCallback({ id: "cb", chatId: 42, userId: 7, data: `approval:approve:${id}` });
    await expect(decision).resolves.toBe(true);
  });
});
