import type { SettingsStore } from "../../settings/store.js";
import type { Store } from "../../storage/index.js";
import type { IngressInput, Delivery } from "../../types.js";
import { fetchJson, HttpError } from "../http.js";
import type { DeliveryChannel } from "../../delivery/index.js";

/** Per-instance config persisted under `channels[].config` (unvalidated record). */
export interface DingtalkConfig {
  clientId?: string;
  clientSecret?: string;
  /** Override for self-hosted/proxied gateways; defaults to api.dingtalk.com. */
  apiBaseUrl?: string;
  /** Conversation (group cid / DM staffId) allowlist; empty = accept all. */
  chats?: string[];
  /** senderStaffId allowlist; empty = accept everyone. */
  actors?: string[];
}

const DEFAULT_API_BASE = "https://api.dingtalk.com";
/** sampleText messages cap well below this; chunk long replies. */
const CHUNK = 3000;

/**
 * DingTalk delivery channel — Stream-mode robot messages in, robot send APIs
 * out. Target format: `dingtalk:group:<conversationId>` for group chats,
 * `dingtalk:p2p:<staffId>` for direct messages (the two need different
 * endpoints, so the kind travels with the thread).
 */
export class DingtalkAdapter implements DeliveryChannel {
  readonly name = "dingtalk";

  private tokenCache: {
    identity: string;
    token: string;
    until: number;
  } | null = null;
  private tokenPending: { identity: string; promise: Promise<string> } | null =
    null;

  constructor(
    private readonly settings: SettingsStore,
    private readonly store: Store,
  ) {}

  isEnabled() {
    return this.settings.channels.some((c) => c.type === "dingtalk" && c.enabled);
  }

  private instanceFor(conversationKey: string) {
    const enabled = this.settings.channels.filter(
      (c) => c.type === "dingtalk" && c.enabled,
    );
    if (!enabled.length) return null;
    const byAllowlist = enabled.find((c) => {
      const chats = ((c.config as DingtalkConfig).chats ?? []) as string[];
      return chats.length > 0 && chats.includes(conversationKey);
    });
    return (
      byAllowlist ??
      enabled.find(
        (c) => ((c.config as DingtalkConfig).chats ?? []).length === 0,
      ) ??
      enabled[0]!
    );
  }

  /** Normalize a Stream-mode robot message; throws 4xx on policy violations,
   *  returns `{ ignored }` for anything that must not create a Trigger. */
  receiveBotMessage(
    config: DingtalkConfig,
    message: Record<string, any>,
  ): IngressInput | { ignored: string } {
    const conversationId = String(message.conversationId ?? "");
    const senderStaffId = String(message.senderStaffId ?? "");
    const msgId = String(message.msgId ?? "");
    if (!msgId || !conversationId || !senderStaffId)
      throw new HttpError(400, "Incomplete DingTalk robot message");
    const isGroup = String(message.conversationType ?? "") === "2";
    // Group conversations are keyed by conversationId, DMs by staff id — the
    // same key drives the allowlist and the outbound endpoint.
    const conversationKey = isGroup ? conversationId : senderStaffId;
    if ((config.chats?.length ?? 0) > 0 && !config.chats!.includes(conversationKey))
      throw new HttpError(403, "Conversation is outside the allowlist");
    if (config.actors?.length && !config.actors.includes(senderStaffId))
      throw new HttpError(403, "Actor is outside the allowlist");
    if (this.store.deliveries.hasExternalMessageId(msgId))
      return { ignored: "Outbound echo" };
    if (message.msgtype !== "text" || typeof message.text?.content !== "string")
      return { ignored: "Only text messages are supported" };
    let text = message.text.content;
    if (isGroup)
      // Group deliveries arrive @-mentioned; the mention text precedes the
      // prompt and is not part of it.
      text = text.replace(/^\s*@\S+\s*/, "");
    if (!text.trim()) return { ignored: "Empty message" };
    const threadId = `dingtalk:${isGroup ? "group" : "p2p"}:${conversationKey}`;
    return {
      source: "dingtalk",
      externalId: `dt:${msgId}`,
      actorId: senderStaffId,
      threadId,
      preview: text.trim().slice(0, 200),
      payload: {
        text: text.trim(),
        messageId: msgId,
        conversationId,
        conversationType: String(message.conversationType ?? ""),
        senderStaffId,
        senderNick: String(message.senderNick ?? ""),
        robotCode: String(message.robotCode ?? ""),
      },
    };
  }

