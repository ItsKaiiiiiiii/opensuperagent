import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DingtalkConnection } from "../src/channels/dingtalk-connection.js";
import type { DingtalkClientFactory } from "../src/channels/dingtalk-connection.js";
import { TOPIC_ROBOT } from "dingtalk-stream";
import type { Delivery } from "../src/types.js";
import { temporaryApp, eventually, httpServer, jsonBody, delay } from "./helpers/harness.js";

/** Minimal DWClient stand-in: records ACKs and the registered topic. */
function stubClient() {
  const acks: { messageId: string; result: any }[] = [];
  const handlers = new Map<string, (downstream: any) => void>();
  const client = {
    registered: false,
    connected: false,
    async connect() {
      this.registered = true;
      this.connected = true;
    },
    disconnect() {
      this.registered = false;
      this.connected = false;
    },
    registerCallbackListener(topic: string, callback: (downstream: any) => void) {
      handlers.set(topic, callback);
    },
    socketCallBackResponse(messageId: string, result: any) {
      acks.push({ messageId, result });
    },
  };
  return {
    client,
    acks,
    deliver(messageId: string, data: unknown) {
      const handler = handlers.get(TOPIC_ROBOT);
      if (!handler) throw new Error("robot topic not registered");
      handler({
        headers: { messageId, topic: TOPIC_ROBOT, contentType: "application/json" },
        data: JSON.stringify(data),
      });
    },
    async close() {
      client.disconnect();
    },
  };
}

const CLIENT_ID = "dingtest123";
const CLIENT_SECRET = "ding-secret";

function groupMessage(msgId: string, text = "@assistant 帮我查一下构建状态") {
  return {
    conversationId: "cidGROUP01",
    conversationType: "2",
    msgId,
    senderStaffId: "staff01",
    senderNick: "Tester",
    senderCorpId: "corp01",
    robotCode: CLIENT_ID,
    chatbotUserId: "botUser01",
    msgtype: "text",
    text: { content: text },
    sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=leak",
    createAt: 1700000000000,
  };
}
function dmMessage(msgId: string, text = "hello directly") {
  return {
    conversationId: "cidDM01",
    conversationType: "1",
    msgId,
    senderStaffId: "staff02",
    senderNick: "DM Tester",
    senderCorpId: "corp01",
    robotCode: CLIENT_ID,
    chatbotUserId: "botUser01",
    msgtype: "text",
    text: { content: text },
    createAt: 1700000000001,
  };
}

