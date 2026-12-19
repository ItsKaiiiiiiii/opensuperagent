import type { DWClient, DWClientDownStream } from "dingtalk-stream";
import type { SettingsStore } from "../settings/store.js";
import type { DingtalkAdapter, DingtalkConfig } from "./adapters/dingtalk.js";
import type { IngressInput } from "../types.js";
import type { EventBus } from "../events/bus.js";
import { HttpError } from "./http.js";
import { TOPIC_ROBOT } from "dingtalk-stream";
import { routeChannelSocketsThroughProxy } from "./proxy.js";
import type { ChannelConnectionStatus } from "./telegram-connection.js";

type SdkClient = Pick<
  DWClient,
  | "connect"
  | "disconnect"
  | "registerCallbackListener"
  | "socketCallBackResponse"
  | "registered"
  | "connected"
>;
export type DingtalkClientFactory = (options: {
  clientId: string;
  clientSecret: string;
}) => SdkClient | Promise<SdkClient>;

/**
 * One Stream-mode SDK connection per instance, restarted by reconcile()
 * whenever credentials change. The robot topic delivers group messages only
 * when @-mentioned, so mention gating happens upstream at DingTalk.
 */
export class DingtalkConnection {
  private client: SdkClient | null = null;
  private generation = 0;
  private lastError: string | null = null;
  private lastEventAt: string | null = null;
  private receivedEvents = 0;
  private ignoredEvents = 0;

  constructor(
    private readonly instanceId: string,
    private readonly settings: SettingsStore,
    private readonly adapter: DingtalkAdapter,
    private readonly accept: (input: IngressInput) => void,
    private readonly events: EventBus,
    private readonly factory: DingtalkClientFactory = async (options) => {
      const { DWClient } = await import("dingtalk-stream");
      return new DWClient(options);
    },
  ) {}

  private config(): DingtalkConfig | undefined {
    return this.settings.channel(this.instanceId)?.config as
      | DingtalkConfig
      | undefined;
  }

  snapshot(): ChannelConnectionStatus {
    const instance = this.settings.channel(this.instanceId);
    return {
      enabled: !!instance?.enabled,
      state: !instance?.enabled
        ? "disabled"
        : this.client?.registered || this.client?.connected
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
    // DWClient.disconnect() is sync and idempotent.
    try {
      client?.disconnect();
    } catch {
      /* shutting down anyway */
    }
  }

  reconnect() {
    void this.stop().then(() => this.start());
  }

  private async connect(generation: number) {
    const config = this.config();
    if (!config?.clientId || !config?.clientSecret) return;
    const current = () => this.generation === generation;
    const changed = (state: string) => {
      if (current())
        this.events.emit({
          scope: "system",
          kind: "connection",
          summary: `DingTalk Stream ${state}`,
          payload: { channel: "dingtalk", state },
        });
    };
    try {
      if (routeChannelSocketsThroughProxy())
        console.log("[dingtalk] routing gateway via channel proxy");
      const client = await this.factory({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
      });
      if (!current()) {
        client.disconnect();
        return;
      }
      client.registerCallbackListener(TOPIC_ROBOT, (downstream) => {
        if (current()) void this.handle(downstream);
      });
      this.client = client;
      changed("connecting");
      await client.connect();
      if (current()) changed("connected");
    } catch (error) {
      if (!current()) return;
      this.lastError =
        error instanceof Error ? error.message : String(error);
      this.client = null;
      changed("failed");
    }
  }

  private async handle(downstream: DWClientDownStream) {
    const client = this.client;
    const messageId = downstream.headers?.messageId ?? "";
    if (!client || !messageId) return;
    let message: Record<string, any>;
    try {
      message = JSON.parse(downstream.data);
    } catch {
      this.ignoredEvents++;
      client.socketCallBackResponse(messageId, { ok: false });
      return;
    }
    try {
      const input = this.adapter.receiveBotMessage(
        // Live read so allowlist edits apply without a restart; credential
        // rotation is handled by manager reconcile.
        this.config() ?? ({} as DingtalkConfig),
        message,
      );
      if ("ignored" in input) this.ignoredEvents++;
      else {
        this.accept(input); // Durably persist before acknowledging delivery.
        this.receivedEvents++;
        this.lastEventAt = new Date().toISOString();
      }
      client.socketCallBackResponse(messageId, { ok: true });
    } catch (error) {
      if (error instanceof HttpError && error.status < 500) {
        // Rejected by source policy — ACK anyway or DingTalk redelivers forever.
        this.ignoredEvents++;
        client.socketCallBackResponse(messageId, { ok: false });
        return;
      }
      // A persistence failure must NOT be acknowledged: the platform
      // redelivers the message within ~60s. Transient by nature, so it does
      // not count as a connection failure in the snapshot.
    }
  }
}
