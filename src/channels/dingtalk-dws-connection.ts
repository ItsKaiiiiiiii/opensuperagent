import { spawn } from "node:child_process";
import type { SettingsStore } from "../settings/store.js";
import type {
  DingtalkDwsAdapter,
  DingtalkDwsConfig,
} from "./adapters/dingtalk-dws.js";
import { resolveDwsPath } from "./adapters/dingtalk-dws.js";
import type { IngressInput } from "../types.js";
import type { EventBus } from "../events/bus.js";
import { HttpError } from "./http.js";
import type { ChannelConnectionStatus } from "./telegram-connection.js";

/** Long-lived `dws event +listen-im` child process seam (stubbed in tests). */
export interface DwsProcess {
  readonly stdout: {
    on(event: "data", listener: (chunk: Buffer | string) => void): void;
  };
  readonly stderr: {
    on(event: "data", listener: (chunk: Buffer | string) => void): void;
  };
  once(event: "exit", listener: (code: number | null) => void): void;
  kill(signal?: NodeJS.Signals): void;
}
export type DwsProcessFactory = (file: string, args: string[]) => DwsProcess;

/**
 * One dws event listener per instance. stdout carries flattened NDJSON
 * events (persisted on arrival — the stream has no redelivery, so a failed
 * accept is journalled and lost), stderr carries the lifecycle: the
 * `[event] ready` line marks the subscription live. Exits restart with
 * bounded backoff; dws filters our own outgoing messages, so echo
 * suppression is mostly upstream.
 */
export class DingtalkDwsConnection {
  private proc: DwsProcess | null = null;
  private generation = 0;
  private running = false;
  private ready = false;
  private failures = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private lastError: string | null = null;
  private lastEventAt: string | null = null;
  private receivedEvents = 0;
  private ignoredEvents = 0;

  constructor(
    private readonly instanceId: string,
    private readonly settings: SettingsStore,
    private readonly adapter: DingtalkDwsAdapter,
    private readonly accept: (input: IngressInput) => void,
    private readonly events: EventBus,
    private readonly factory: DwsProcessFactory = (file, args) =>
      spawn(file, args, { stdio: ["ignore", "pipe", "pipe"] }),
  ) {}

  private config(): DingtalkDwsConfig | undefined {
    return this.settings.channel(this.instanceId)?.config as
      | DingtalkDwsConfig
      | undefined;
  }

  snapshot(): ChannelConnectionStatus {
    const instance = this.settings.channel(this.instanceId);
    return {
      enabled: !!instance?.enabled,
      state: !instance?.enabled
        ? "disabled"
        : this.ready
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
    if (this.proc) return;
    this.lastError = null;
    this.running = true;
    this.spawnListener(++this.generation);
  }

  async stop() {
    this.running = false;
    this.generation++;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const proc = this.proc;
    this.proc = null;
    this.ready = false;
    // Unbounded listeners shut down cleanly on SIGTERM per the dws contract.
    if (proc) {
      try {
        proc.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }

  reconnect() {
    void this.stop().then(() => this.start());
  }

  private listenerArgs(config: DingtalkDwsConfig): string[] {
    const kind = config.listen?.kind ?? "at-me";
    // +listen-im emits flattened NDJSON natively; -f ndjson is the output
    // format flag (--flatten belongs to the lower-level `event consume`).
    const args = [
      "event",
      "+listen-im",
      "--kind",
      kind,
      "--events",
      "message",
      "-f",
      "ndjson",
    ];
    const target = config.listen?.target?.trim();
    if (target) {
      if (kind === "group") args.push("--chat-query", target);
      else if (kind === "sender") args.push("--user-query", target);
    }
    return args;
  }

  private spawnListener(generation: number) {
    const config = this.config();
    if (!config) return;
    const current = () => this.generation === generation && this.running;
    const changed = (state: string) => {
      if (current())
        this.events.emit({
          scope: "system",
          kind: "connection",
          summary: `DingTalk dws listener ${state}`,
          payload: { channel: "dingtalk-dws", state },
        });
    };
    let proc: DwsProcess;
    try {
      proc = this.factory(resolveDwsPath(config), this.listenerArgs(config));
    } catch (error) {
      this.recordFailure(generation, error, "spawn");
      return;
    }
    this.proc = proc;
    this.ready = false;
    changed("connecting");
    const stdoutLines = new LineBuffer();
    const stderrLines = new LineBuffer();
    let stderrTail = "";
    proc.stdout.on("data", (chunk) => {
      if (!current()) return;
      for (const line of stdoutLines.push(chunk))
        this.handleEventLine(line);
    });
    proc.stderr.on("data", (chunk) => {
      if (!current()) return;
      for (const line of stderrLines.push(chunk)) {
        stderrTail = line.slice(-200);
        if (/\[event\] ready/.test(line)) {
          this.failures = 0;
          this.ready = true;
          this.lastError = null;
          changed("connected");
        }
      }
    });
    proc.once("exit", (code) => {
      if (this.proc === proc) this.proc = null;
      this.ready = false;
      if (!current()) return;
      this.recordFailure(
        generation,
        new Error(
          `dws listener exited (code ${code ?? "signal"})${
            stderrTail ? `: ${stderrTail}` : ""
          }`,
        ),
        "exit",
      );
    });
  }

  private recordFailure(
    generation: number,
    error: unknown,
    phase: "spawn" | "exit",
  ) {
    this.lastError =
      error instanceof Error ? error.message : String(error);
    this.events.emit({
      scope: "system",
      kind: "connection",
      summary: `DingTalk dws listener ${phase} failed: ${this.lastError.slice(0, 120)}`,
      payload: { channel: "dingtalk-dws", state: "failed" },
    });
    // Bounded restart backoff, reset once the subscription is ready again.
    const backoff = Math.min(30_000, 1000 * 2 ** Math.min(this.failures, 5));
    this.failures++;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.generation === generation && this.running)
        this.spawnListener(generation);
    }, backoff);
  }

  private handleEventLine(line: string) {
    let event: Record<string, any>;
    try {
      event = JSON.parse(line);
    } catch {
      return; // lifecycle noise or partial framing — events are NDJSON only
    }
    try {
      const input = this.adapter.receiveDwsEvent(this.config() ?? {}, event);
      if ("ignored" in input) {
        this.ignoredEvents++;
        return;
      }
      this.accept(input);
      this.receivedEvents++;
      this.lastEventAt = new Date().toISOString();
    } catch (error) {
      if (error instanceof HttpError && error.status < 500) {
        this.ignoredEvents++;
        return;
      }
      // No redelivery exists on this transport — journalled, not retried.
      this.events.emit({
        scope: "system",
        kind: "connection",
        summary: `DingTalk dws event dropped: ${
          error instanceof Error ? error.message.slice(0, 120) : String(error)
        }`,
        payload: { channel: "dingtalk-dws", state: "error" },
      });
    }
  }
}

/** Splits streamed output into complete newline-terminated lines. */
class LineBuffer {
  private pending = "";
  push(chunk: Buffer | string): string[] {
    this.pending += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const lines: string[] = [];
    let index: number;
    while ((index = this.pending.indexOf("\n")) >= 0) {
      const line = this.pending.slice(0, index).trim();
      if (line) lines.push(line);
      this.pending = this.pending.slice(index + 1);
    }
    return lines;
  }
}
