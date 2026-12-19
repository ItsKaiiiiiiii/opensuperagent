import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { LlmConfig } from "../llm/types.js";

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((s) => {
    try {
      const u = new URL(s);
      return (
        ["https:", "http:"].includes(u.protocol) &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash
      );
    } catch {
      return false;
    }
  }, "Use an HTTP(S) URL without credentials, query or fragment")
  .transform((s) => s.replace(/\/+$/, ""));
const names = z.array(z.string().trim().min(1).max(200)).max(200);
export const ProviderSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/),
  name: z.string().trim().min(1).max(100),
  protocol: z
    .enum(["openai-compatible", "anthropic"])
    .default("openai-compatible"),
  baseUrl: httpUrl,
  apiKey: z.string().max(4096).default(""),
  models: names.default([]),
  maxTokens: z.number().int().min(64).max(262144).default(8192),
});
export type Provider = z.infer<typeof ProviderSchema>;
const selection = z.object({
  providerId: z.string(),
  model: z.string().trim().min(1).max(200),
});
export const RoutingSchema = z.object({
  router: selection.nullable(),
  worker: selection.nullable(),
  profiles: z.record(z.string(), selection).default({}),
});
export type ModelRouting = z.infer<typeof RoutingSchema>;
const GithubSchema = z.object({
  receiveMode: z.enum(["webhook", "polling"]).default("webhook"),
  enabled: z.boolean().default(false),
  apiBaseUrl: httpUrl.default("https://api.github.com"),
  token: z.string().max(4096).default(""),
  webhookSecret: z.string().max(4096).default(""),
  repos: names.default([]),
  actors: names.default([]),
  botLogin: z.string().max(200).default(""),
  mention: z.string().min(1).max(100).default("@opensuperagent"),
});
const FeishuSchema = z.object({
  enabled: z.boolean().default(false),
  receiveMode: z.enum(["websocket", "webhook"]).default("websocket"),
  apiBaseUrl: httpUrl.default("https://open.feishu.cn/open-apis"),
  appId: z.string().max(200).default(""),
  appSecret: z.string().max(4096).default(""),
  verificationToken: z.string().max(4096).default(""),
  encryptKey: z.string().max(4096).default(""),
  chats: names.default([]),
  actors: names.default([]),
  botOpenId: z.string().max(200).default(""),
});
const WebhookSchema = z.object({
  enabled: z.boolean().default(false),
  secret: z.string().max(4096).default(""),
  callbackUrl: z.union([httpUrl, z.literal("")]).default(""),
  outboundSecret: z.string().max(4096).default(""),
  actors: names.default([]),
});
const DiscordSchema = z.object({
  enabled: z.boolean().default(false),
  token: z.string().max(4096).default(""),
  /** Empty = answer in any guild channel the bot can see; restrict when set. */
  channels: names.default([]),
  /** Empty = accept everyone. */
  actors: names.default([]),
  /** When true the bot answers every message in allowed channels; otherwise
   *  only @mentions and DMs. */
  answerAll: z.boolean().default(false),
});
const TelegramSchema = z.object({
  enabled: z.boolean().default(false),
  token: z.string().max(4096).default(""),
  /** Chat id allowlist; empty = accept every chat. */
  chats: names.default([]),
  actors: names.default([]),
});
export const AdaptersSchema = z.object({
  github: GithubSchema.prefault({}),
  feishu: FeishuSchema.prefault({}),
  webhook: WebhookSchema.prefault({}),
  discord: DiscordSchema.prefault({}),
  telegram: TelegramSchema.prefault({}),
});

export const CHANNEL_TYPES = [
  "discord",
  "telegram",
  "dingtalk",
  "dingtalk-dws",
] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];
/**
 * Per-type channel credentials: `required` gates connection reconcile (an
 * instance without every required field stays idle); `secrets` are stripped
 * from snapshots and kept when a re-save submits them empty. The dws-backed
 * DingTalk channel rides the local dws login state, so it needs no stored
 * credentials at all.
 */
const channelCredentials: Record<
  ChannelType,
  { secrets: string[]; required: string[] }
