import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SettingsStore } from "../../settings/store.js";
import type { Store } from "../../storage/index.js";
import type { IngressInput, Delivery } from "../../types.js";
import { HttpError } from "../http.js";
import type { DeliveryChannel } from "../../delivery/index.js";

/** Per-instance config persisted under `channels[].config` (no credentials:
 *  the channel rides the local dws login state). */
export interface DingtalkDwsConfig {
  /** Override the dws binary location; default ~/.local/bin/dws, then PATH. */
  dwsPath?: string;
  /** What `dws event +listen-im` subscribes to. */
  listen?: {
    kind?: "at-me" | "sender" | "group" | "all-direct" | "all-group";
    /** chat-id / chat-query / open-dingtalk-id / user-query value. */
    target?: string;
  };
  /** Force how replies are routed when the event carries no conversation
   *  type: group → conversation id, direct → sender open id. */
  conversationMode?: "group" | "direct";
  /** The logged-in user's own open id — their outgoing messages (typed in
   *  DingTalk or sent by this channel) are always ignored. Auto-learned
   *  from the first caught outbound echo when left empty. */
  selfOpenDingtalkId?: string;
  /** Conversation (group cid / DM sender open id) allowlist; empty = all. */
  chats?: string[];
  /** sender_open_dingtalk_id allowlist; empty = everyone. */
  actors?: string[];
}

