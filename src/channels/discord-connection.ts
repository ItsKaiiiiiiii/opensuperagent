import type { SettingsStore } from "../settings/store.js";
import type { IngressInput } from "../types.js";
import type { EventBus } from "../events/bus.js";
import { routeChannelSocketsThroughProxy } from "./proxy.js";

/**
 * Discord ingress — one discord.js gateway client per instance, restarted
 * by reconcile() whenever the token or enabled flag changes. Answer policy
 * (mirroring Pizza's adapter): DMs and @mentions by default, everything in
 * allowed channels when answerAll is on.
 */
export class DiscordConnection {
  private client: { destroy(): Promise<void>; removeAllListeners(): void } | null = null;
  private generation = 0;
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
      | { token?: string; channels?: string[]; actors?: string[]; answerAll?: boolean }
      | undefined;
  }

  snapshot(): import("./telegram-connection.js").ChannelConnectionStatus {
    const instance = this.settings.channel(this.instanceId);
    return {
      enabled: !!instance?.enabled,
      state: !instance?.enabled
        ? "disabled"
        : this.client
          ? "connected"
          : this.lastError
            ? "failed"
            : "idle",
      lastError: this.lastError,
      lastEventAt: this.lastEventAt,
      receivedEvents: this.receivedEvents,
      ignoredEvents: this.ignoredEvents,
    };
  }

  start() {
    if (this.client) return;
    this.lastError = null;
    void this.connect(++this.generation);
  }

  async stop() {
    this.generation++;
    const client = this.client;
    this.client = null;
    if (client) {
      try {
        client.removeAllListeners();
        await client.destroy();
      } catch {
        /* shutting down anyway */
      }
    }
  }

  reconnect() {
    void this.stop().then(() => this.start());
  }

  private async connect(generation: number) {
    const config = this.config();
    if (!config?.token) return;
    const current = () => this.generation === generation;
    try {
      if (routeChannelSocketsThroughProxy())
        console.log("[discord] routing gateway via channel proxy");
      const { Client, GatewayIntentBits } = await import("discord.js");
      if (!current()) return;
      const discord = new Client({
        intents: [
          GatewayIntentBits.Guilds,
          GatewayIntentBits.GuildMessages,
          GatewayIntentBits.MessageContent,
          GatewayIntentBits.DirectMessages,
        ],
      });
      this.client = discord as unknown as { destroy(): Promise<void>; removeAllListeners(): void };

      discord.once("ready", () => {
        if (!current()) return;
        this.lastError = null;
        this.events.emit({
          scope: "system",
          kind: "connection",
          summary: `Discord logged in as ${discord.user?.tag ?? "bot"}`,
          payload: { channel: "discord", state: "connected" },
        });
      });
      discord.on("error", (err) => {
        if (!current()) return;
        this.lastError = err instanceof Error ? err.message : String(err);
      });

      discord.on("messageCreate", (msg) => {
        if (!current() || msg.author.bot) return;
        const isDm = msg.channel.isDMBased();
        const isMention = msg.mentions.has(discord.user!, { ignoreEveryone: true });
        if (!config?.answerAll && !isMention && !isDm) {
          this.ignoredEvents++;
          return;
        }
        const channelId = msg.channel.id;
        if (!isDm && (config?.channels?.length ?? 0) > 0 && !config!.channels!.includes(channelId)) {
          this.ignoredEvents++;
          return;
        }
        const actorId = msg.author.id;
        if ((config?.actors?.length ?? 0) > 0 && !config!.actors!.includes(actorId)) {
          this.ignoredEvents++;
          return;
        }
        const text = msg.content.replace(/<@!?\d+>/g, "").trim();
        if (!text) return;

        this.receivedEvents++;
        this.lastEventAt = new Date().toISOString();
        const sender =
          msg.member?.displayName ?? msg.author.displayName ?? msg.author.username;
        const channelName = isDm ? "dm" : `#${("name" in msg.channel && msg.channel.name) || "unknown"}`;
        this.accept({
          source: "discord",
          externalId: `dc:${msg.id}`,
          threadId: `discord:${channelId}`,
          actorId,
          preview: text.slice(0, 200),
          payload: {
            text,
            channelId,
            channelName,
            sender,
            messageId: msg.id,
            guildId: msg.guildId ?? null,
          },
        });
      });

      await discord.login(config.token);
    } catch (error) {
      if (!current()) return;
      this.lastError = error instanceof Error ? error.message : String(error);
      this.client = null;
      this.events.emit({
        scope: "system",
        kind: "connection",
        summary: `Discord connection failed: ${this.lastError.slice(0, 120)}`,
        payload: { channel: "discord", state: "failed" },
      });
    }
  }
}