> = {
  discord: { secrets: ["token"], required: ["token"] },
  telegram: { secrets: ["token"], required: ["token"] },
  dingtalk: { secrets: ["clientSecret"], required: ["clientId", "clientSecret"] },
  "dingtalk-dws": { secrets: [], required: [] },
};
export const channelSecrets = (type: string): string[] =>
  channelCredentials[type as ChannelType]?.secrets ?? ["token"];
export const channelRequired = (type: string): string[] =>
  channelCredentials[type as ChannelType]?.required ?? ["token"];
/**
 * One channel instance — multi-instance bots (discord/telegram/dingtalk).
 * `config` mirrors the per-type singleton shape (credentials + allowlists)
 * so the adapters stay type-driven.
 */
export const ChannelInstanceSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.enum(CHANNEL_TYPES),
  name: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  config: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.string().default(""),
});
export type ChannelInstance = z.infer<typeof ChannelInstanceSchema>;
export type AdaptersConfig = z.infer<typeof AdaptersSchema>;
const OwnerSchema = z.object({
  username: z.string().trim().min(1).max(60),
  /** scrypt hash as N:r:salt:hash hex; never leaves the server. */
  passwordHash: z.string(),
  createdAt: z.string(),
});
const SessionSchema = z.object({
  token: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
const SetupSchema = z.object({
  completed: z.boolean().default(false),
  skipped: z.array(z.string()).default([]),
});
const Schema = z.object({
  version: z.literal(1).default(1),
  revision: z.number().int().default(0),
  providers: z.array(ProviderSchema).default([]),
  routing: RoutingSchema.default({ router: null, worker: null, profiles: {} }),
  adapters: AdaptersSchema.prefault({}),
  channels: z.array(ChannelInstanceSchema).default([]),
  owner: OwnerSchema.nullable().default(null),
  sessions: z.array(SessionSchema).default([]),
  setup: SetupSchema.prefault({}),
});
type Settings = z.infer<typeof Schema>;
const secretFields = {
  github: ["token", "webhookSecret"],
  feishu: ["appSecret", "verificationToken", "encryptKey"],
  webhook: ["secret", "outboundSecret"],
  discord: ["token"],
  telegram: ["token"],
} as const;
export class SettingsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Secrets are never returned to the browser. Writes are synchronous, atomic and 0600. */
export class SettingsStore {
  private state: Settings;
  readonly file: string;
  constructor(dataRoot: string, legacy: LlmConfig | null = null) {
    this.file = join(dataRoot, "secrets", "runtime.json");
    const existed = existsSync(this.file);
    this.state = existed
      ? Schema.parse(JSON.parse(readFileSync(this.file, "utf8")))
      : Schema.parse({});
    // One-time import. After runtime.json exists, a later llm.json edit is ignored.
    if (!existed && legacy) {
      const provider = ProviderSchema.parse({
        id: legacy.provider.replace(/[^a-zA-Z0-9_-]/g, "-") || "legacy",
        name: legacy.provider,
        protocol: legacy.protocol ?? "openai-compatible",
        baseUrl: legacy.baseUrl,
        apiKey: legacy.apiKey,
        models: [...new Set([legacy.routerModel, legacy.workerModel])],
        maxTokens: legacy.maxTokens,
      });
      const next = structuredClone(this.state);
      next.providers = [provider];
      next.routing = {
        router: { providerId: provider.id, model: legacy.routerModel },
        worker: { providerId: provider.id, model: legacy.workerModel },
        profiles: {},
      };
      this.commit(next);
    } else if (existed) chmodSync(this.file, 0o600);
    this.migrateSingletonChannels();
  }

  /**
   * One-time migration: a configured discord/telegram singleton becomes a
   * channel instance of the same id so existing installs keep working.
   */
  private migrateSingletonChannels() {
    const next = structuredClone(this.state);
    let changed = false;
    for (const type of ["discord", "telegram"] as const) {
      const singleton = next.adapters[type];
      const already = next.channels.some((c) => c.type === type);
      if ((singleton.enabled || singleton.token) && !already) {
        next.channels.push({
          id: type,
          type,
          name: type === "discord" ? "Discord Bot" : "Telegram Bot",
          enabled: singleton.enabled,
          config: { ...singleton },
          createdAt: new Date().toISOString(),
        });
        changed = true;
      }
    }
    if (changed) this.commit(next);
  }

  get channels(): ChannelInstance[] {
    return structuredClone(this.state.channels);
  }

  channel(id: string): ChannelInstance | null {
    return structuredClone(this.state.channels.find((c) => c.id === id) ?? null);
  }

  saveChannel(input: {
    id?: string;
    type: ChannelType;
    name: string;
    enabled: boolean;
    config: Record<string, unknown>;
  }): ChannelInstance {
    if (!input.name.trim()) throw new SettingsError("Channel name is required");
    const next = structuredClone(this.state);
    const id = input.id ?? `ch_${randomBytes(6).toString("hex")}`;
    const index = next.channels.findIndex((c) => c.id === id);
    const existing = index >= 0 ? next.channels[index]! : null;
    if (existing && existing.type !== input.type)
      throw new SettingsError("Channel type cannot change");
    // Keep stored secrets when the form submits an empty secret field.
    const config = { ...input.config };
    if (existing)
      for (const key of channelSecrets(input.type))
        if (config[key] === "" || config[key] == null)
          config[key] = (existing.config as Record<string, unknown>)[key];
    const instance: ChannelInstance = {
      id,
      type: input.type,
      name: input.name.trim(),
      enabled: input.enabled,
      config,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    if (index >= 0) next.channels[index] = instance;
    else next.channels.push(instance);
    this.commit(next);
    return structuredClone(instance);
  }

  deleteChannel(id: string): void {
    const next = structuredClone(this.state);
    const before = next.channels.length;
    next.channels = next.channels.filter((c) => c.id !== id);
    if (next.channels.length === before) throw new SettingsError("Channel not found", 404);
    this.commit(next);
  }

  get adapters(): AdaptersConfig {
    return structuredClone(this.state.adapters);
  }
  get routing(): ModelRouting {
    return structuredClone(this.state.routing);
  }
  get ready(): boolean {
    return !!this.state.routing.router && !!this.state.routing.worker;
  }
  snapshot() {
    const adapters = structuredClone(this.state.adapters) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const [name, fields] of Object.entries(secretFields))
      for (const key of fields) {
        adapters[name]![`${key}Configured`] = !!adapters[name]![key];
        delete adapters[name]![key];
      }
    return {
      revision: this.state.revision,
      providers: this.state.providers.map(({ apiKey, ...provider }) => ({
        ...provider,
        apiKeyConfigured: !!apiKey,
      })),
      routing: this.routing,
      adapters,
      channels: this.state.channels.map((c) => {
        const secrets = channelSecrets(c.type);
        const config = Object.fromEntries(
          Object.entries(c.config as Record<string, unknown>).filter(
            ([key]) => !secrets.includes(key),
          ),
        ) as Record<string, unknown>;
        for (const key of secrets)
          config[`${key}Configured`] = !!(c.config as Record<string, unknown>)[key];
        return { ...structuredClone(c), config };
      }),
      owner: this.owner,
      setup: {
        completed: this.setupCompleted,
        skipped: this.setupSkipped,
      },
    };
  }
  provider(id: string): Provider {
    const p = this.state.providers.find((p) => p.id === id);
    if (!p) throw new SettingsError("Provider not found", 404);
    return structuredClone(p);
  }
  saveProvider(input: unknown) {
    const incoming = ProviderSchema.parse(input);
    const existing = this.state.providers.find((p) => p.id === incoming.id);
    const provider = {
      ...incoming,
      apiKey: incoming.apiKey || existing?.apiKey || "",
    };
    const next = structuredClone(this.state);
    next.providers = [
      ...next.providers.filter((p) => p.id !== provider.id),
      provider,
    ];
    this.commit(next);
    return this.snapshot();
  }
  removeProvider(id: string) {
    if (
      [
        this.state.routing.router,
        this.state.routing.worker,
        ...Object.values(this.state.routing.profiles),
      ].some((s) => s?.providerId === id)
    )
      throw new SettingsError("Provider is in use by a model route", 409);
    const next = structuredClone(this.state);
    next.providers = next.providers.filter((p) => p.id !== id);
    this.commit(next);
    return this.snapshot();
  }
  saveRouting(input: unknown) {
    const routing = RoutingSchema.parse(input);
    if (!!routing.router !== !!routing.worker)
      throw new SettingsError(
        "Configure both Router and default Worker models",
      );
    for (const s of [
      routing.router,
      routing.worker,
      ...Object.values(routing.profiles),
    ])
      if (s) this.provider(s.providerId);
    this.commit({ ...structuredClone(this.state), routing });
    return this.snapshot();
  }
  saveAdapter(name: string, input: unknown) {
    if (!["github", "feishu", "webhook"].includes(name))
      throw new SettingsError("Unknown adapter", 404);
    const patch = input as Record<string, unknown>;
    const current = this.state.adapters[name as keyof AdaptersConfig];
    const merged = { ...current, ...patch } as Record<string, unknown>;
    for (const key of secretFields[name as keyof typeof secretFields])
      if (patch[key] === "" || patch[key] == null)
        merged[key] = (current as Record<string, unknown>)[key];
    const adapters = AdaptersSchema.parse({
      ...this.state.adapters,
      [name]: merged,
    });
    const g = adapters.github,
      f = adapters.feishu,
      w = adapters.webhook;
    if (
      f.enabled &&
      f.receiveMode === "websocket" &&
      !/^cli_[0-9a-fA-F]{16}$/.test(f.appId)
    )
      throw new SettingsError(
        "Feishu SDK long connections require a self-built App ID (cli_ followed by 16 hex characters)",
      );
    if (
      g.enabled &&
      g.receiveMode === "polling" &&
      g.repos.some(
        (repo) =>
          !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
          repo.split("/").some((part) => part === "." || part === ".."),
      )
    )
      throw new SettingsError("GitHub repositories must use owner/repo names");
    if (
      g.enabled &&
      (!g.token ||
        !g.repos.length ||
        !g.actors.length ||
        (g.receiveMode === "webhook" && !g.webhookSecret))
    )
      throw new SettingsError(
        "GitHub requires a token and repository and actor allowlists. Webhook mode also requires a signing secret.",
      );
    if (
      f.enabled &&
      (!f.appId ||
        !f.appSecret ||
        !f.chats.length ||
        (f.receiveMode === "webhook" && !f.verificationToken))
    )
      throw new SettingsError(
        "Feishu requires app credentials and allowed chat IDs; Webhook mode also requires a verification token",
      );
    if (w.enabled && (!w.secret || !w.callbackUrl || !w.outboundSecret))
      throw new SettingsError(
        "Webhook requires inbound secret, callback URL and outbound secret",
      );
    this.commit({ ...structuredClone(this.state), adapters });
    return this.snapshot();
  }
  /** Resolve a model chosen on an agent version. The model must already be attached to the provider. */
  resolveSelection(selection: { providerId: string; model: string }): LlmConfig {
    const provider = this.provider(selection.providerId);
    if (!provider.models.includes(selection.model))
      throw new SettingsError(
        `Model ${selection.model} is not configured on provider ${provider.id}`,
      );
    return {
      provider: provider.id,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      routerModel: selection.model,
      workerModel: selection.model,
      maxTokens: provider.maxTokens,
    };
  }
  resolve(owner: "router" | "worker", profile?: string): LlmConfig {
    const route =
      owner === "router"
        ? this.state.routing.router
        : (profile && this.state.routing.profiles[profile]) ||
          this.state.routing.worker;
    if (!route) throw new SettingsError(`No model configured for ${owner}`);
    const provider = this.provider(route.providerId);
    return {
      provider: provider.id,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      routerModel: route.model,
      workerModel: route.model,
      maxTokens: provider.maxTokens,
    };
  }
  get owner(): { username: string; createdAt: string } | null {
    const owner = this.state.owner;
    return owner ? { username: owner.username, createdAt: owner.createdAt } : null;
  }

  /** True once the first-run wizard is done or bypassed for headless installs. */
  get setupCompleted(): boolean {
    return (
      this.state.setup.completed ||
      process.env.OPENSUPERAGENT_SETUP_SKIP === "1"
    );
  }

  get setupSkipped(): string[] {
    return [...this.state.setup.skipped];
  }

  createOwner(username: string, password: string) {
    if (this.state.owner)
      throw new SettingsError("Owner account already exists", 409);
    if (password.length < 8)
      throw new SettingsError("Password must be at least 8 characters");
    if (!/^[a-zA-Z0-9_.-]{1,60}$/.test(username))
      throw new SettingsError("Username must be alphanumeric, dash, dot or underscore");
    const salt = randomBytes(16).toString("hex");
    const hash = scryptSync(password, salt, 32).toString("hex");
    const next = structuredClone(this.state);
    next.owner = {
      username,
      passwordHash: `scrypt:${salt}:${hash}`,
      createdAt: new Date().toISOString(),
    };
    this.commit(next);
    return this.owner!;
  }

  /** Offline password reset for the CLI; owner must already exist. */
  resetPassword(password: string): void {
    if (!this.state.owner) throw new SettingsError("No owner account", 404);
    if (password.length < 8)
      throw new SettingsError("Password must be at least 8 characters");
    const salt = randomBytes(16).toString("hex");
    const hash = scryptSync(password, salt, 32).toString("hex");
    const next = structuredClone(this.state);
    next.owner = { ...next.owner!, passwordHash: `scrypt:${salt}:${hash}` };
    next.sessions = [];
    this.commit(next);
  }

  verifyOwner(username: string, password: string): boolean {
    const owner = this.state.owner;
    if (!owner || owner.username !== username) return false;
    const [, salt, hash] = owner.passwordHash.split(":");
    const candidate = scryptSync(password, salt!, 32);
    const expected = Buffer.from(hash!, "hex");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }

  createSession(ttlMs = 7 * 24 * 3600 * 1000): { token: string; expiresAt: string } {
    this.pruneSessions();
    const now = Date.now();
    const session = {
      token: randomBytes(32).toString("hex"),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
    const next = structuredClone(this.state);
    next.sessions.push(session);
    this.commit(next);
    return { token: session.token, expiresAt: session.expiresAt };
  }

  validSession(token: string): boolean {
    if (!token) return false;
    this.pruneSessions();
    return this.state.sessions.some(
      (session) => session.token === token && Date.parse(session.expiresAt) > Date.now(),
    );
  }

  revokeSession(token: string): void {
    const next = structuredClone(this.state);
    next.sessions = next.sessions.filter((session) => session.token !== token);
    this.commit(next);
  }

  private pruneSessions(): void {
    const alive = this.state.sessions.filter(
      (session) => Date.parse(session.expiresAt) > Date.now(),
    );
    if (alive.length !== this.state.sessions.length) {
      const next = structuredClone(this.state);
      next.sessions = alive;
      this.commit(next);
    }
  }

  skipSetup(step: string) {
    const next = structuredClone(this.state);
    if (!next.setup.skipped.includes(step)) next.setup.skipped.push(step);
    this.commit(next);
    return { completed: next.setup.completed, skipped: [...next.setup.skipped] };
  }

  completeSetup() {
    if (!this.state.owner)
      throw new SettingsError("Create the owner account first", 409);
    const next = structuredClone(this.state);
    next.setup.completed = true;
    this.commit(next);
    return { completed: true, skipped: [...next.setup.skipped] };
  }

  redact(message: string): string {
    let result = message;
    const secrets = [
      ...this.state.sessions.map((session) => session.token),
      ...this.state.channels.flatMap((c) =>
        channelSecrets(c.type).map(
          (key) => (c.config as Record<string, unknown>)[key] as string,
        ),
      ),
      ...this.state.providers.map((p) => p.apiKey),
      ...Object.entries(secretFields).flatMap(([name, keys]) =>
        keys.map(
          (key) =>
            (
              this.state.adapters[name as keyof AdaptersConfig] as Record<
                string,
                unknown
              >
            )[key] as string,
        ),
      ),
    ];
    for (const secret of secrets
      .filter(Boolean)
      .sort((a, b) => b.length - a.length))
      result = result.split(secret).join("[REDACTED]");
    return result;
  }
  private commit(next: Settings) {
    next.revision = this.state.revision + 1;
    const dir = dirname(this.file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const tmp = `${this.file}.${process.pid}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(next, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.file);
    chmodSync(this.file, 0o600);
    this.state = next;
  }
}
