import { randomUUID } from "node:crypto";
import type { IApprovalCanceller, IApprovalGateDelivery, IApprovalPendingReader, IApprovalProvider } from "../approval/interfaces";
import type { ApprovalDecision, ApprovalGateRequest, ApprovalRequest } from "../approval/types";
import { ApprovalBroker, type BrokerApproval } from "../approval/ApprovalBroker";
import { APPROVAL_TIMEOUT_MINUTES } from "./TelegramConstants";
import { parseTelegramCorrelationId } from "./TelegramCorrelation";
import { escapeHtml } from "./TelegramHtml";
import { buildApprovalKeyboard } from "./TelegramKeyboardBuilder";
import { describeError, logEvent } from "./TelegramLogger";
import type { ITelegramCallbackHandler, ITelegramClient, ITelegramSecurity } from "./interfaces";
import type { TelegramCallbackQuery } from "./types";

interface PendingApproval {
  correlationId: string;
  chatId: number;
  resolve: (decision: ApprovalDecision) => void;
  timeout: NodeJS.Timeout;
  messageId?: number;
}

interface BrokerPendingApproval {
  chatId: number;
  bindingHash: string;
  messageId?: number;
}

// Pending approvals live only in this process's memory: a controller restart
// loses any request that hasn't been approved/rejected yet (the requester's
// original task call will still be awaiting a promise that never resolves,
// until the timeout below fires it against a now-empty map).
export class TelegramApprovalProvider
  implements IApprovalProvider, ITelegramCallbackHandler, IApprovalPendingReader, IApprovalCanceller, IApprovalGateDelivery
{
  private readonly pending = new Map<string, PendingApproval>();
  private readonly brokerPending = new Map<string, BrokerPendingApproval>();
  private readonly brokerUnsubscribers: Array<() => void> = [];

  constructor(
    private readonly telegramClient: ITelegramClient,
    private readonly telegramSecurity: ITelegramSecurity,
    private readonly broker?: ApprovalBroker,
    private readonly operatorChatId?: number,
  ) {
    if (broker) {
      this.brokerUnsubscribers.push(broker.onRequested((approval) => this.deliverBrokerApproval(approval)));
      this.brokerUnsubscribers.push(broker.onResolved((approval) => this.clearBrokerApproval(approval)));
    }
  }

  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (this.broker) return this.broker.requestApproval(request);
    return this.awaitDecision(request.correlationId, this.buildPromptText(request));
  }

  // IApprovalGateDelivery's one method: same pending-map/settle()/timeout
  // machinery as requestApproval() above, just keyed off a correlationId +
  // pre-built summary/detail rather than a full Task -- for callers (Command
  // Orchestrator, Recovery Planner steps, Conflict Resolution guided mode)
  // that never have a Task to build a prompt from.
  async requestGateApproval(request: ApprovalGateRequest): Promise<boolean> {
    if (this.broker) return this.broker.requestGateApproval(request);
    const decision = await this.awaitDecision(
      request.correlationId,
      `Approval required: ${escapeHtml(request.summary)}.\n\n${escapeHtml(request.detail)}\n\nApprove or reject?`,
    );
    return decision.approved;
  }

  private async awaitDecision(correlationId: string, promptText: string): Promise<ApprovalDecision> {
    const target = this.resolveApprovalChat(correlationId);
    if (!target) {
      return {
        approved: false,
        reason: "Cannot request Telegram approval: correlationId was not created by the Telegram transport.",
      };
    }

    const approvalId = randomUUID();
    return new Promise<ApprovalDecision>((resolve) => {
      const timeout = setTimeout(() => {
        const expired = this.pending.get(approvalId);
        this.pending.delete(approvalId);
        if (expired?.messageId !== undefined) void this.telegramClient.clearInlineKeyboard?.(expired.chatId, expired.messageId).catch(() => {});
        logEvent("warn", "telegram.approval.timed_out", { correlationId });
        resolve({ approved: false, reason: `Approval request timed out after ${APPROVAL_TIMEOUT_MINUTES} minute(s).` });
      }, APPROVAL_TIMEOUT_MINUTES * 60_000);

      this.pending.set(approvalId, { correlationId, chatId: target.chatId, resolve, timeout });

      const message = {
          chatId: target.chatId,
          text: promptText,
          inlineKeyboard: buildApprovalKeyboard(approvalId),
        };
      const send = this.telegramClient.sendApprovalMessage
        ? this.telegramClient.sendApprovalMessage(message)
        : this.telegramClient.sendMessage(message).then(() => undefined);
      send.then((messageId) => {
          const current = this.pending.get(approvalId);
          if (current) current.messageId = messageId;
          logEvent("info", "telegram.approval.requested", { correlationId, chatId: target.chatId });
        })
        .catch((error) => {
          logEvent("error", "telegram.approval.send_failed", { correlationId, error: describeError(error) });
          this.settle(approvalId, {
            approved: false,
            reason: "Failed to send the Telegram approval prompt.",
          });
        });
    });
  }

  async handleCallback(callbackQuery: TelegramCallbackQuery): Promise<void> {
    // correlationId itself contains colons (see TelegramCorrelation.ts), so it
    // must be captured as everything after the second colon, not split on ":".
    const match = callbackQuery.data.match(/^approval:(approve|reject):(.+)$/);
    if (!match) {
      return;
    }
    const [, action, approvalId] = match;

    if (!this.telegramSecurity.isAuthorized(callbackQuery.userId)) {
      await this.telegramClient.answerCallbackQuery(callbackQuery.id, "You are not authorized to approve this.");
      logEvent("warn", "telegram.approval.unauthorized_attempt", { userId: callbackQuery.userId });
      return;
    }

    const approved = action === "approve";
    if (this.broker) {
      const brokerRequest = this.brokerPending.get(approvalId);
      if (!brokerRequest || brokerRequest.chatId !== callbackQuery.chatId) {
        await this.telegramClient.answerCallbackQuery(callbackQuery.id, "This request is no longer awaiting approval.");
        return;
      }
      const settlement = await this.broker.decide({
        approvalId, operatorId: String(callbackQuery.userId), bindingHash: brokerRequest.bindingHash, approved,
        ...(approved ? {} : { reason: `Rejected by Telegram user ${callbackQuery.userId}.` }),
      });
      if (!settlement.accepted) {
        await this.telegramClient.answerCallbackQuery(callbackQuery.id, settlement.reason === "unauthorized" ? "You are not authorized to approve this." : "This request is no longer awaiting approval.");
        return;
      }
      if (callbackQuery.messageId !== undefined) await this.telegramClient.clearInlineKeyboard?.(callbackQuery.chatId, callbackQuery.messageId).catch(() => {});
      await this.telegramClient.answerCallbackQuery(callbackQuery.id, approved ? "Approved ✅" : "Rejected ❌");
      await this.telegramClient.sendMessage({ chatId: callbackQuery.chatId, text: approved ? "✅ Approved. Proceeding..." : "❌ Rejected. The task will not proceed." });
      return;
    }
    const pending = this.pending.get(approvalId);
    if (!pending || pending.chatId !== callbackQuery.chatId) {
      await this.telegramClient.answerCallbackQuery(callbackQuery.id, "This request is no longer awaiting approval.");
      return;
    }
    if (callbackQuery.messageId !== undefined) await this.telegramClient.clearInlineKeyboard?.(callbackQuery.chatId, callbackQuery.messageId).catch(() => {});
    this.settle(approvalId, approved
      ? { approved: true, approvedBy: String(callbackQuery.userId) }
      : { approved: false, reason: `Rejected by Telegram user ${callbackQuery.userId}.` });

    await this.telegramClient.answerCallbackQuery(callbackQuery.id, approved ? "Approved ✅" : "Rejected ❌");
    await this.telegramClient.sendMessage({
      chatId: callbackQuery.chatId,
      text: approved ? "✅ Approved. Proceeding..." : "❌ Rejected. The task will not proceed.",
    });
    logEvent("info", "telegram.approval.decided", { action, userId: callbackQuery.userId });
  }

  // IApprovalPendingReader's one method: exposes exactly what `pending`
  // already tracks for its own approve/reject/timeout bookkeeping above --
  // no new state, just a read over it. Lets ApplicationService.getCurrentTask()
  // distinguish "Running" from "Waiting Approval" without this class's own
  // approval mechanics leaking anywhere else.
  isPending(correlationId: string): boolean {
    if (this.broker) return this.broker.isPending(correlationId);
    return [...this.pending.values()].some((pending) => pending.correlationId === correlationId);
  }

  // IApprovalCanceller's one method: a third caller of settle() below,
  // alongside the Telegram approve/reject button (handleCallback) and the
  // timeout's own resolve() -- /task cancel reaching this path never adds a
  // new way for a pending approval to be decided, only a new trigger for the
  // one that already exists.
  reject(correlationId: string, reason?: string): boolean {
    if (this.broker) return this.broker.reject(correlationId, reason);
    const entry = [...this.pending.entries()].find(([, pending]) => pending.correlationId === correlationId);
    if (!entry) {
      return false;
    }
    this.settle(entry[0], { approved: false, reason: reason ?? "Cancelled by user." });
    return true;
  }

  private settle(correlationId: string, decision: ApprovalDecision): void {
    const pending = this.pending.get(correlationId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pending.delete(correlationId);
    pending.resolve(decision);
  }

  // sendMessage() now interprets every message as HTML (see
  // TelegramApiClient's own doc comment) -- request.repositoryId is
  // operator-configured, not user-typed, but still external to this class,
  // so it's escaped the same as any other externally-sourced value
  // ResponseFormatter itself would escape. request.task.type is one of this
  // codebase's own closed TaskType literals and never needs it, but escaping
  // it too costs nothing and removes any need to reason about which of the
  // two is "safe enough" to skip.
  private buildPromptText(request: ApprovalRequest): string {
    const repoSuffix = request.repositoryId ? ` in repository "${escapeHtml(request.repositoryId)}"` : "";
    const detail = escapeHtml(JSON.stringify(request.task, null, 2));
    return `Approval required: "${escapeHtml(request.task.type)}"${repoSuffix}.\n\nExact action arguments:\n<pre>${detail}</pre>\n\nApprove or reject?`;
  }

  private deliverBrokerApproval(approval: BrokerApproval): void {
    const target = this.resolveApprovalChat(approval.correlationId);
    if (!target) return;
    const exactArgs = escapeHtml(JSON.stringify(approval.arguments, null, 2));
    const project = approval.projectId ? ` in project "${escapeHtml(approval.projectId)}"` : "";
    const message = {
      chatId: target.chatId,
      text: `Approval required: "${escapeHtml(approval.action)}"${project}.\n\nExact action arguments:\n<pre>${exactArgs}</pre>\n\nApprove or reject?`,
      inlineKeyboard: buildApprovalKeyboard(approval.id),
    };
    this.brokerPending.set(approval.id, { chatId: target.chatId, bindingHash: approval.bindingHash });
    const send = this.telegramClient.sendApprovalMessage
      ? this.telegramClient.sendApprovalMessage(message)
      : this.telegramClient.sendMessage(message).then(() => undefined);
    send.then((messageId) => {
      const pending = this.brokerPending.get(approval.id);
      if (pending) pending.messageId = messageId;
    }).catch(() => {
      this.broker?.decide({
        approvalId: approval.id, operatorId: approval.authorizedOperatorId,
        bindingHash: approval.bindingHash, approved: false, reason: "Telegram approval delivery failed.",
      });
    });
  }

  private clearBrokerApproval(approval: BrokerApproval): void {
    const pending = this.brokerPending.get(approval.id);
    if (pending?.messageId !== undefined) void this.telegramClient.clearInlineKeyboard?.(pending.chatId, pending.messageId).catch(() => {});
    this.brokerPending.delete(approval.id);
  }

  private resolveApprovalChat(correlationId: string): { chatId: number; updateId: number } | undefined {
    const requestTarget = parseTelegramCorrelationId(correlationId);
    if (requestTarget) return requestTarget;
    return Number.isSafeInteger(this.operatorChatId) ? { chatId: this.operatorChatId!, updateId: 0 } : undefined;
  }
}
