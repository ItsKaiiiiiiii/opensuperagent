import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLlmConfig } from "../src/llm/index.js";
import { SettingsStore } from "../src/settings/store.js";
import { temporaryApp, httpServer, jsonBody } from "./helpers/harness.js";

describe("runtime model configuration", () => {
  it("tests saved adapter credentials while disabled, refreshes rotated credentials and reports safe platform codes", async () => {
    const appIds: string[] = [];
    const remote = await httpServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.includes("tenant_access_token")) {
        const body = await jsonBody(req);
        appIds.push(body.app_id);
        res.end(
          JSON.stringify(
            body.app_id === "denied"
              ? {
                  code: 21001,
                  msg: "Do not disclose sensitive-platform-detail",
                }
              : {
                  code: 0,
                  tenant_access_token: `secret-token-${body.app_id}`,
                  expire: 7200,
                },
          ),
        );
      } else if (req.url?.includes("/chats")) {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ chat_id: "oc_test", name: "Integration test" }],
              has_more: false,
            },
          }),
        );
      } else res.end(JSON.stringify({ full_name: "owner/test" }));
    });
    const h = temporaryApp();
    await h.api.start();
    const probe = (name: string) =>
      fetch(`${h.api.url}/api/settings/adapters/${name}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    try {
      h.app.settings.saveAdapter("github", {
        token: "github-secret",
        repos: ["owner/test"],
        apiBaseUrl: remote.url,
      });
      assert.equal((await probe("github")).status, 200);
      for (const appId of ["one", "two", "denied"]) {
        h.app.settings.saveAdapter("feishu", {
          appId,
          appSecret: "feishu-secret",
          apiBaseUrl: remote.url,
        });
        const response = await probe("feishu");
        const text = await response.text();
        assert.ok(
          !/secret-token|feishu-secret|sensitive-platform-detail/.test(text),
        );
        if (appId === "denied") {
          assert.equal(response.status, 400);
          assert.ok(text.includes("21001"));
        } else {
          assert.equal(response.status, 200);
          assert.deepEqual(JSON.parse(text).chats, [
            { id: "oc_test", name: "Integration test" },
          ]);
          await probe("feishu");
        }
      }
      assert.deepEqual(appIds, ["one", "two", "denied"]);
    } finally {
      await h.close();
      await remote.close();
    }
  });
  it("saves keys atomically without disclosing them, preserves blank keys, validates references and reloads routes", async () => {
    const h = temporaryApp();
    await h.api.start();
    const request = (path: string, body?: unknown, method = "PUT") =>
      fetch(h.api.url + path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    try {
      const provider = {
        id: "local",
        name: "Local gateway",
        protocol: "openai-compatible",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "sensitive-provider-key",
        models: ["local-small", "local-large"],
        maxTokens: 512,
      };
      const saved = await request("/api/settings/providers", provider);
      assert.equal(saved.status, 200);
      const view = await saved.text();
      assert.ok(!view.includes(provider.apiKey));
      assert.ok(view.includes("apiKeyConfigured"));
      assert.equal(statSync(h.app.settings.file).mode & 0o777, 0o600);
      assert.equal(statSync(h.dir + "/secrets").mode & 0o777, 0o700);
      await request("/api/settings/providers", {
        ...provider,
        apiKey: "",
        name: "Updated",
      });
      assert.equal(h.app.settings.provider("local").apiKey, provider.apiKey);
      const routing = {
        router: { providerId: "local", model: "local-small" },
        worker: { providerId: "local", model: "local-large" },
        profiles: {
          "worker-fast": { providerId: "local", model: "local-small" },
        },
      };
      assert.equal(
        (await request("/api/settings/routing", routing)).status,
        200,
      );
      const blocked = await request(
        "/api/settings/providers/local",
        undefined,
        "DELETE",
      );
      assert.equal(blocked.status, 409);
      assert.equal(
        ((await blocked.json()) as { error: string }).error,
        "Provider is in use by a model route",
      );
      const reloaded = new SettingsStore(h.dir);
      assert.equal(
        reloaded.resolve("worker", "worker-fast").workerModel,
        "local-small",
      );
      assert.equal(
        reloaded.resolve("worker", "unknown").workerModel,
        "local-large",
      );
      const invalid = await request("/api/settings/providers", {
        ...provider,
        baseUrl: "file:///etc/passwd",
      });
      assert.equal(invalid.status, 400);
      const badOrigin = await fetch(h.api.url + "/api/settings/providers", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://untrusted.example",
        },
        body: JSON.stringify(provider),
      });
      assert.equal(badOrigin.status, 403);
      await badOrigin.text();
      const malformedOrigin = await fetch(h.api.url + "/api/settings/providers", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "not-a-url",
        },
        body: JSON.stringify(provider),
      });
      assert.equal(malformedOrigin.status, 403);
      await malformedOrigin.text();
      h.app.config.console.admin_token = "admin-test";
      assert.equal((await fetch(h.api.url + "/api/settings")).status, 401);
      const authorized = await fetch(h.api.url + "/api/settings", {
        headers: { Authorization: "Bearer admin-test" },
      });
      assert.equal(authorized.status, 200);
      assert.ok(!(await authorized.text()).includes(provider.apiKey));
      assert.ok(
        readFileSync(h.app.settings.file, "utf8").includes(provider.apiKey),
      );
    } finally {
      await h.close();
    }
  });
  it("discovers models and performs real HTTP model tests for both supported protocols", async () => {
    const requests: any[] = [];
    const remote = await httpServer(async (req, res) => {
      const body = await jsonBody(req);
      requests.push({
        path: req.url,
        body,
        authorization: req.headers.authorization,
        key: req.headers["x-api-key"],
      });
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          req.url === "/v1/models"
            ? { data: [{ id: "model-a" }, { id: "model-b" }] }
            : req.url === "/v1/messages"
              ? {
                  content: [{ type: "text", text: "OK" }],
                  stop_reason: "end_turn",
                  usage: { input_tokens: 2, output_tokens: 1 },
                }
              : {
                  choices: [
                    {
                      message: { role: "assistant", content: "OK" },
                      finish_reason: "stop",
                    },
                  ],
                },
        ),
      );
    });
    const h = temporaryApp();
    await h.api.start();
    try {
      for (const protocol of ["openai-compatible", "anthropic"] as const) {
        h.app.settings.saveProvider({
          id: protocol,
          name: protocol,
          protocol,
          baseUrl: remote.url + "/v1",
          apiKey: "model-secret",
          models: ["model-a"],
        });
        for (const action of ["models", "test"]) {
          const response = await fetch(
            `${h.api.url}/api/settings/providers/${protocol}/${action}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model: "model-a" }),
            },
          );
          assert.equal(response.status, 200);
          const result = (await response.json()) as any;
          if (action === "models")
            assert.deepEqual(result.models, ["model-a", "model-b"]);
          else assert.equal(result.ok, true);
        }
      }
      assert.equal(
        requests.find((r) => r.path === "/v1/messages").key,
        "model-secret",
      );
      assert.equal(
        requests.find((r) => r.path === "/v1/chat/completions").authorization,
        "Bearer model-secret",
      );
    } finally {
      await h.close();
      await remote.close();
    }
  });

  it("migrates llm.json into runtime secrets once and keeps the key out of snapshots", () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-providers-"));
    try {
      mkdirSync(join(dir, "secrets"), { recursive: true, mode: 0o700 });
      const legacyFile = join(dir, "secrets", "llm.json");
      writeFileSync(
        legacyFile,
        JSON.stringify({
          provider: "deepseek",
          baseUrl: "https://api.deepseek.com",
          api_key: "legacy-secret-key",
          routerModel: "deepseek-chat",
          workerModel: "deepseek-reasoner",
          maxTokens: 4096,
        }),
      );
      const legacy = loadLlmConfig(dir, dir);
      assert.ok(legacy);
      const store = new SettingsStore(dir, legacy);
      const snapshot = JSON.stringify(store.snapshot());
      assert.equal(snapshot.includes("legacy-secret-key"), false);
      assert.equal(store.provider("deepseek").apiKey, "legacy-secret-key");
      assert.deepEqual(store.provider("deepseek").models, [
        "deepseek-chat",
        "deepseek-reasoner",
      ]);
      assert.equal(store.resolve("router").routerModel, "deepseek-chat");
      assert.equal(store.resolve("worker").workerModel, "deepseek-reasoner");
      assert.equal(statSync(store.file).mode & 0o777, 0o600);
      assert.equal(statSync(join(dir, "secrets")).mode & 0o777, 0o700);
      assert.equal(
        readFileSync(store.file, "utf8").includes("legacy-secret-key"),
        true,
      );
      writeFileSync(
        legacyFile,
        JSON.stringify({
          provider: "deepseek",
          baseUrl: "https://api.deepseek.com",
          apiKey: "rotated-secret-key",
          routerModel: "other-model",
          workerModel: "other-worker",
        }),
      );
      const again = new SettingsStore(dir, loadLlmConfig(dir, dir));
      assert.equal(again.provider("deepseek").apiKey, "legacy-secret-key");
      assert.equal(again.resolve("router").routerModel, "deepseek-chat");
      const view = JSON.stringify(again.snapshot());
      assert.equal(view.includes("legacy-secret-key"), false);
      assert.equal(view.includes("rotated-secret-key"), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stores several providers, attaches models, and does not return API keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-multi-provider-"));
    try {
      const store = new SettingsStore(dir);
      store.saveProvider({
        id: "alpha",
        name: "Alpha",
        protocol: "openai-compatible",
        baseUrl: "http://127.0.0.1:9/v1",
        apiKey: "alpha-secret-key",
        models: ["alpha-small"],
        maxTokens: 512,
      });
      store.saveProvider({
        id: "beta",
        name: "Beta",
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "beta-secret-key",
        models: ["beta-large"],
      });
      store.saveProvider({
        id: "alpha",
        name: "Alpha updated",
        protocol: "openai-compatible",
        baseUrl: "http://127.0.0.1:9/v1",
        apiKey: "",
        models: ["alpha-small", "alpha-large"],
        maxTokens: 512,
      });
      assert.equal(store.provider("alpha").apiKey, "alpha-secret-key");
      assert.equal(store.provider("alpha").name, "Alpha updated");
      assert.deepEqual(store.provider("alpha").models, [
        "alpha-small",
        "alpha-large",
      ]);
      store.saveRouting({
        router: { providerId: "alpha", model: "alpha-small" },
        worker: { providerId: "beta", model: "beta-large" },
        profiles: {
          "worker-strong": { providerId: "alpha", model: "alpha-large" },
        },
      });
      assert.equal(
        store.resolve("worker", "worker-strong").apiKey,
        "alpha-secret-key",
      );
      assert.equal(store.resolve("worker").provider, "beta");
      assert.throws(() => store.removeProvider("beta"), /in use/);
      const parsed = store.snapshot();
      assert.equal(parsed.providers.length, 2);
      for (const provider of parsed.providers) {
        assert.equal("apiKey" in provider, false);
        assert.equal(provider.apiKeyConfigured, true);
      }
      assert.equal(
        JSON.stringify(parsed).includes("alpha-secret-key"),
        false,
      );
      assert.equal(JSON.stringify(parsed).includes("beta-secret-key"), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const h = temporaryApp();
    await h.api.start();
    const secret = "request-secret-should-not-echo";
    try {
      const denied = await fetch(h.api.url + "/api/settings/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "local",
          name: "Local",
          protocol: "openai-compatible",
          baseUrl: "not-a-url",
          apiKey: secret,
          models: ["m"],
        }),
      });
      const deniedText = await denied.text();
      assert.equal(denied.status, 400);
      assert.equal(deniedText.includes(secret), false);
      const saved = await fetch(h.api.url + "/api/settings/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "local",
          name: "Local",
          protocol: "openai-compatible",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: secret,
          models: ["m1", "m2"],
        }),
      });
      const body = await saved.text();
      assert.equal(saved.status, 200);
      assert.equal(body.includes(secret), false);
      assert.equal(body.includes('"models":["m1","m2"]'), true);
      const listed = await fetch(h.api.url + "/api/settings");
      const listedText = await listed.text();
      assert.equal(listed.status, 200);
      assert.equal(listedText.includes(secret), false);
      assert.equal(h.app.settings.provider("local").apiKey, secret);
    } finally {
      await h.close();
    }
  });
  it("keeps dingtalk secrets on blank re-save, redacts snapshots and keeps discord/telegram snapshots stable", async () => {
    const h = temporaryApp();
    await h.api.start();
    const request = (path: string, body: unknown, method = "PUT") =>
      fetch(h.api.url + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    try {
      const created = await request(
        "/api/channels",
        {
          type: "dingtalk",
          name: "Team bot",
          enabled: true,
          config: {
            clientId: "dingapp123",
            clientSecret: "ding-secret-value",
            chats: ["cidGROUP01"],
            actors: [],
          },
        },
        "POST",
      );
      assert.equal(created.status, 200);
      const instance = (await created.json()) as {
        id: string;
        config: Record<string, unknown>;
      };
      // clientSecret never leaves the server; clientId does.
      assert.equal(JSON.stringify(instance).includes("ding-secret-value"), false);
      assert.equal(instance.config.clientId, "dingapp123");
      assert.equal(instance.config.clientSecretConfigured, true);

      // Blank secret on re-save keeps the stored one.
      const resaved = await request(`/api/channels/${instance.id}`, {
        type: "dingtalk",
        name: "Team bot",
        enabled: true,
        config: { clientId: "dingapp123", clientSecret: "", chats: [], actors: [] },
      });
      assert.equal(resaved.status, 200);
      const stored = h.app.settings.channel(instance.id);
      assert.equal(
        (stored!.config as { clientSecret?: string }).clientSecret,
        "ding-secret-value",
      );

      // Discord/telegram snapshot shape is unchanged by the generalization.
      await request(
        "/api/channels",
        {
          type: "telegram",
          name: "Ops",
          enabled: true,
          config: { token: "tg-secret-value", chats: [], actors: [] },
        },
        "POST",
      );
      const settings = await fetch(h.api.url + "/api/settings");
      const text = await settings.text();
      assert.ok(!text.includes("ding-secret-value"));
      assert.ok(!text.includes("tg-secret-value"));
      assert.ok(text.includes('"tokenConfigured":true'));

      // Error text from secrets is scrubbed via the channel credential table.
      const redacted = h.app.settings.redact("failed with ding-secret-value inside");
      assert.equal(redacted.includes("ding-secret-value"), false);
    } finally {
      await h.close();
    }
  });
});
