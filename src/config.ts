import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const DEFAULT_DATA_ROOT = "~/.opensuperagent";

export function defaultConfigDir(): string {
  return join(homedir(), ".opensuperagent");
}

/** Expand a leading `~` and make the path absolute relative to `base`. */
export function resolveDataRoot(p: string, base = process.cwd()): string {
  const expanded =
    p === "~"
      ? homedir()
      : p.startsWith("~/") || p.startsWith("~\\")
        ? join(homedir(), p.slice(2))
        : p;
  return resolve(base, expanded);
}

const SourceSchema = z.object({
  source: z.string(),
});

const BwrapConfigSchema = z.object({
  path: z.string().min(1).default("/usr/bin/bwrap"),
  min_version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .default("0.12.0"),
  runner: z.enum(["shell", "session"]).default("shell"),
  cgroup: z.boolean().default(false),
  memory_max: z
    .string()
    .regex(/^\d+[KMG]?$/)
    .default("512M"),
  cpu_quota_percent: z.number().positive().default(50),
  pids_max: z.number().int().positive().default(128),
  // Phase 1 always unshares the network. Allowing it is a later change.
  network: z.literal("deny").default("deny"),
  // How long the host waits for the Phase 2 child's hello.
  hello_timeout_sec: z.number().int().positive().default(10),
});

const ConfigSchema = z.object({
  instance: z
    .object({
      data_root: z.string().default(DEFAULT_DATA_ROOT),
      max_active_tasks: z.number().int().positive().default(2),
    })
    .prefault({}),
  models: z
    .object({
      router: z.string().default("router-profile"),
    })
    .prefault({}),
  router: z
    .object({
      instructions: z.string().default(""),
    })
    .default({ instructions: "" }),
  execution: z
    .object({
      exec_timeout_sec: z.number().int().positive().default(120),
      default_deadline_sec: z.number().int().positive().default(1800),
      // Omitted means inprocess. Zod only checks a non-empty string so a
      // backend registered later does not need a schema enum. There is no "auto".
      backend: z.string().min(1).optional(),
      // Parsed when present. The in-process backend does not read it; bwrap
      // reads it only after that id is selected.
      bwrap: BwrapConfigSchema.optional(),
    })
    .prefault({}),
  worker: z
    .object({
      // LLM calls a worker may make inside one Run before its tool results
      // degrade to an error message. A new Run (retry / continuation) resets
      // the counter. Raise it for deep-research style tasks.
      max_llm_calls: z.number().int().min(0).default(120),
      // Single tool result characters forwarded to the model context.
      // Larger output is truncated with a marker; full output stays in the
      // durable tool telemetry.
      tool_result_max_chars: z.number().int().min(200).default(8000),
    })
    .prefault({}),
  supervisor: z
    .object({
      max_turn_duration_sec: z.number().int().positive().default(1200),
      stall_after_sec: z.number().int().positive().default(1800),
      interval_sec: z.number().int().positive().default(60),
    })
    .prefault({}),
  console: z
    .object({
      listen: z.string().default("127.0.0.1:7420"),
      admin_token: z.string().optional(),
    })
    .prefault({}),
  sources: z.array(SourceSchema).default([{ source: "console" }]),
  schedules: z
    .array(
      z.object({
        id: z.string().min(1),
        cron: z.string().min(1),
        objective: z.string().min(1),
        enabled: z.boolean().default(true),
      }),
    )
    .default([]),
  agent: z
    .object({
      // Normalize the old default selector for existing config files.
      // Execution is always Pizza; other engine values are rejected.
      engine: z
        .preprocess(
          (value) => (value === "auto" ? "pizza" : value),
          z.literal("pizza"),
        )
        .default("pizza"),
    })
    .prefault({}),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

/**
 * Config file discovery: explicit path, then env, then ./config.yaml
 * (project-local), then <defaultConfigDir>/config.yaml, else built-in defaults.
 * An explicit or env-selected path must exist; never fall back from it.
 */
export function discoverConfigPath(configPath?: string): string | undefined {
  const explicit = configPath ?? process.env.OPENSUPERAGENT_CONFIG;
  if (explicit !== undefined) {
    if (!existsSync(explicit)) {
      throw new Error(
        `Config not found: ${explicit}. Copy config.example.yaml to config.yaml.`,
      );
    }
    return explicit;
  }

  const local = resolve(process.cwd(), "config.yaml");
  if (existsSync(local)) return local;
  const global = join(defaultConfigDir(), "config.yaml");
  if (existsSync(global)) return global;
  return undefined;
}

export function loadConfig(configPath?: string): AppConfig {
  const path = discoverConfigPath(configPath);
  const raw = path ? parseYaml(readFileSync(path, "utf8")) : undefined;
  const parsed = ConfigSchema.parse(raw ?? {});

  if (process.env.OPENSUPERAGENT_ADMIN_TOKEN) {
    parsed.console.admin_token = process.env.OPENSUPERAGENT_ADMIN_TOKEN;
  }
  if (process.env.OPENSUPERAGENT_DATA_ROOT) {
    parsed.instance.data_root = process.env.OPENSUPERAGENT_DATA_ROOT;
  }
  // Empty is unset: it must not wipe a backend written in the file.
  const executionBackend = process.env.OPENSUPERAGENT_EXECUTION_BACKEND;
  if (executionBackend && executionBackend.length > 0) {
    parsed.execution.backend = executionBackend;
  }

  // Relative data_root resolves against the config file's directory so a
  // config in ~/.opensuperagent never depends on the launch directory.
  parsed.instance.data_root = resolveDataRoot(
    parsed.instance.data_root,
    path ? dirname(path) : process.cwd(),
  );
  return parsed;
}

export function parseListen(listen: string): { host: string; port: number } {
  let host: string;
  let portStr: string;

  if (listen.startsWith("[")) {
    const closing = listen.indexOf("]");
    if (closing <= 1) throw new Error(`Invalid console.listen: ${listen}`);
    host = listen.slice(1, closing);
    const rest = listen.slice(closing + 1);
    if (!rest.startsWith(":") || rest.length === 1) {
      throw new Error(`Invalid console.listen: ${listen}`);
    }
    portStr = rest.slice(1);
  } else {
    const separator = listen.lastIndexOf(":");
    if (separator === -1) {
      host = "127.0.0.1";
      portStr = listen;
    } else {
      host = listen.slice(0, separator);
      portStr = listen.slice(separator + 1);
      if (host.includes(":")) throw new Error(`Invalid console.listen: ${listen}`);
    }
  }

  const port = Number(portStr);
  if (portStr === "" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid console.listen: ${listen}`);
  }
  return { host, port };
}