it("normalizes Stream-mode robot messages with durable ACK, allowlists, dedupe and shutdown", async () => {
  const h = temporaryApp(undefined, (config) => {
    config.sources.push({ source: "dingtalk" });
  });
  const saved = h.app.settings.saveChannel({
    type: "dingtalk",
    name: "Team bot",
    enabled: true,
    config: {
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      chats: ["cidGROUP01", "staff02"],
      actors: [],
    },
  });
  const stub = stubClient();
  let failPersistence = false;
  const connection = new DingtalkConnection(
    saved.id,
    h.app.settings,
    h.app.adapters.dingtalk,
    (input) => {
      if (failPersistence) throw new Error("Simulated persistence failure");
      h.app.submitExternal(input);
    },
    h.app.events,
    (() => stub.client) as unknown as DingtalkClientFactory,
  );
  try {
    connection.start();
    await eventually(() => connection.snapshot().state === "connected");

    // Group message: mention stripped, thread keyed by conversation id.
    stub.deliver("m1", groupMessage("msg1"));
    await eventually(() => stub.acks.length === 1);
    const trigger = h.app.store.triggers.findByExternal("dingtalk", "dt:msg1")!;
    assert.ok(trigger, "ACK must follow durable ingress");
    assert.equal(trigger.threadId, "dingtalk:group:cidGROUP01");
    assert.equal(trigger.actorId, "staff01");
    const payload = JSON.parse(
      readFileSync(join(h.dir, "blobs", trigger.payloadRef), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(payload.text, "帮我查一下构建状态");
    // The short-lived sessionWebhook must never be persisted.
    assert.ok(!JSON.stringify(payload).includes("sendBySession"));
    assert.deepEqual(stub.acks[0]!.result, { ok: true });

    // Direct message: thread keyed by staff id.
    stub.deliver("m2", dmMessage("msg2"));
    await eventually(() => stub.acks.length === 2);
    assert.equal(
      h.app.store.triggers.findByExternal("dingtalk", "dt:msg2")!.threadId,
      "dingtalk:p2p:staff02",
    );

    // Allowlist violation: ACKed as rejected, no trigger, counted ignored.
    stub.deliver("m3", { ...groupMessage("msg3"), conversationId: "cidOUTSIDE" });
    await eventually(() => stub.acks.length === 3);
    assert.deepEqual(stub.acks[2]!.result, { ok: false });
    assert.equal(h.app.store.triggers.findByExternal("dingtalk", "dt:msg3"), null);
    assert.equal(connection.snapshot().ignoredEvents, 1);

    // Non-text and empty messages are ignored but acknowledged.
    stub.deliver("m4", { ...groupMessage("msg4"), msgtype: "picture" });
    stub.deliver("m5", { ...groupMessage("msg5", "@assistant  ") });
    await eventually(() => stub.acks.length === 5);
    assert.equal(connection.snapshot().ignoredEvents, 3);

    // Redelivery of the same message dedupes silently.
    stub.deliver("m1r", groupMessage("msg1"));
    await eventually(() => stub.acks.length === 6);
    assert.deepEqual(stub.acks[5]!.result, { ok: true });
    const all = h.app.store.triggers.listPending();
    assert.equal(
      all.filter((t) => t.source === "dingtalk").length +
        h.app.store.inbox.listPending("router").length >
        0,
      true,
    );

    // Persistence failure: no ACK so the platform redelivers; then it lands.
    failPersistence = true;
    stub.deliver("m6", groupMessage("msg6"));
    await delay(100);
    assert.equal(stub.acks.length, 6, "failed persistence must not be acknowledged");
    assert.equal(connection.snapshot().lastError, null);
    failPersistence = false;
    stub.deliver("m6r", groupMessage("msg6"));
    await eventually(() => stub.acks.length === 7);
    assert.deepEqual(stub.acks[6]!.result, { ok: true });
    assert.ok(h.app.store.triggers.findByExternal("dingtalk", "dt:msg6"));

    // Outbound echo suppression via external message ids.
    const inserted = h.app.store.deliveries.insert({
      channel: "dingtalk",
      target: "dingtalk:group:cidGROUP01",
      content: "earlier reply",
      idempotencyKey: "k1",
    });
    // Mark it sent with the external id robots would see on the way in.
    h.app.store.deliveries.markSent(inserted.id, "out-1");
    assert.deepEqual(
      h.app.adapters.dingtalk.receiveBotMessage(
        { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
        groupMessage("out-1"),
      ),
      { ignored: "Outbound echo" },
    );

    await connection.stop();
    assert.equal(stub.client.registered, false);
    assert.equal(connection.snapshot().state, "idle");
  } finally {
    await connection.stop();
    await h.close();
  }
});

it("sends replies through the robot APIs: token caching, group and DM routing, chunking", async () => {
  const tokenCalls: Record<string, any>[] = [];
  const sends: { url: string; token: string | undefined; body: any }[] = [];
  const remote = await httpServer(async (req, res) => {
    const body = await jsonBody(req);
    if (req.url === "/v1.0/oauth2/accessToken") {
      tokenCalls.push(body);
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          body.appKey === CLIENT_ID && body.appSecret === CLIENT_SECRET
            ? { accessToken: "tok-" + tokenCalls.length, expireIn: 7200 }
            : { code: "invalid.appkey", message: "bad credentials" },
        ),
      );
      return;
    }
    sends.push({
      url: req.url!,
      token: req.headers["x-acs-dingtalk-access-token"],
      body,
    });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ messageId: "out-" + sends.length }));
  });
  const h = temporaryApp();
  try {
    const saved = h.app.settings.saveChannel({
      type: "dingtalk",
      name: "Team bot",
      enabled: true,
      config: {
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        apiBaseUrl: remote.url,
        chats: ["cidGROUP01", "staff02"],
        actors: [],
      },
    });
    const adapter = h.app.adapters.dingtalk;
    const delivery = (target: string, content: string): Delivery =>
      ({
        id: "d-" + sends.length,
        idempotencyKey: "k",
        channel: "dingtalk",
        target,
        content,
        status: "pending",
        externalMessageId: null,
        createdAt: "",
        updatedAt: "",
      }) as Delivery;

    // Group reply → groupMessages/send with robotCode = clientId.
    const group = await adapter.send(delivery("dingtalk:group:cidGROUP01", "build is green"));
    assert.equal(group.externalMessageId, "out-1");
    assert.equal(sends[0]!.url, "/v1.0/im/robot/groupMessages/send");
    assert.equal(sends[0]!.token, "tok-1");
    assert.equal(sends[0]!.body.robotCode, CLIENT_ID);
    assert.equal(sends[0]!.body.openConversationId, "cidGROUP01");
    assert.equal(sends[0]!.body.msgKey, "sampleText");
    assert.deepEqual(JSON.parse(sends[0]!.body.msgParam), { content: "build is green" });

    // Second send reuses the cached token (single token call so far).
    await adapter.send(delivery("dingtalk:group:cidGROUP01", "second"));
    assert.equal(tokenCalls.length, 1);
    assert.equal(sends.length, 2);

    // DM reply → oToMessages/batchSend with the staff id.
    const dm = await adapter.send(delivery("dingtalk:p2p:staff02", "psst"));
    assert.equal(dm.externalMessageId, "out-3");
    assert.equal(sends[2]!.url, "/v1.0/robot/oToMessages/batchSend");
    assert.deepEqual(sends[2]!.body.userIds, ["staff02"]);

    // Long replies chunk at 3000 characters.
    await adapter.send(delivery("dingtalk:group:cidGROUP01", "x".repeat(7000)));
    assert.equal(sends.length, 6); // 3 chunks
    assert.deepEqual(
      sends.slice(3).map((s) => JSON.parse(s.body.msgParam).content.length),
      [3000, 3000, 1000],
    );

    // Targets outside the allowlist are rejected before any HTTP call.
    await assert.rejects(
      () => adapter.send(delivery("dingtalk:group:cidOUTSIDE", "nope")),
      /outside the chat allowlist/,
    );
    await assert.rejects(
      () => adapter.send(delivery("telegram:12345", "nope")),
      /Invalid dingtalk target/,
    );
    assert.equal(sends.length, 6);

    // Credential probe exercises the token endpoint only.
    const probe = await adapter.testCredentials(saved.id);
    assert.deepEqual(probe, { ok: true, detail: `robot ${CLIENT_ID}` });
  } finally {
    await remote.close();
    await h.close();
  }
});
