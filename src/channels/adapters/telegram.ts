import type { SettingsStore } from "../../settings/store.js";
import type { Delivery } from "../../types.js";
import { fetchJson, HttpError } from "../http.js";
import type { DeliveryChannel } from "../../delivery/index.js";

/**
 * Telegram delivery channel — replies go back to the chat the triggering
 * message came from. Target format: `telegram:<chatId>`.
 */
export class TelegramAdapter implements DeliveryChannel {
  readonly name = "telegram";

  constructor(private readonly settings: SettingsStore) {}

  isEnabled() {
    return this.settings.channels.some((c) => c.type === "telegram" && c.enabled);
  }

  private instanceFor(chatId: string) {
    const enabled = this.settings.channels.filter(
      (c) => c.type === "telegram" && c.enabled,
    );
    if (!enabled.length) return null;
    const byAllowlist = enabled.find((c) => {
      const chats = ((c.config as { chats?: string[] }).chats ?? []) as string[];
      return chats.length > 0 && chats.includes(chatId);
    });
    return byAllowlist ?? enabled.find((c) => ((c.config as { chats?: string[] }).chats ?? []).length === 0) ?? enabled[0]!;
  }

  async send(delivery: Delivery): Promise<{ externalMessageId: string }> {
    const match = /^telegram:(-?\d+)$/.exec(delivery.target);
    if (!match) throw new HttpError(400, `Invalid telegram target: ${delivery.target}`);
    const instance = this.instanceFor(match[1]!);
    if (!instance) throw new HttpError(503, "No enabled telegram channel");
    const config = instance.config as { token: string; chats?: string[] };
    if ((config.chats?.length ?? 0) > 0 && !config.chats!.includes(match[1]!))
      throw new HttpError(403, "Delivery target is outside the chat allowlist");

    // Telegram caps messages at 4096 chars — chunk long replies.
    const parts: string[] = [];
    for (let rest = delivery.content; rest.length; ) {
      parts.push(rest.slice(0, 4000));
      rest = rest.slice(4000);
    }
    let externalMessageId = "";
    for (const text of parts.length ? parts : ["(empty)"]) {
      const res = await fetchJson(
        `https://api.telegram.org/bot${config.token}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: match[1], text }),
        },
      );
      const messageId = (res as { result?: { message_id?: number } }).result?.message_id;
      if (messageId) externalMessageId = String(messageId);
    }
    if (!externalMessageId) throw new HttpError(502, "Telegram sendMessage returned no message id");
    return { externalMessageId };
  }

  async testCredentials(instanceId?: string) {
    const instance = instanceId
      ? this.settings.channel(instanceId)
      : this.settings.channels.find((c) => c.type === "telegram" && c.enabled) ??
        this.settings.channels.find((c) => c.type === "telegram");
    if (!instance) throw new HttpError(404, "No telegram channel configured");
    const config = instance.config as { token?: string };
    if (!config.token) throw new HttpError(400, "Bot token is empty");
    const res = (await fetchJson(
      `https://api.telegram.org/bot${config.token}/getMe`,
    )) as { ok?: boolean; result?: { username?: string }; description?: string };
    if (!res.ok) throw new HttpError(502, `Telegram rejected the token: ${res.description ?? "unknown"}`);
    return { ok: true, detail: `@${res.result?.username ?? "bot"}` };
  }
}
