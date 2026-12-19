import type { SettingsStore } from "../settings/store.js";
import { channelRequired } from "../settings/store.js";
import type { IngressInput } from "../types.js";
import type { EventBus } from "../events/bus.js";
import { DiscordConnection } from "./discord-connection.js";
import { TelegramConnection, type ChannelConnectionStatus } from "./telegram-connection.js";
import { DingtalkConnection } from "./dingtalk-connection.js";
import { DingtalkDwsConnection } from "./dingtalk-dws-connection.js";
import type { DingtalkAdapter } from "./adapters/dingtalk.js";
import type { DingtalkDwsAdapter } from "./adapters/dingtalk-dws.js";

type AnyConnection =
  | DiscordConnection
  | TelegramConnection
  | DingtalkConnection
  | DingtalkDwsConnection;

/**
 * Manages the live connection of every channel instance: reconciles the
 * running set against settings (add/remove/restart on config change) and
 * exposes per-instance status for the console.
 */
export class ChannelManager {
  private readonly connections = new Map<string, { key: string; conn: AnyConnection }>();

  constructor(
    private readonly settings: SettingsStore,
    private readonly accept: (input: IngressInput) => void,
    private readonly events: EventBus,
    private readonly dingtalkAdapter: DingtalkAdapter,
    private readonly dingtalkDwsAdapter: DingtalkDwsAdapter,
  ) {}

  /** Restart-or-create connections so the running set matches settings. */
  reconcile() {
    const want = new Map<string, string>();
    for (const instance of this.settings.channels) {
      const cfg = instance.config as Record<string, unknown>;
      const required = channelRequired(instance.type);
      if (!instance.enabled || required.some((field) => !cfg[field])) continue;
      want.set(instance.id, JSON.stringify([instance.type, cfg]));
    }
    // drop removed/disabled/changed connections
    for (const [id, entry] of [...this.connections]) {
      if (want.get(id) !== entry.key) {
        void this.stopOne(id);
      }
    }
    // start new ones
    for (const [id, key] of want) {
      if (this.connections.has(id)) continue;
      const instance = this.settings.channel(id)!;
      const conn: AnyConnection =
        instance.type === "discord"
          ? new DiscordConnection(id, this.settings, this.accept, this.events)
          : instance.type === "telegram"
            ? new TelegramConnection(id, this.settings, this.accept, this.events)
            : instance.type === "dingtalk"
              ? new DingtalkConnection(
                  id,
                  this.settings,
                  this.dingtalkAdapter,
                  this.accept,
                  this.events,
                )
              : new DingtalkDwsConnection(
                  id,
                  this.settings,
                  this.dingtalkDwsAdapter,
                  this.accept,
                  this.events,
                );
      this.connections.set(id, { key, conn });
      conn.start();
    }
  }

  private async stopOne(id: string) {
    const entry = this.connections.get(id);
    this.connections.delete(id);
    if (!entry) return;
    try {
      await entry.conn.stop();
    } catch {
      /* already down */
    }
  }

  async stop() {
    for (const id of [...this.connections.keys()]) await this.stopOne(id);
  }

  status(): Record<string, ChannelConnectionStatus & { type: string; name: string }> {
    const out: Record<string, ChannelConnectionStatus & { type: string; name: string }> = {};
    for (const instance of this.settings.channels) {
      const conn = this.connections.get(instance.id)?.conn;
      out[instance.id] = conn
        ? { type: instance.type, name: instance.name, ...conn.snapshot() }
        : {
            type: instance.type,
            name: instance.name,
            enabled: instance.enabled,
            state: instance.enabled ? "idle" : "disabled",
            lastError: null,
            lastEventAt: null,
            receivedEvents: 0,
            ignoredEvents: 0,
          };
    }
    return out;
  }

  reconnect(id: string) {
    const entry = this.connections.get(id);
    if (entry) entry.conn.reconnect();
    else this.reconcile();
  }
}
