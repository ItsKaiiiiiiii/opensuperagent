import { triggerText } from "../ingress/text.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { AppConfig } from "../config.js";
import type { SessionManager } from "../session/manager.js";
import { formatRouterBatch } from "./prompts.js";
import type { DeliveryService } from "../delivery/index.js";
import { rows } from "../storage/db.js";

/**
 * Router turn loop.
 * When idle + pending inbox → one Run with all pending inputs.
 * Tool side effects are performed by the session facade (Pizza).
 */
export class RouterLoop {
  private running = false;

  constructor(
    private readonly store: Store,
    private readonly sessions: SessionManager,
    private readonly config: AppConfig,
    private readonly paths: DataPaths | undefined,
    private readonly routerPrompt: () => string,
    private readonly delivery: DeliveryService,
  ) {}

  /**
   * Last few console turns (user inputs + router replies), oldest first.
   * Fed into the batch prompt so conversational follow-ups have context.
   */
  private recentConsoleConversation(limit = 12): { role: "user" | "assistant"; text: string }[] {
    const userRows = rows<{ preview: string; created_at: string }>(
      this.store.db
        .prepare(
          "SELECT preview, created_at FROM triggers WHERE source = 'console' ORDER BY created_at DESC, rowid DESC LIMIT ?",
        )
        .all(limit),
    ).map((r) => ({ role: "user" as const, text: r.preview, at: r.created_at }));
    const replyRows = rows<{ content: string; created_at: string }>(
      this.store.db
        .prepare(
          "SELECT content, created_at FROM deliveries WHERE channel = 'console' ORDER BY created_at DESC, rowid DESC LIMIT ?",
        )
        .all(limit),
    ).map((r) => ({ role: "assistant" as const, text: r.content, at: r.created_at }));
    return [...userRows, ...replyRows]
      .sort((a, b) => (a.at < b.at ? -1 : 1))
      .slice(-limit)
      .map(({ role, text }) => ({ role, text }));
  }

  async tick(): Promise<boolean> {
    if (this.running) return false;
    if (!this.sessions.isIdle("router")) return false;

    const pending = this.store.inbox.listPending("router");
    if (
      pending.length === 0 &&
      !this.store.runs.findActive(this.sessions.ensureSession("router").id)
    )
      return false;

    this.running = true;
    try {
      const handle = await this.sessions.open("router", {
        systemPrompt: this.routerPrompt(),
        model: this.config.models.router,
      });

      const batch = this.sessions.beginRun("router", (items) => {
        const enriched = items.map((i) => {
          const t = this.store.triggers.get(i.triggerId)!;
          return {
            triggerId: t.id,
            source: t.source,
            threadId: t.threadId,
            actorId: t.actorId,
            preview: this.paths ? triggerText(this.paths, t) : t.preview,
          };
        });
        return formatRouterBatch({
          openTasks: this.store.tasks.listOpen(),
          items: enriched,
          conversation: this.recentConsoleConversation(),
        });
      });
      if (!batch) return false;

      this.store.runs.transition(batch.run.id, "pending", "submitted");
      try {
        await handle.prompt(batch.promptText);
        this.store.inbox.markDone(batch.items.map((i) => i.id));
      } catch (error) {
        this.store.runs.transition(batch.run.id, "submitted", "failed");
        // Never lose a user message silently: the turn is finished as far as
        // the inbox is concerned, but each input gets a visible error reply
        // in its own conversation instead of vanishing.
        const reason = error instanceof Error ? error.message : String(error);
        for (const item of batch.items) {
          try {
            const trigger = this.store.triggers.get(item.triggerId);
            if (!trigger) continue;
            this.delivery.enqueue({
              channel: trigger.source === "console" ? "console" : trigger.source,
              target: trigger.threadId ?? trigger.id,
              content: `Router 处理这条消息时出错了：${reason.slice(0, 300)}。请稍后重试或重新发送。\nRouter failed while handling this message: ${reason.slice(0, 300)}. Please try again.`,
              idempotencyKey: `error:${item.triggerId}`,
            });
          } catch {
            /* best effort */
          }
        }
        this.store.inbox.markDone(batch.items.map((i) => i.id));
        throw error;
      } finally {
        if (this.store.runs.get(batch.run.id)?.status === "submitted") {
          this.store.runs.transition(batch.run.id, "submitted", "completed");
        }
      }
      return true;
    } finally {
      this.running = false;
    }
  }
}