  private async accessToken(config: DingtalkConfig): Promise<string> {
    const base = (config.apiBaseUrl || DEFAULT_API_BASE).replace(/\/+$/, "");
    const identity = `${base}:${config.clientId}:${config.clientSecret}`;
    if (
      this.tokenCache?.identity === identity &&
      this.tokenCache.until > Date.now()
    )
      return this.tokenCache.token;
    if (this.tokenPending?.identity === identity)
      return this.tokenPending.promise;
    const pending = (async () => {
      const data = await fetchJson(`${base}/v1.0/oauth2/accessToken`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appKey: config.clientId,
          appSecret: config.clientSecret,
        }),
      });
      if (!data.accessToken)
        throw new HttpError(
          400,
          `DingTalk token request failed (code ${Number(data.code) || "invalid_response"})`,
        );
      this.tokenCache = {
        identity,
        token: String(data.accessToken),
        until:
          Date.now() + Math.max(0, Number(data.expireIn ?? 7200) - 60) * 1000,
      };
      return String(data.accessToken);
    })();
    this.tokenPending = { identity, promise: pending };
    try {
      return await pending;
    } finally {
      if (this.tokenPending?.promise === pending) this.tokenPending = null;
    }
  }

  async send(delivery: Delivery): Promise<{ externalMessageId: string }> {
    const match = /^dingtalk:(group|p2p):([A-Za-z0-9_-]+)$/.exec(delivery.target);
    if (!match)
      throw new HttpError(400, `Invalid dingtalk target: ${delivery.target}`);
    const kind = match[1] as "group" | "p2p";
    const conversationKey = match[2]!;
    const instance = this.instanceFor(conversationKey);
    if (!instance) throw new HttpError(503, "No enabled dingtalk channel");
    const config = instance.config as DingtalkConfig;
    if (!config.clientId || !config.clientSecret)
      throw new HttpError(400, "DingTalk client credentials are incomplete");
    if (
      (config.chats?.length ?? 0) > 0 &&
      !config.chats!.includes(conversationKey)
    )
      throw new HttpError(403, "Delivery target is outside the chat allowlist");
    const base = (config.apiBaseUrl || DEFAULT_API_BASE).replace(/\/+$/, "");
    const token = await this.accessToken(config);
    // robotCode identifies the robot and equals the app's ClientID.
    const robotCode = config.clientId;

    const parts: string[] = [];
    for (let rest = delivery.content; rest.length; ) {
      parts.push(rest.slice(0, CHUNK));
      rest = rest.slice(CHUNK);
    }
    let externalMessageId = "";
    for (const text of parts.length ? parts : ["(empty)"]) {
      const msgParam = JSON.stringify({ content: text });
      const data = await fetchJson(
        kind === "group"
          ? `${base}/v1.0/im/robot/groupMessages/send`
          : `${base}/v1.0/robot/oToMessages/batchSend`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-acs-dingtalk-access-token": token,
          },
          body: JSON.stringify(
            kind === "group"
              ? {
                  robotCode,
                  openConversationId: conversationKey,
                  msgKey: "sampleText",
                  msgParam,
                }
              : {
                  robotCode,
                  userIds: [conversationKey],
                  msgKey: "sampleText",
                  msgParam,
                },
          ),
        },
      );
      const messageId = (data as { messageId?: string; processQueryKey?: string })
        .messageId ?? (data as { processQueryKey?: string }).processQueryKey;
      if (messageId) externalMessageId = String(messageId);
    }
    if (!externalMessageId)
      throw new HttpError(
        502,
        "DingTalk robot send returned no message id",
      );
    return { externalMessageId };
  }

  async testCredentials(instanceId?: string) {
    const instance = instanceId
      ? this.settings.channel(instanceId)
      : this.settings.channels.find((c) => c.type === "dingtalk" && c.enabled) ??
        this.settings.channels.find((c) => c.type === "dingtalk");
    if (!instance) throw new HttpError(404, "No dingtalk channel configured");
    const config = instance.config as DingtalkConfig;
    if (!config.clientId || !config.clientSecret)
      throw new HttpError(400, "Client ID and Client Secret are required");
    await this.accessToken(config);
    return { ok: true, detail: `robot ${config.clientId}` };
  }
}
