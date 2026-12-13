import type { SettingsStore } from "../../settings/store.js";
import type { Delivery } from "../../types.js";
import { fetchJson, HttpError } from "../http.js";
import type { DeliveryChannel } from "../../delivery/index.js";

/**
 * Discord delivery channel — plain REST post to the channel the triggering
 * message came from. Target format: `discord:<channelId>`. REST is enough
 * for outbound; the gateway WebSocket client only handles inbound.
 */
export class DiscordAdapter implements DeliveryChannel {
  readonly name = "discord";

  constructor(private readonly settings: SettingsStore) {}

  isEnabled() {
    return this.settings.channels.some((c) => c.type === "discord" && c.enabled);
  }

  private instanceFor(channelId: string) {
    const enabled = this.settings.channels.filter(
      (c) => c.type === "discord" && c.enabled,
    );
    if (!enabled.length) return null;
    const byAllowlist = enabled.find((c) => {
      const channels = ((c.config as { channels?: string[] }).channels ?? []) as string[];
      return channels.length > 0 && channels.includes(channelId);
    });
    return byAllowlist ?? enabled.find((c) => ((c.config as { channels?: string[] }).channels ?? []).length === 0) ?? enabled[0]!;
  }

  async send(delivery: Delivery): Promise<{ externalMessageId: string }> {
    const match = /^discord:(\d+)$/.exec(delivery.target);
    if (!match) throw new HttpError(400, `Invalid discord target: ${delivery.target}`);
    const instance = this.instanceFor(match[1]!);
    if (!instance) throw new HttpError(503, "No enabled discord channel");
    const config = instance.config as { token: string; channels?: string[] };
    if ((config.channels?.length ?? 0) > 0 && !config.channels!.includes(match[1]!))
      throw new HttpError(403, "Delivery target is outside the channel allowlist");

    // Discord caps a message at 2000 chars.
    const parts: string[] = [];
    for (let rest = delivery.content; rest.length; ) {
      parts.push(rest.slice(0, 1900));
      rest = rest.slice(1900);
    }
    let externalMessageId = "";
    for (const content of parts.length ? parts : ["(empty)"]) {
      const res = (await fetchJson(
        `https://discord.com/api/v10/channels/${match[1]}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bot ${config.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ content }),
        },
      )) as { id?: string; message?: string };
      if (!res.id) throw new HttpError(502, `Discord send failed: ${res.message ?? "no id"}`);
      externalMessageId = res.id;
    }
    return { externalMessageId };
  }

  async testCredentials(instanceId?: string) {
    const instance = instanceId
      ? this.settings.channel(instanceId)
      : this.settings.channels.find((c) => c.type === "discord" && c.enabled) ??
        this.settings.channels.find((c) => c.type === "discord");
    if (!instance) throw new HttpError(404, "No discord channel configured");
    const config = instance.config as { token?: string };
    if (!config.token) throw new HttpError(400, "Bot token is empty");
    const res = (await fetchJson("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bot ${config.token}` },
    })) as { id?: string; username?: string; message?: string };
    if (!res.id) throw new HttpError(502, `Discord rejected the token: ${res.message ?? "unknown"}`);
    return { ok: true, detail: `@${res.username ?? "bot"}` };
  }
}
