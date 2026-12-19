import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { join, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { App } from "../app.js";
import { parseListen } from "../config.js";
import { newId } from "../ids.js";
import { HttpError, readBody, parseBody } from "../channels/http.js";
import { CHANNEL_TYPES, SettingsError } from "../settings/store.js";
import { LlmClient } from "../llm/client.js";
import { z, ZodError } from "zod";
import { ConsoleView } from "./console-view.js";
import { importDefinitionFile, importSkillDir } from "../catalog/index.js";

type SseClient = { res: ServerResponse; id: string };

const WorkerDefinitionInput = z.object({
  description: z.string().trim().min(1).max(2_000),
  systemPrompt: z.string().trim().min(1).max(100_000),
  model: z.string().trim().min(1).max(100),
  tools: z
    .array(z.string().trim().min(1).max(80))
    .min(1)
    .max(40),
  skills: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
  cli: z.object({ allowShell: z.boolean() }).optional(),
  modelSelection: z
    .object({
      providerId: z.string().trim().min(1).max(60),
      model: z.string().trim().min(1).max(200),
    })
    .nullable()
    .optional(),
});

/** Validated custom worker definition; the id comes from the URL. */
function parseWorkerDefinition(id: string, input: unknown) {
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(id))
    throw new HttpError(400, "Worker id must be alphanumeric, dash or underscore");
  const parsed = WorkerDefinitionInput.parse(input);
  return {
    id,
    description: parsed.description,
    systemPrompt: parsed.systemPrompt,
    model: parsed.model,
    tools: parsed.tools,
    skills: parsed.skills,
    ...(parsed.cli ? { cli: parsed.cli } : {}),
    ...(parsed.modelSelection ? { modelSelection: parsed.modelSelection } : {}),
  };
}

function validateModelSelection(
  app: App,
  spec: { modelSelection?: { providerId: string; model: string } },
): void {
  const selection = spec.modelSelection;
  if (!selection) return;
  let provider: { models: string[] };
  try {
    provider = app.settings.provider(selection.providerId);
  } catch {
    throw new HttpError(404, `Unknown provider ${selection.providerId}`);
  }
  if (!provider.models.includes(selection.model))
    throw new HttpError(
      400,
      `Model ${selection.model} is not configured on ${selection.providerId}`,
    );
}


const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const __dirname = dirname(fileURLToPath(import.meta.url));

export class ApiServer {
  private readonly sseClients = new Set<SseClient>();
  private readonly loginFailures = new Map<string, { count: number; until: number }>();
  private server: ReturnType<typeof createServer> | null = null;
  private readonly webRoot: string;
  private unsub: (() => void) | null = null;

  constructor(private readonly app: App) {
    this.webRoot = resolveWebRoot();
  }

  get url(): string {
    const address = this.server?.address();
    if (!address || typeof address === "string")
      throw new Error("Server is not listening");
    return `http://${formatHttpHost(address.address)}:${address.port}`;
  }

