import type { IConfigService } from "../config/interfaces";
import { buildTelegramApiUrl, LONG_POLL_TIMEOUT_SECONDS, TELEGRAM_MAX_MESSAGE_LENGTH } from "./TelegramConstants";
import { stripHtml } from "./TelegramHtml";
import { TelegramApiError } from "./errors";
import type { ITelegramClient } from "./interfaces";
import { splitMessageText } from "./TelegramMessageSplitter";
import type { BotCommand, InlineKeyboardButton, OutgoingDocument, OutgoingMessage, TelegramUpdate } from "./types";

// Telegram's own wording for a parse_mode: "HTML" message it couldn't
// tokenize (unbalanced/unsupported tags). Matched case-insensitively since
// it's free text in the API's error description, not a stable error code.
const HTML_PARSE_ERROR_PATTERN = /can't parse entities/i;

interface RawTelegramUpdate {
  update_id: number;
  message?: {
    chat: { id: number };
    from?: { id: number };
    text?: string;
  };
  callback_query?: {
    id: string;
    data?: string;
    from?: { id: number };
    message?: { chat: { id: number }; message_id?: number };
  };
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

export class TelegramApiClient implements ITelegramClient {
  constructor(private readonly configService: IConfigService) {}

  async sendMessage(message: OutgoingMessage): Promise<void> {
    const chunks = splitMessageText(message.text, TELEGRAM_MAX_MESSAGE_LENGTH);
    const isSplit = chunks.length > 1;

    for (let index = 0; index < chunks.length; index++) {
      const isLastChunk = index === chunks.length - 1;
      // A continuation marker is prepended (not appended) so a reader knows
      // this is one part of a longer reply before reading it, not after --
      // ResponseFormatter has no involvement in this: it never knows in
      // advance whether its own output will need to be split, and doesn't
      // need to. TELEGRAM_MAX_MESSAGE_LENGTH already leaves enough margin
      // below Telegram's real 4096-character limit that this prefix never
      // pushes a chunk over it.
      const text = isSplit ? `(${index + 1}/${chunks.length})\n${chunks[index]}` : chunks[index];
      // Only the final chunk carries the inline keyboard, so approval
      // buttons never appear more than once for a single logical reply.
      await this.sendSingleMessage({
        chatId: message.chatId,
        text,
        inlineKeyboard: isLastChunk ? message.inlineKeyboard : undefined,
      });
    }
  }

  async sendApprovalMessage(message: OutgoingMessage): Promise<number | undefined> {
    const { bot } = this.configService.getTelegramConfig();
    const response = await this.postMessage(buildTelegramApiUrl(bot.token, "sendMessage"), message, "HTML");
    if (!response.ok) throw new TelegramApiError(response.status, await response.text());
    const payload = await response.json() as { result?: { message_id?: number } };
    return payload.result?.message_id;
  }