/** One-shot dws invocation seam (stubbed in tests). */
export type DwsExec = (
  file: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>;

const CHUNK = 3000;

export function resolveDwsPath(config: DingtalkDwsConfig): string {
  if (config.dwsPath) return config.dwsPath;
  const local = join(homedir(), ".local", "bin", "dws");
  return existsSync(local) ? local : "dws";
}

/**
 * DingTalk channel backed by the local dws CLI (fork-only — not for
 * upstream). Inbound events come from a long-lived `dws event +listen-im`
 * child process; replies go out through `dws chat +messages-send --as user`,
 * so they appear as the logged-in user with the AI badge. Target format:
 * `dingtalk-dws:group:<conversationId>` / `dingtalk-dws:p2p:<senderOpenId>`.
 */
export class DingtalkDwsAdapter implements DeliveryChannel {
  readonly name = "dingtalk-dws";

  /** Self open id learned from a caught outbound echo (config wins). */
  private learnedSelfId: string | null = null;

  constructor(
    private readonly settings: SettingsStore,
    private readonly store: Store,
    private readonly exec: DwsExec = (file, args) =>
      promisify(execFile)(file, args, {
        timeout: 30_000,
        killSignal: "SIGTERM",
        maxBuffer: 4 * 1024 * 1024,
      }),
  ) {}

  isEnabled() {
    return this.settings.channels.some(
      (c) => c.type === "dingtalk-dws" && c.enabled,
    );
  }

  private instanceFor(conversationKey: string) {
    const enabled = this.settings.channels.filter(
      (c) => c.type === "dingtalk-dws" && c.enabled,
    );
    if (!enabled.length) return null;
    const byAllowlist = enabled.find((c) => {
      const chats = ((c.config as DingtalkDwsConfig).chats ?? []) as string[];
      return chats.length > 0 && chats.includes(conversationKey);
    });
    return (
      byAllowlist ??
      enabled.find(
        (c) => ((c.config as DingtalkDwsConfig).chats ?? []).length === 0,
      ) ??
      enabled[0]!
    );
  }

  /** Normalize one flattened NDJSON event from `dws event +listen-im`. */
  receiveDwsEvent(
    config: DingtalkDwsConfig,
    event: Record<string, any>,
  ): IngressInput | { ignored: string } {
    const eventId = String(event.event_id ?? "");
    const conversationId = String(event.conversation_id ?? "");
    const senderId = String(event.sender_open_dingtalk_id ?? "");
    const messageId = String(event.message_id ?? "");
    const content = event.content;
    if (!eventId || !conversationId || !senderId || !messageId)
      throw new HttpError(400, "Incomplete DingTalk dws event");
    if (typeof content !== "string") return { ignored: "Not a text message" };
    // Everything the logged-in user sends comes back as an event (both
    // DingTalk-typed and CLI-sent messages); without this filter an empty
    // actors allowlist would turn their own words into agent requests.
    const selfId = config.selfOpenDingtalkId || this.learnedSelfId;
    if (selfId && senderId === selfId) return { ignored: "Self message" };
    if (this.store.deliveries.hasExternalMessageId(messageId)) {
      // The echo of a reply we sent — and proof of who "self" is.
      if (!config.selfOpenDingtalkId) this.learnedSelfId = senderId;
      return { ignored: "Outbound echo" };
    }
    const isGroup = this.isGroupConversation(config, event);
    const conversationKey = isGroup ? conversationId : senderId;
    if (
      (config.chats?.length ?? 0) > 0 &&
      !config.chats!.includes(conversationKey)
    )
      throw new HttpError(403, "Conversation is outside the allowlist");
    if (config.actors?.length && !config.actors.includes(senderId))
      throw new HttpError(403, "Actor is outside the allowlist");
    let text = content;
    if (isGroup)
      // @-mention deliveries keep the mention text in front of the prompt.
      text = text.replace(/^\s*@\S+\s*/, "");
    if (!text.trim()) return { ignored: "Empty message" };
    return {
      source: "dingtalk-dws",
      externalId: `dt:${eventId}`,
      actorId: senderId,
      threadId: `dingtalk-dws:${isGroup ? "group" : "p2p"}:${conversationKey}`,
      preview: text.trim().slice(0, 200),
      payload: {
        text: text.trim(),
        messageId,
        conversationId,
        senderOpenDingtalkId: senderId,
        sender: String(event.sender ?? ""),
        eventId,
        subscribeId: String(event.subscribe_id ?? ""),
      },
    };
  }

  /**
   * Live capture confirmed the event `type` carries the conversation class:
   * `user_im_message_receive_o2o_all` for direct chats, `_at`/`_group_all`
   * for groups. The config override wins, the listen kind is the fallback
   * when type is absent. Direct events reply to the sender, group events to
   * the conversation.
   */
  private isGroupConversation(
    config: DingtalkDwsConfig,
    event: Record<string, any>,
  ): boolean {
    if (config.conversationMode === "group") return true;
    if (config.conversationMode === "direct") return false;
    const type = String(event.type ?? "");
    if (type) return !type.includes("o2o");
    const kind = config.listen?.kind ?? "at-me";
    return kind === "all-group" || kind === "group";
  }

  async send(delivery: Delivery): Promise<{ externalMessageId: string }> {
    const match = /^dingtalk-dws:(group|p2p):([A-Za-z0-9_-]+)$/.exec(
      delivery.target,
    );
    if (!match)
      throw new HttpError(
        400,
        `Invalid dingtalk-dws target: ${delivery.target}`,
      );
    const conversationKey = match[2]!;
    const instance = this.instanceFor(conversationKey);
    if (!instance) throw new HttpError(503, "No enabled dingtalk-dws channel");
    const config = instance.config as DingtalkDwsConfig;
    if (
      (config.chats?.length ?? 0) > 0 &&
      !config.chats!.includes(conversationKey)
    )
      throw new HttpError(403, "Delivery target is outside the chat allowlist");
    const dws = resolveDwsPath(config);
    const targetFlags =
      match[1] === "group"
        ? ["--group", conversationKey]
        : ["--open-dingtalk-id", conversationKey];

    const parts: string[] = [];
    for (let rest = delivery.content; rest.length; ) {
      parts.push(rest.slice(0, CHUNK));
      rest = rest.slice(CHUNK);
    }
    let externalMessageId = "";
    for (const [index, text] of (parts.length ? parts : ["(empty)"]).entries()) {
      const { stdout, stderr } = await this.exec(dws, [
        "chat",
        "+messages-send",
        "--as",
        "user",
        ...targetFlags,
        "--text",
        text,
        "--idempotency-key",
        `${delivery.id}#${index}`,
        "--yes",
        "--format",
        "json",
      ]);
      let data: any = null;
      try {
        data = JSON.parse(stdout);
      } catch {
        /* fall through to the error below */
      }
      const openTaskId =
        data?.sendReceipt?.openTaskId ?? data?.result?.result?.openTaskId;
      if (data?.ok !== true || !openTaskId)
        throw new HttpError(
          502,
          `dws send failed: ${(stderr || stdout || "no output").slice(0, 200)}`,
        );
      // The send is task-based: the real message id arrives via the status
      // query. It must be the id inbound events carry, or the echo guard
      // (hasExternalMessageId) cannot match our own replies.
      externalMessageId = await this.resolveMessageId(dws, openTaskId, index);
    }
    return { externalMessageId };
  }

  /** Resolve an openTaskId to the delivered openMessageId (bounded retries:
   *  the async send may still be in flight right after the send returns). */
  private async resolveMessageId(
    dws: string,
    openTaskId: string,
    attemptIndex: number,
  ): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1000));
      const { stdout } = await this.exec(dws, [
        "chat",
        "+messages-query-send-status",
        "--open-task-id",
        openTaskId,
        "--format",
        "json",
      ]);
      try {
        const data = JSON.parse(stdout);
        const messageId = data?.messageRef?.openMessageId;
        if (messageId) return String(messageId);
      } catch {
        /* retry */
      }
    }
    // Delivery succeeded but the id stayed pending; degrade to the task id
    // so the delivery is still marked sent (echo matching is best-effort).
    return `${openTaskId}#t${attemptIndex}`;
  }

  async testCredentials(instanceId?: string) {
    const instance = instanceId
      ? this.settings.channel(instanceId)
      : this.settings.channels.find(
          (c) => c.type === "dingtalk-dws" && c.enabled,
        ) ??
        this.settings.channels.find((c) => c.type === "dingtalk-dws");
    // The check is stateless (is dws installed and logged in?) — probing a
    // not-yet-saved channel is fine with the default config.
    const config = (instance?.config ?? {}) as DingtalkDwsConfig;
    let data: any = null;
    try {
      const { stdout } = await this.exec(resolveDwsPath(config), [
        "event",
        "status",
        "--format",
        "json",
      ]);
      data = JSON.parse(stdout);
    } catch (error) {
      throw new HttpError(
        502,
        `dws unreachable: ${
          error instanceof Error ? error.message.slice(0, 160) : String(error)
        }`,
      );
    }
    // Any structured reply means the login state works; surface the bus
    // state without echoing raw payload fields.
    const state = data?.bus?.entry?.state;
    return {
      ok: true,
      detail: typeof state === "string" ? `dws ok · bus ${state}` : "dws responded",
    };
  }
}
