import type { SettingsStore } from "../settings/store.js";
import type { IngressInput } from "../types.js";
import type { EventBus } from "../events/bus.js";
import { channelFetch } from "./proxy.js";

interface TgUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  is_bot?: boolean;
}
interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: { id: number; type: string; title?: string };
  text?: string;
  date: number;
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

/**
 * Telegram ingress — long polling over plain REST (no SDK, no public
 * webhook needed). One loop per instance; reconcile() restarts it when the
 * token or enabled flag changes.
 */
export interface ChannelConnectionStatus {
  enabled: boolean;
  state: "disabled" | "connected" | "failed" | "idle";
  lastError: string | null;
  lastEventAt: string | null;
  receivedEvents: number;
  ignoredEvents: number;
}

/**
 * One polling loop per channel instance. The manager (ChannelManager)
 * creates a TelegramConnection per instance id and recreates it whenever the
 * instance config changes.
 */
export class TelegramConnection {
  private running = false;
  private generation = 0;
  private offset = 0;
  private abort: AbortController | null = null;
  private lastError: string | null = null;
  private lastEventAt: string | null = null;
  private receivedEvents = 0;
  private ignoredEvents = 0;

  constructor(
    private readonly instanceId: string,
    private readonly settings: SettingsStore,
    private readonly accept: (input: IngressInput) => void,
    private readonly events: EventBus,
  ) {}

  private config() {
    return this.settings.channel(this.instanceId)?.config as
      | { token?: string; chats?: string[]; actors?: string[] }
      | undefined;
  }

  snapshot(): ChannelConnectionStatus {
    const instance = this.settings.channel(this.instanceId);
    return {
      enabled: !!instance?.enabled,
      state: !instance?.enabled
        ? "disabled"
        : this.lastError
          ? "failed"
          : this.running
            ? "connected"
            : "idle",
      lastError: this.lastError,
      lastEventAt: this.lastEventAt,
      receivedEvents: this.receivedEvents,
      ignoredEvents: this.ignoredEvents,
    };
  }

  start() {
    if (this.running) return;
    this.lastError = null;
    this.offset = 0;
    const generation = ++this.generation;
    this.running = true;
    void this.pollLoop(generation);
  }

  stop() {
    this.generation++;
    this.running = false;
    this.abort?.abort();
    this.abort = null;
  }

  reconnect() {
    this.stop();
    this.start();
  }

  private async api<T>(method: string, body: unknown): Promise<T> {
    const config = this.config();
    if (!config?.token) throw new Error("telegram channel has no token");
    const res = await channelFetch(`https://api.telegram.org/bot${config.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: this.abort?.signal,
    });
    const data = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!data.ok) throw new Error(`telegram ${method}: ${data.description ?? `HTTP ${res.status}`}`);
    return data.result;
  }

  private async pollLoop(generation: number) {
    this.abort = new AbortController();
    const current = () => this.generation === generation && this.running;
    this.events.emit({
      scope: "system",
      kind: "connection",
      summary: "Telegram long polling started",
      payload: { channel: "telegram", state: "connected" },
    });
    let failures = 0;
    while (current()) {
      try {
        const updates = await this.api<TgUpdate[]>("getUpdates", {
          offset: this.offset,
          timeout: 25,
          allowed_updates: ["message"],
        });
        failures = 0;
        this.lastError = null;
        for (const update of updates) {
          this.offset = Math.max(this.offset, update.update_id + 1);
          if (!current()) break;
          this.handleUpdate(update);
        }
      } catch (error) {
        if (!current()) return;
        failures++;
        this.lastError = error instanceof Error ? error.message : String(error);
        if (failures === 1)
          this.events.emit({
            scope: "system",
            kind: "connection",
            summary: `Telegram polling error: ${this.lastError.slice(0, 120)}`,
            payload: { channel: "telegram", state: "failed" },
          });
        // exponential backoff capped at 30s
        await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** Math.min(failures, 5))));
      }
    }
  }

  private handleUpdate(update: TgUpdate) {
    const msg = update.message;
    if (!msg?.text || msg.from?.is_bot) {
      this.ignoredEvents++;
      return;
    }
    const config = this.config() ?? {};
    const chatId = String(msg.chat.id);
    if ((config.chats?.length ?? 0) > 0 && !config.chats!.includes(chatId)) {
      this.ignoredEvents++;
      return;
    }
    const actorId = msg.from ? String(msg.from.id) : null;
    if ((config.actors?.length ?? 0) > 0 && (!actorId || !config.actors!.includes(actorId))) {
      this.ignoredEvents++;
      return;
    }
    const text = msg.text.trim();
    if (!text || text.startsWith("/start")) return;

    this.receivedEvents++;
    this.lastEventAt = new Date().toISOString();
    const sender =
      [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") ||
      (msg.from?.username ? `@${msg.from.username}` : actorId || "unknown");
    this.accept({
      source: "telegram",
      externalId: `tg:${update.update_id}`,
      threadId: `telegram:${chatId}`,
      actorId,
      preview: text.slice(0, 200),
      payload: {
        text,
        chatId,
        sender,
        messageId: String(msg.message_id),
        chatType: msg.chat.type,
        chatTitle: msg.chat.title ?? null,
      },
    });
  }
}