  async clearInlineKeyboard(chatId: number, messageId: number): Promise<void> {
    const { bot } = this.configService.getTelegramConfig();
    const response = await fetch(buildTelegramApiUrl(bot.token, "editMessageReplyMarkup"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }),
    });
    if (!response.ok) throw new TelegramApiError(response.status, await response.text());
  }

  private async sendSingleMessage(message: OutgoingMessage): Promise<void> {
    const { bot } = this.configService.getTelegramConfig();
    const url = buildTelegramApiUrl(bot.token, "sendMessage");

    // ResponseFormatter now produces HTML (<b>/<code>/<pre>), escaping every
    // externally-sourced value it interpolates -- see its own
    // escapeHtml()/code() helpers -- and TelegramMessageSplitter never
    // splits a chunk in the middle of an open tag. Telegram's "HTML" mode is
    // used rather than MarkdownV2 specifically because it only requires
    // escaping three characters (<, >, &), not MarkdownV2's much larger and
    // easy-to-miss escape set, which would otherwise risk an entire message
    // being rejected by a single unescaped character inside arbitrary
    // Claude/git output.
    const response = await this.postMessage(url, message, "HTML");
    if (response.ok) {
      return;
    }

    const body = await response.text();
    if (response.status === 400 && HTML_PARSE_ERROR_PATTERN.test(body)) {
      // Belt-and-suspenders: formatting is supposed to always produce valid,
      // balanced HTML by construction, but if some future bug slips past
      // that anyway, degrade to a readable plain-text message instead of
      // surfacing an opaque 400 to the user.
      const fallback = await this.postMessage(url, { ...message, text: stripHtml(message.text) }, undefined);
      if (!fallback.ok) {
        throw new TelegramApiError(fallback.status, await fallback.text());
      }
      return;
    }

    throw new TelegramApiError(response.status, body);
  }

  private async postMessage(url: string, message: OutgoingMessage, parseMode: "HTML" | undefined): Promise<Response> {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: message.chatId,
        text: redactSecrets(message.text),
        ...(parseMode ? { parse_mode: parseMode } : {}),
        ...(message.inlineKeyboard ? { reply_markup: this.toReplyMarkup(message.inlineKeyboard) } : {}),
      }),
    });
  }

  // multipart/form-data via the Bot API's own sendDocument endpoint --
  // distinct from sendMessage above, which only ever sends JSON text.
  async sendDocument(document: OutgoingDocument): Promise<void> {
    const { bot } = this.configService.getTelegramConfig();
    const url = buildTelegramApiUrl(bot.token, "sendDocument");

    const form = new FormData();
    form.append("chat_id", String(document.chatId));
    if (document.caption) {
      form.append("caption", document.caption);
      form.append("parse_mode", "HTML");
    }
    form.append("document", new Blob([new Uint8Array(document.content)]), document.filename);

    const response = await fetch(url, { method: "POST", body: form });
    if (!response.ok) {
      const body = await response.text();
      throw new TelegramApiError(response.status, body);
    }
  }

  async setMyCommands(commands: readonly BotCommand[]): Promise<void> {
    const { bot } = this.configService.getTelegramConfig();
    const url = buildTelegramApiUrl(bot.token, "setMyCommands");

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ commands }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new TelegramApiError(response.status, body);
    }
  }

  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    const { bot } = this.configService.getTelegramConfig();
    const url = buildTelegramApiUrl(bot.token, "answerCallbackQuery");

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new TelegramApiError(response.status, body);
    }
  }

  async getUpdates(
    offset?: number,
    timeoutSeconds: number = LONG_POLL_TIMEOUT_SECONDS,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    const { bot } = this.configService.getTelegramConfig();
    const url = buildTelegramApiUrl(bot.token, "getUpdates");

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        offset,
        timeout: timeoutSeconds,
        allowed_updates: ["message", "callback_query"],
      }),
      signal,
    });

    if (!response.ok) {
      const body = await response.text();
      throw new TelegramApiError(response.status, body);
    }

    const payload = (await response.json()) as TelegramApiResponse<RawTelegramUpdate[]>;
    if (!payload.ok || !payload.result) {
      throw new TelegramApiError(response.status, payload.description ?? "getUpdates returned ok:false");
    }

    return payload.result.map((raw) => this.toDomainUpdate(raw));
  }

  private toReplyMarkup(inlineKeyboard: InlineKeyboardButton[][]): unknown {
    return {
      inline_keyboard: inlineKeyboard.map((row) =>
        row.map((button) => ({ text: button.text, callback_data: button.callbackData })),
      ),
    };
  }

  private toDomainUpdate(raw: RawTelegramUpdate): TelegramUpdate {
    const { callback_query: callbackQuery, message } = raw;

    if (callbackQuery && callbackQuery.data !== undefined && callbackQuery.from && callbackQuery.message) {
      return {
        updateId: raw.update_id,
        callbackQuery: {
          id: callbackQuery.id,
          data: callbackQuery.data,
          chatId: callbackQuery.message.chat.id,
          userId: callbackQuery.from.id,
          messageId: callbackQuery.message.message_id,
        },
      };
    }

    if (!message || message.from === undefined || message.text === undefined) {
      return { updateId: raw.update_id };
    }

    return {
      updateId: raw.update_id,
      message: { chatId: message.chat.id, userId: message.from.id, text: message.text },
    };
  }
}
import { redactSecrets } from "../security/redact";