  async start(): Promise<void> {
    const { host, port } = parseListen(this.app.config.console.listen);
    this.unsub = this.app.events.on((event) => {
      this.broadcast("journal", event);
      if (
        event.kind === "tool" ||
        event.kind === "ingress" ||
        event.kind === "stop"
      ) {
        this.broadcast("tasks", { at: event.createdAt });
      }
    });

    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, host, () => {
        const address = this.server!.address();
        const boundPort = address && typeof address !== "string" ? address.port : port;
        console.log(`[api] listening on http://${formatHttpHost(host)}:${boundPort}`);
        console.log(`[api] web root ${this.webRoot}`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    this.unsub?.();
    this.unsub = null;
    for (const c of this.sseClients) {
      c.res.end();
    }
    this.sseClients.clear();
    const server = this.server;
    this.server = null;
    if (server)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
  }

  broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.sseClients) {
      c.res.write(payload);
    }
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;

      if (
        req.method === "POST" &&
        /^\/hooks\/(github|feishu|webhook)$/.test(path)
      ) {
        const name = path.split("/")[2] as "github" | "feishu" | "webhook";
        const raw = await readBody(req);
        const normalized = this.app.adapters[name].receive(raw, req.headers);
        if ("challenge" in normalized || "ignored" in normalized)
          return json(res, 200, normalized);
        const accepted = this.app.submitExternal(normalized);
        // Persisted before ACK. Model calls and outbound HTTP never hold this response open.
        json(res, 200, {
          ok: true,
          triggerId: accepted.trigger.id,
          duplicate: accepted.duplicate,
          route: accepted.decision,
        });
        void this.app.pump();
        return;
      }

      // Static + health before auth so SPA assets load; API still authorized.
      if (req.method === "GET" && path === "/health") {
        return json(res, 200, {
          ok: true,
          tasks: this.app.store.tasks.countActive(),
          web: existsSync(join(this.webRoot, "index.html")),
        });
      }

      if (req.method === "GET" && !path.startsWith("/api/")) {
        return this.serveStatic(path, res);
      }

      // Public bootstrap endpoints: setup status, account creation and login
      // must be reachable before any session exists.
      if (req.method === "GET" && path === "/api/setup/status") {
        return json(res, 200, {
          completed: this.app.settings.setupCompleted,
          skipped: this.app.settings.setupSkipped,
          hasOwner: !!this.app.settings.owner,
          ready: this.app.settings.ready,
        });
      }
      if (req.method === "POST" && path === "/api/setup/account") {
        if (this.app.settings.owner)
          throw new HttpError(409, "Owner account already exists");
        const body = z
          .object({
            username: z.string().trim().min(1).max(60),
            password: z.string().min(8).max(200),
          })
          .parse(await readJson(req));
        this.app.settings.createOwner(body.username, body.password);
        const session = this.app.settings.createSession();
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: "Owner account created during first-run setup",
        });
        return json(res, 200, session);
      }
      if (req.method === "POST" && path === "/api/auth/login") {
        const ip = req.socket.remoteAddress ?? "unknown";
        const failures = this.loginFailures.get(ip) ?? { count: 0, until: 0 };
        if (failures.until > Date.now())
          throw new HttpError(429, "Too many attempts; try again later");
        const body = z
          .object({
            username: z.string().max(60),
            password: z.string().max(200),
          })
          .parse(await readJson(req));
        if (!this.app.settings.verifyOwner(body.username, body.password)) {
          const count = failures.count + 1;
          this.loginFailures.set(ip, {
            count,
            // 5+ failures back off exponentially, capped at 15 minutes.
            until:
              count >= 5
                ? Date.now() + Math.min(900_000, 1000 * 2 ** (count - 4))
                : 0,
          });
          throw new HttpError(401, "Invalid username or password");
        }
        this.loginFailures.delete(ip);
        const session = this.app.settings.createSession();
        return json(res, 200, session);
      }

      if (!this.authorize(req, res)) return;
      if (["POST", "PUT", "DELETE", "PATCH"].includes(req.method ?? "")) {
        const origin = req.headers.origin;
        if (origin && !isSameOrigin(origin, req.headers.host))
          throw new HttpError(403, "Cross-origin writes are not allowed");
        if (
          req.method !== "DELETE" &&
          !String(req.headers["content-type"]).startsWith("application/json")
        )
          throw new HttpError(415, "Use application/json");
      }
      if (req.method === "POST" && path === "/api/auth/logout") {
        const header = req.headers.authorization ?? "";
        const token = header.startsWith("Bearer ") ? header.slice(7) : "";
        this.app.settings.revokeSession(token);
        return json(res, 200, { ok: true });
      }
      if (req.method === "GET" && path === "/api/auth/me")
        return json(res, 200, { owner: this.app.settings.owner });
      if (req.method === "POST" && path === "/api/setup/skip") {
        const body = z.object({ step: z.string().trim().min(1).max(40) }).parse(await readJson(req));
        return json(res, 200, this.app.settings.skipSetup(body.step));
      }
      if (req.method === "POST" && path === "/api/setup/complete") {
        const result = this.app.settings.completeSetup();
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: "First-run setup completed",
        });
        return json(res, 200, result);
      }
      // Import selected seed definitions/skills into the catalog. The seed
      // ships with the package; missing seeds simply import nothing.
      if (req.method === "POST" && path === "/api/seed/catalog") {
        const body = z
          .object({
            definitions: z.array(z.string().max(60)).max(50).default([]),
            skills: z.array(z.string().max(80)).max(50).default([]),
          })
          .parse(await readJson(req));
        const result = importSeedSelection(body.definitions, body.skills, this.app);
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Seed catalog imported (${result.definitions.length} workers, ${result.skills.length} skills)`,
        });
        return json(res, 200, result);
      }
      if (req.method === "GET" && path === "/api/seed/catalog") {
        return json(res, 200, seedCatalog());
      }
      if (req.method === "GET" && path === "/api/settings")
        return json(res, 200, this.app.settings.snapshot());
      if (req.method === "PUT" && path === "/api/settings/providers") {
        const result = this.app.settings.saveProvider(await readJson(req));
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: "LLM provider configuration updated",
        });
        return json(res, 200, result);
      }
      if (
        req.method === "DELETE" &&
        /^\/api\/settings\/providers\/[^/]+$/.test(path)
      ) {
        const providerId = decodeURIComponent(path.split("/")[4]!);
        const usedBy = this.app.store.catalog
          .listActiveDefinitions()
          .find((d) => d.modelSelection?.providerId === providerId);
        if (usedBy)
          throw new SettingsError(
            `Provider is in use by worker ${usedBy.id}`,
            409,
          );
        return json(res, 200, this.app.settings.removeProvider(providerId));
      }
      if (req.method === "PUT" && path === "/api/settings/routing") {
        const result = this.app.settings.saveRouting(await readJson(req));
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: "Model routing updated; effective next Run",
        });
        return json(res, 200, result);
      }
      if (
        req.method === "PUT" &&
        /^\/api\/settings\/adapters\/(github|feishu|webhook)$/.test(path)
      ) {
        const name = path.split("/")[4]!;
        const result = this.app.settings.saveAdapter(name, await readJson(req));
        if (name === "github") this.app.githubPolling.reconcile();
        if (name === "feishu") this.app.feishuConnection.reconcile();
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `${name} adapter configuration updated`,
        });
        return json(res, 200, result);
      }
      if (
        req.method === "GET" &&
        path === "/api/settings/adapters/feishu/status"
      )
        return json(res, 200, this.app.feishuConnection.snapshot());
      // Multi-instance channels (discord/telegram): CRUD + status + probe.
      if (req.method === "GET" && path === "/api/channels") {
        return json(res, 200, {
          channels: this.app.settings.snapshot().channels,
          status: this.app.channelManager.status(),
        });
      }
      if (req.method === "PUT" && /^\/api\/channels\/[a-zA-Z0-9_-]+$/.test(path)) {
        const id = path.split("/")[3]!;
        const body = z
          .object({
            type: z.enum(CHANNEL_TYPES),
            name: z.string().trim().min(1).max(60),
            enabled: z.boolean().default(true),
            config: z.record(z.string(), z.unknown()).default({}),
          })
          .parse(await readJson(req));
        const instance = this.app.settings.saveChannel({ id, ...body });
        this.app.channelManager.reconcile();
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Channel ${instance.name} (${instance.type}) saved`,
        });
        return json(res, 200, this.app.settings.snapshot().channels.find((c) => c.id === id));
      }
      if (req.method === "POST" && path === "/api/channels") {
        const body = z
          .object({
            type: z.enum(CHANNEL_TYPES),
            name: z.string().trim().min(1).max(60),
            enabled: z.boolean().default(true),
            config: z.record(z.string(), z.unknown()).default({}),
          })
          .parse(await readJson(req));
        const instance = this.app.settings.saveChannel(body);
        this.app.channelManager.reconcile();
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Channel ${instance.name} (${instance.type}) created`,
        });
        return json(res, 200, this.app.settings.snapshot().channels.find((c) => c.id === instance.id));
      }
      if (req.method === "DELETE" && /^\/api\/channels\/[a-zA-Z0-9_-]+$/.test(path)) {
        const id = path.split("/")[3]!;
        this.app.settings.deleteChannel(id);
        this.app.channelManager.reconcile();
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Channel ${id} deleted`,
        });
        return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && /^\/api\/channels\/[a-zA-Z0-9_-]+\/(test|reconnect)$/.test(path)) {
        const [, , , id, action] = path.split("/");
        const started = Date.now();
        if (action === "reconnect") {
          await readJson(req);
          this.app.channelManager.reconnect(id!);
          return json(res, 200, this.app.channelManager.status()[id!] ?? {});
        }
        await readJson(req);
        const instance = this.app.settings.channel(id!);
        if (!instance) throw new HttpError(404, "Channel not found");
        const adapter =
          instance.type === "dingtalk-dws"
            ? this.app.adapters.dingtalkDws
            : this.app.adapters[instance.type];
        const result = await adapter.testCredentials(id);
        return json(res, 200, { ...result, latencyMs: Date.now() - started });
      }
      if (
        req.method === "POST" &&
        path === "/api/settings/adapters/feishu/reconnect"
      ) {
        await readJson(req);
        const config = this.app.settings.adapters.feishu;
        if (!config.enabled || config.receiveMode !== "websocket")
          throw new HttpError(409, "Enable Feishu WebSocket mode first");
        this.app.feishuConnection.reconnect();
        return json(res, 200, this.app.feishuConnection.snapshot());
      }
      if (
        req.method === "POST" &&
        /^\/api\/settings\/adapters\/(github|feishu)\/test$/.test(path)
      ) {
        await readJson(req);
        const name = path.split("/")[4] as "github" | "feishu";
        const started = Date.now();
        return json(res, 200, {
          ...(await this.app.adapters[name].testCredentials()),
          latencyMs: Date.now() - started,
        });
      }
      // Probe unsaved channel credentials (wizard-style test before save).
      if (req.method === "POST" && path === "/api/channels/probe") {
        const body = z
          .object({
            type: z.enum(CHANNEL_TYPES),
            token: z.string().max(4096).default(""),
            clientId: z.string().max(4096).default(""),
            clientSecret: z.string().max(4096).default(""),
          })
          .parse(await readJson(req));
        if (body.type === "dingtalk-dws") {
          // Stateless: is dws installed and logged in on this machine? Works
          // before the channel is saved.
          const started = Date.now();
          try {
            const result = await this.app.adapters.dingtalkDws.testCredentials();
            return json(res, 200, { ...result, latencyMs: Date.now() - started });
          } catch (error) {
            return json(res, 200, {
              ok: false,
              detail:
                error instanceof Error ? error.message.slice(0, 200) : String(error),
              latencyMs: Date.now() - started,
            });
          }
        }
        // Non-ASCII tokens crash the HTTP layer with a cryptic ByteString
        // error — reject them with something actionable instead.
        const secret = body.type === "dingtalk" ? body.clientSecret : body.token;
        if (!secret || !/^[\x20-\x7e]+$/.test(secret))
          throw new HttpError(400, "Credentials must be plain ASCII (no CJK or emoji characters)");
        const started = Date.now();
        if (body.type === "dingtalk") {
          // Only the credential check matters — the token itself is never
          // returned to the browser.
          const { channelFetch } = await import("../channels/proxy.js");
          const response = await channelFetch(
            "https://api.dingtalk.com/v1.0/oauth2/accessToken",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                appKey: body.clientId,
                appSecret: body.clientSecret,
              }),
              signal: AbortSignal.timeout(10_000),
            },
          );
          const data = (await response.json()) as {
            accessToken?: string;
            message?: string;
          };
          const ok = !!data.accessToken;
          return json(res, 200, {
            ok,
            detail: ok
              ? `robot ${body.clientId}`
              : data.message || `HTTP ${response.status}`,
            latencyMs: Date.now() - started,
          });
        }
        const url =
          body.type === "discord"
            ? "https://discord.com/api/v10/users/@me"
            : `https://api.telegram.org/bot${body.token}/getMe`;
        const { channelFetch } = await import("../channels/proxy.js");
        const response = await channelFetch(url, {
          headers:
            body.type === "discord"
              ? { Authorization: `Bot ${body.token}` }
              : {},
          signal: AbortSignal.timeout(10_000),
        });
        const data = (await response.json()) as {
          ok?: boolean;
          id?: string;
          username?: string;
          result?: { username?: string };
          description?: string;
          message?: string;
        };
        const ok = body.type === "discord" ? !!data.id : data.ok === true;
        const detail =
          data.username ?? data.result?.username ?? data.description ?? data.message ?? "";
        return json(res, 200, {
          ok,
          detail: ok ? `@${detail}` : detail || `HTTP ${response.status}`,
          latencyMs: Date.now() - started,
        });
      }
      // Probe a provider configuration without saving it first. The apiKey
      // is used for this call only and never stored here.
      if (req.method === "POST" && path === "/api/settings/probe") {
        const body = z
          .object({
            protocol: z.enum(["openai-compatible", "anthropic"]),
            baseUrl: z.string().trim().min(1).max(2000),
            apiKey: z.string().max(500).default(""),
            providerId: z.string().max(60).default(""),
            model: z.string().trim().max(200).default(""),
            action: z.enum(["models", "test"]).default("models"),
          })
          .parse(await readJson(req));
        // An empty key falls back to the stored key of that provider, so
        // editing a provider does not require re-entering the secret.
        let apiKey = body.apiKey;
        if (!apiKey && body.providerId) {
          try {
            apiKey = this.app.settings.provider(body.providerId).apiKey;
          } catch {
            apiKey = "";
          }
        }
        const client = new LlmClient({
          provider: body.providerId || "probe",
          protocol: body.protocol,
          baseUrl: body.baseUrl,
          apiKey,
        });
        if (body.action === "models")
          return json(res, 200, { models: await client.models() });
        if (!body.model) throw new HttpError(400, "Select a model to test");
        const started = Date.now();
        await client.test(body.model);
        return json(res, 200, {
          ok: true,
          latencyMs: Date.now() - started,
          model: body.model,
        });
      }

      if (
        req.method === "POST" &&
        /^\/api\/settings\/providers\/[^/]+\/(models|test)$/.test(path)
      ) {
        const provider = this.app.settings.provider(
          decodeURIComponent(path.split("/")[4]!),
        );
        const body = await readJson(req);
        const model = String(body.model ?? provider.models[0] ?? "");
        const client = new LlmClient({
          provider: provider.id,
          protocol: provider.protocol,
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
        });
        if (path.endsWith("/models"))
          return json(res, 200, { models: await client.models() });
        if (!model) throw new HttpError(400, "Select a model to test");
        const started = Date.now();
        await client.test(model);
        // Only connectivity and latency are returned. Provider output can echo credentials.
        return json(res, 200, {
          ok: true,
          latencyMs: Date.now() - started,
          model,
        });
      }

      if (
        req.method === "POST" &&
        /^\/api\/deliveries\/[^/]+\/resolve$/.test(path)
      ) {
        const id = path.split("/")[3]!;
        const body = await readJson(req);
        if (body.status !== "sent" && body.status !== "failed")
          throw new HttpError(400, "Confirm sent or failed");
        const changed = this.app.store.deliveries.markStatus(
          id,
          "unknown",
          body.status,
        );
        if (!changed)
          return json(res, 409, {
            error: "Only an unknown delivery can be confirmed",
          });
        this.app.events.emit({
          scope: "system",
          kind: "delivery_resolved",
          summary: `Delivery ${id} confirmed ${body.status}`,
          payload: { deliveryId: id, status: body.status },
        });
        void this.app.delivery.flushPending();
        return json(res, 200, { ok: true });
      }

      const view = new ConsoleView(this.app);
      if (req.method === "GET" && path === "/api/overview") {
        return json(res, 200, view.overview());
      }
      if (req.method === "GET" && path === "/api/console/chat") {
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return json(res, 200, view.chat(offset));
      }
      if (req.method === "GET" && /^\/api\/router\/runs\/run_[a-zA-Z0-9]+$/.test(path)) {
        const trace = view.routerRun(path.split("/")[4]!);
        return json(res, trace ? 200 : 404, trace ?? { error: "not found" });
      }
      if (req.method === "GET" && path === "/api/messages") {
        const offset = Number(url.searchParams.get("offset") ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) {
          return json(res, 400, {
            error: "offset must be a non-negative integer",
          });
        }
        return json(
          res,
          200,
          view.messages(url.searchParams.get("source") || undefined, offset),
        );
      }
      if (req.method === "GET" && path.match(/^\/api\/tasks\/[^/]+\/flow$/)) {
        const flow = view.taskFlow(path.split("/")[3]!);
        return json(res, flow ? 200 : 404, flow ?? { error: "not found" });
      }
      if (req.method === "GET" && path.match(/^\/api\/skills\/[^/]+$/)) {
        const name = decodeURIComponent(path.split("/")[3]!);
        const skill = this.app.store.catalog
          .listSkills()
          .find((s) => s.name === name);
        if (!skill) return json(res, 404, { error: "not found" });
        return json(res, 200, {
          ...skill,
          files: this.app.store.catalog.getSkillFiles(name).map((f) => ({
            path: f.path,
            content: f.content.subarray(0, 262144).toString("utf8"),
            truncated: f.content.length > 262144,
          })),
        });
      }

      if (req.method === "PUT" && /^\/api\/skills\/[^/]+$/.test(path)) {
        const name = decodeURIComponent(path.split("/")[3]!);
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(name))
          throw new HttpError(400, "Skill name must be alphanumeric, dash or underscore");
        const body = z
          .object({
            description: z.string().trim().min(1).max(2_000),
            body: z.string().max(200_000).default(""),
          })
          .parse(await readJson(req));
        const existing = this.app.store.catalog.getSkillFiles(name);
        const skillMd =
          `---\nname: ${name}\ndescription: ${body.description}\n---\n\n` +
          body.body.replace(/^\n+/, "");
        const files = [
          { path: "SKILL.md", content: Buffer.from(skillMd, "utf8"), mode: 0o644 },
          // Other files of an existing skill are preserved untouched.
          ...existing.filter((f) => f.path !== "SKILL.md"),
        ];
        this.app.store.catalog.upsertSkill(name, body.description);
        this.app.store.catalog.replaceSkillFiles(name, files);
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Skill ${name} saved`,
        });
        return json(res, 200, { skills: this.app.store.catalog.listSkills() });
      }

      if (req.method === "DELETE" && /^\/api\/skills\/[^/]+$/.test(path)) {
        const name = decodeURIComponent(path.split("/")[3]!);
        const skill = this.app.store.catalog
          .listSkills()
          .find((item) => item.name === name);
        if (!skill) return json(res, 404, { error: "not found" });
        this.app.store.catalog.deleteSkill(name);
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Skill ${name} deleted`,
        });
        return json(res, 200, { skills: this.app.store.catalog.listSkills() });
      }

      if (req.method === "GET" && path === "/api/tasks") {
        const status = url.searchParams.get("status") ?? undefined;
        const tasks = status
          ? this.app.store.tasks.list({ status: status as never })
          : this.app.store.tasks.list();
        return json(res, 200, { tasks });
      }

      if (req.method === "GET" && path.match(/^\/api\/tasks\/[^/]+$/)) {
        const id = path.split("/")[3]!;
        const task = this.app.store.tasks.get(id);
        if (!task) return json(res, 404, { error: "not found" });
        const inbox = this.app.store.inbox.listPending(id);
        const op = this.app.store.operations.findActiveForTask(id);
        const journal = this.app.events.list(id, 200);
        const origin = this.app.store.triggers.get(task.originTriggerId);
        return json(res, 200, { task, inbox, operation: op, journal, origin });
      }

      if (req.method === "POST" && path === "/api/tasks") {
        const body = await readJson(req);
        const text = String(body.text ?? body.objective ?? "");
        if (!text) return json(res, 400, { error: "text required" });
        const result = this.app.submitConsole({ text });
        void this.app.pump();
        return json(res, 201, result);
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/messages$/)
      ) {
        const taskId = path.split("/")[3]!;
        const body = await readJson(req);
        const text = String(body.text ?? "");
        if (!text) return json(res, 400, { error: "text required" });
        const result = this.app.submitConsole({
          text,
          taskId,
          steer: !!body.steer,
        });
        void this.app.pump();
        return json(res, 201, result);
      }

      if (req.method === "POST" && path.match(/^\/api\/tasks\/[^/]+\/stop$/)) {
        const taskId = path.split("/")[3]!;
        const result = this.app.submitConsole({
          text: `/stop ${taskId}`,
          stopTaskId: taskId,
        });
        void this.app.pump();
        return json(res, 200, result);
      }

      if (req.method === "GET" && path === "/api/router") {
        const items = this.app.store.inbox.listPending("router");
        const journal = this.app.events.list("router", 100);
        return json(res, 200, { items, journal });
      }

      if (req.method === "POST" && path === "/api/router/messages") {
        const body = await readJson(req);
        const text = String(body.text ?? "");
        if (!text) return json(res, 400, { error: "text required" });
        const result = this.app.submitConsole({
          text,
          threadId: "console:router",
        });
        void this.app.pump();
        return json(res, 201, result);
      }

      if (req.method === "GET" && path === "/api/definitions") {
        return json(res, 200, {
          definitions: this.app.store.catalog.listActiveDefinitions(),
        });
      }

      if (
        req.method === "PUT" &&
        /^\/api\/definitions\/[^/]+$/.test(path)
      ) {
        const id = decodeURIComponent(path.split("/")[3]!);
        const spec = parseWorkerDefinition(id, await readJson(req));
        validateModelSelection(this.app, spec);
        this.app.store.catalog.upsertDefinition(spec);
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Worker definition ${id} saved`,
        });
        return json(res, 200, { definitions: this.app.store.catalog.listActiveDefinitions() });
      }

      if (
        req.method === "DELETE" &&
        /^\/api\/definitions\/[^/]+$/.test(path)
      ) {
        const id = decodeURIComponent(path.split("/")[3]!);
        const open = this.app.store.tasks
          .listOpen()
          .find((task) => task.definition.id === id);
        if (open)
          throw new HttpError(409, `Worker ${id} still has open tasks`);
        const existing = this.app.store.catalog.getDefinition(id);
        if (!existing) return json(res, 404, { error: "not found" });
        this.app.store.catalog.setActive(id, false);
        this.app.events.emit({
          scope: "system",
          kind: "settings",
          summary: `Worker definition ${id} deactivated`,
        });
        return json(res, 200, { definitions: this.app.store.catalog.listActiveDefinitions() });
      }

      if (req.method === "GET" && path === "/api/skills") {
        return json(res, 200, { skills: this.app.store.catalog.listSkills() });
      }

      if (req.method === "GET" && path === "/api/deliveries") {
        const channel = url.searchParams.get("channel") ?? "console";
        const target = url.searchParams.get("target");
        if (target) {
          return json(res, 200, {
            deliveries: this.app.store.deliveries.listByTarget(channel, target),
          });
        }
        return json(res, 200, {
          deliveries: this.app.store.deliveries.listPending(),
        });
      }

      if (req.method === "GET" && path === "/api/journal") {
        const scope = url.searchParams.get("scope") ?? undefined;
        return json(res, 200, {
          events: this.app.events.list(scope, 200),
        });
      }

      if (req.method === "GET" && path === "/api/pending") {
        return json(res, 200, {
          operations: this.app.store.operations.listUnknown(),
          deliveries: this.app.store.db
            .prepare("SELECT * FROM deliveries WHERE status = 'unknown'")
            .all(),
        });
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/operations\/[^/]+\/confirm$/)
      ) {
        const id = path.split("/")[3]!;
        const body = await readJson(req);
        const status = body.status === "succeeded" ? "succeeded" : "failed";
        const ok = this.app.store.operations.finish(
          id,
          ["unknown"],
          status,
          body.exitCode == null ? null : Number(body.exitCode),
        );
        return json(res, ok ? 200 : 409, { ok });
      }

      if (req.method === "GET" && path === "/api/system") {
        let version = "dev";
        try {
          const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
          version = (JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }).version ?? "dev";
        } catch {
          /* packaged installs may relocate package.json */
        }
        return json(res, 200, {
          version,
          repository: "https://github.com/thefullgc/opensuperagent",
          dataRoot: this.app.paths.root,
          listen: this.app.config.console.listen,
          maxActiveTasks: this.app.config.instance.max_active_tasks,
          activeTasks: this.app.store.tasks.countActive(),
          openTasks: this.app.store.tasks.listOpen().length,
          unknownOps: this.app.store.operations.listUnknown().length,
          pendingDeliveries: this.app.store.deliveries.listPending().length,
          definitions: this.app.store.catalog.listActiveDefinitions().length,
          skills: this.app.store.catalog.listSkills().length,
          agent: this.app.agentMode,
          engine: this.app.engineMode,
        });
      }

      if (req.method === "GET" && path === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const client = { res, id: newId("sse") };
        this.sseClients.add(client);
        res.write(
          `event: ready\ndata: ${JSON.stringify({ id: client.id })}\n\n`,
        );
        req.on("close", () => this.sseClients.delete(client));
        return;
      }

      json(res, 404, { error: "not found" });
    } catch (err) {
      const status =
        err instanceof HttpError || err instanceof SettingsError
          ? err.status
          : err instanceof ZodError || err instanceof SyntaxError
            ? 400
            : 500;
      const raw =
        err instanceof ZodError
          ? err.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")
          : err instanceof Error
            ? err.message
            : String(err);
      const message = this.app.settings.redact(raw);
      if (status >= 500) console.error("[api]", message);
      if (!res.headersSent) json(res, status, { error: message });
    }
  }

  private serveStatic(urlPath: string, res: ServerResponse): void {
    const safe = urlPath === "/" ? "/index.html" : urlPath;
    const filePath = resolve(this.webRoot, "." + safe);
    if (!filePath.startsWith(this.webRoot)) {
      json(res, 403, { error: "forbidden" });
      return;
    }

    let target = filePath;
    if (!existsSync(target) || statSync(target).isDirectory()) {
      // SPA fallback
      target = join(this.webRoot, "index.html");
    }
    if (!existsSync(target)) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(
        "Web console not built. Run: npm run build:web\nAPI is available under /api/*",
      );
      return;
    }

    const ext = extname(target);
    const body = readFileSync(target);
    res.writeHead(200, {
      "Content-Type": MIME[ext] ?? "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
    });
    res.end(body);
  }

  private authorize(req: IncomingMessage, res: ServerResponse): boolean {
    const host = req.socket.localAddress ?? "";
    const isLoopback =
      host === "127.0.0.1" || host === "::1" || host === "::ffff:127.0.0.1";
    const adminToken = this.app.config.console.admin_token;
    const header = req.headers.authorization ?? "";
    let got = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!got && req.url) {
      // EventSource cannot send headers; the SSE stream accepts the token
      // as a query parameter instead. Everything else stays header-only.
      const path = req.url.split("?")[0]!;
      if (path === "/api/events")
        got = new URL(req.url, "http://localhost").searchParams.get("token") ?? "";
    }
    // Owner sessions are the primary credential after first-run setup.
    if (got && this.app.settings.validSession(got)) return true;
    // The legacy admin token stays as a headless/automation escape hatch.
    if (adminToken && got === adminToken) return true;
    const hasOwner = !!this.app.settings.owner;
    if (!hasOwner) {
      // Bootstrap window before the wizard creates the account: keep the
      // original loopback convenience so the wizard is reachable locally.
      if (isLoopback && !adminToken) return true;
      if (!adminToken) {
        json(res, 403, { error: "admin token required for non-loopback" });
        return false;
      }
      json(res, 401, { error: "unauthorized" });
      return false;
    }
    // Once the owner exists, login is required everywhere — loopback included.
    json(res, 401, { error: "unauthorized" });
    return false;
  }
}

function isSameOrigin(origin: string, host: string | undefined): boolean {
  if (origin === "null") return false;
  try {
    return new URL(origin).host.toLowerCase() === host?.toLowerCase();
  } catch {
    return false;
  }
}

function formatHttpHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

function resolveWebRoot(): string {
  const candidates = [
    resolve(__dirname, "../../web/dist"),
    resolve(__dirname, "../web/dist"),
    resolve(process.cwd(), "web/dist"),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "index.html"))) return c;
  }
  return candidates[0]!;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

async function readJson(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  return raw.length ? parseBody(raw) : {};
}

const SEED_ROOT = resolve(__dirname, "..", "..", "seed");

/** Catalog of importable seed entries, for the setup wizard. */
function seedCatalog(): {
  definitions: { id: string; description: string; skills: string[] }[];
  skills: { name: string; description: string }[];
} {
  const definitions: { id: string; description: string; skills: string[] }[] = [];
  const skills: { name: string; description: string }[] = [];
  try {
    for (const file of readdirSync(join(SEED_ROOT, "definitions"))) {
      if (!file.endsWith(".json")) continue;
      try {
        const spec = JSON.parse(
          readFileSync(join(SEED_ROOT, "definitions", file), "utf8"),
        ) as { id?: string; description?: string; skills?: string[] };
        if (spec.id)
          definitions.push({
            id: spec.id,
            description: spec.description ?? "",
            skills: Array.isArray(spec.skills) ? spec.skills : [],
          });
      } catch {
        /* skip broken seeds */
      }
    }
  } catch {
    /* no seed shipped */
  }
  try {
    for (const name of readdirSync(join(SEED_ROOT, "skills"))) {
      const dir = join(SEED_ROOT, "skills", name);
      if (!statSync(dir).isDirectory()) continue;
      let description = "";
      try {
        const raw = readFileSync(join(dir, "SKILL.md"), "utf8");
        description = raw.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? "";
      } catch {
        /* no SKILL.md */
      }
      skills.push({ name, description });
    }
  } catch {
    /* no seed shipped */
  }
  definitions.sort((a, b) => a.id.localeCompare(b.id));
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { definitions, skills };
}

function importSeedSelection(
  definitionIds: string[],
  skillNames: string[],
  app: App,
): { definitions: string[]; skills: string[] } {
  const available = seedCatalog();
  const definitions: string[] = [];
  const skills: string[] = [];
  for (const id of definitionIds) {
    if (!available.definitions.some((d) => d.id === id)) continue;
    try {
      importDefinitionFile(app.store, join(SEED_ROOT, "definitions", `${id}.json`));
      definitions.push(id);
    } catch {
      // A broken seed file must not fail the whole wizard.
    }
  }
  for (const name of skillNames) {
    if (!available.skills.some((sk) => sk.name === name)) continue;
    try {
      importSkillDir(app.store, join(SEED_ROOT, "skills", name));
      skills.push(name);
    } catch {
      // same
    }
  }
  return { definitions, skills };
}
