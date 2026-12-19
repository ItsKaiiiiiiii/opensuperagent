import { it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DingtalkDwsConnection } from "../src/channels/dingtalk-dws-connection.js";
import type { DwsProcess, DwsProcessFactory } from "../src/channels/dingtalk-dws-connection.js";
import type { DwsExec } from "../src/channels/adapters/dingtalk-dws.js";
import type { Delivery } from "../src/types.js";
import { temporaryApp, eventually, delay } from "./helpers/harness.js";

/** Minimal long-lived child process stand-in. */
function stubProcess() {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const kills: NodeJS.Signals[] = [];
  let exited = false;
  const proc: DwsProcess = {
    stdout: {
      on: (event, listener) => {
        stdout.on(event, listener as (chunk: any) => void);
      },
    },
    stderr: {
      on: (event, listener) => {
        stderr.on(event, listener as (chunk: any) => void);
      },
    },
    once: (event, listener) => {
      stderr.once(`once:${event}`, listener as (code: number | null) => void);
    },
    kill: (signal?: NodeJS.Signals) => {
      kills.push(signal ?? "SIGTERM");
      if (!exited) {
        exited = true;
        stderr.emit(`once:exit`, 0);
      }
    },
  };
  return {
    proc,
    kills,
    emitStdout(line: string) {
      stdout.emit("data", Buffer.from(line + "\n"));
    },
    emitStderr(line: string) {
      stderr.emit("data", Buffer.from(line + "\n"));
    },
    exit(code: number | null) {
      if (!exited) {
        exited = true;
        stderr.emit(`once:exit`, code);
      }
    },
  };
}

const CONFIG = {
  listen: { kind: "all-group" as const },
  // Live capture proved the event `type` (o2o vs group/at) drives routing,
  // so DMs key by sender id and groups by conversation id regardless of the
  // subscription kind.
  chats: ["cidGROUP01", "staffP2P"],
  actors: [],
};

function groupEvent(eventId: string, text = "@kai 查一下构建状态") {
  return {
    type: "user_im_message_receive_group_all",
    event_id: eventId,
    message_id: "msg-" + eventId,
    conversation_id: "cidGROUP01",
    sender: "Tester",
    sender_open_dingtalk_id: "staffSender",
    content: text,
    timestamp: "1700000000000",
  };
}
function directEvent(eventId: string, text = "hello directly") {
  return {
    type: "user_im_message_receive_o2o_all",
    event_id: eventId,
    message_id: "msg-" + eventId,
    conversation_id: "cidDM01",
    sender: "DM Tester",
    sender_open_dingtalk_id: "staffP2P",
    content: text,
    timestamp: "1700000000001",
  };
}

it("runs the dws listener lifecycle: ready, NDJSON ingress, allowlists, dedupe, restart and shutdown", async () => {
  const h = temporaryApp(undefined, (config) => {
    config.sources.push({ source: "dingtalk-dws" });
  });
  const saved = h.app.settings.saveChannel({
    type: "dingtalk-dws",
    name: "Personal bot",
    enabled: true,
    config: { ...CONFIG },
  });
  const spawns: string[][] = [];
  const stubs: ReturnType<typeof stubProcess>[] = [];
  const factory: DwsProcessFactory = (file, args) => {
    assert.equal(file.includes("dws"), true);
    spawns.push(args);
    const stub = stubProcess();
    stubs.push(stub);
    return stub.proc;
  };
  const connection = new DingtalkDwsConnection(
    saved.id,
    h.app.settings,
    h.app.adapters.dingtalkDws,
    (input) => h.app.submitExternal(input),
    h.app.events,
    factory,
  );
  try {
    connection.start();
    const first = stubs[0]!;
    // Not connected until the subscription reports ready on stderr.
    assert.equal(connection.snapshot().state, "idle");
    first.emitStderr("[event] ready event_key=user_im_message_receive_group_all bus_pid=123 subscribe_id=s1");
    assert.equal(connection.snapshot().state, "connected");
    assert.equal(spawns[0]![3], "all-group");
    assert.deepEqual(
      spawns[0]!.slice(4, 8),
      ["--events", "message", "-f", "ndjson"],
    );

    // Group event: mention stripped, thread keyed by conversation id.
    first.emitStdout(JSON.stringify(groupEvent("e1")));
    await eventually(() => connection.snapshot().receivedEvents === 1);
    const trigger = h.app.store.triggers.findByExternal("dingtalk-dws", "dt:e1")!;
    assert.ok(trigger);
    assert.equal(trigger.threadId, "dingtalk-dws:group:cidGROUP01");
    assert.equal(trigger.actorId, "staffSender");

    // Direct events route by the o2o marker in `type`, even under a
    // group-oriented subscription kind.
    first.emitStdout(JSON.stringify(directEvent("e2")));
    await eventually(() => connection.snapshot().receivedEvents === 2);
    assert.equal(
      h.app.store.triggers.findByExternal("dingtalk-dws", "dt:e2")!.threadId,
      "dingtalk-dws:p2p:staffP2P",
    );

    // Allowlist violation: counted ignored, no trigger.
    first.emitStdout(
      JSON.stringify({ ...groupEvent("e3"), conversation_id: "cidOUTSIDE" }),
    );
    await eventually(() => connection.snapshot().ignoredEvents === 1);
    assert.equal(h.app.store.triggers.findByExternal("dingtalk-dws", "dt:e3"), null);

    // Non-JSON and non-text lines are skipped silently.
    first.emitStdout("not json at all");
    first.emitStdout(JSON.stringify({ ...groupEvent("e4"), content: 42 }));
    await eventually(() => connection.snapshot().ignoredEvents === 2);

    // Redelivery of the same event id: the connection counts it (no ACK
    // transport here), but ingress dedupes so no second trigger appears.
    first.emitStdout(JSON.stringify(groupEvent("e1")));
    await delay(100);
    assert.equal(connection.snapshot().receivedEvents, 3);
    assert.equal(
      h.app.store.db
        .prepare(
          "SELECT COUNT(*) AS n FROM triggers WHERE source = 'dingtalk-dws'",
        )
        .get()
        ?.n,
      2,
    );

    // Outbound echo suppression via external message ids — and the echo
    // teaches the adapter who "self" is.
    const inserted = h.app.store.deliveries.insert({
      channel: "dingtalk-dws",
      target: "dingtalk-dws:group:cidGROUP01",
      content: "earlier reply",
      idempotencyKey: "k1",
    });
    h.app.store.deliveries.markSent(inserted.id, "out-1");
    assert.deepEqual(
      h.app.adapters.dingtalkDws.receiveDwsEvent(CONFIG, {
        ...groupEvent("ev-echo"),
        message_id: "out-1",
        sender_open_dingtalk_id: "staffSelf",
      }),
      { ignored: "Outbound echo" },
    );
    // Once learned, anything self sends is ignored even with a fresh id —
    // hand-typed messages must never trigger the agent.
    assert.deepEqual(
      h.app.adapters.dingtalkDws.receiveDwsEvent(CONFIG, {
        ...groupEvent("ev-typed"),
        sender_open_dingtalk_id: "staffSelf",
      }),
      { ignored: "Self message" },
    );
    // The configured id filters the same way without any learning step.
    assert.deepEqual(
      h.app.adapters.dingtalkDws.receiveDwsEvent(
        { ...CONFIG, selfOpenDingtalkId: "staffConfigured" },
        { ...directEvent("ev-typed2"), sender_open_dingtalk_id: "staffConfigured" },
      ),
      { ignored: "Self message" },
    );
    // Everyone else is unaffected.
    const other = h.app.adapters.dingtalkDws.receiveDwsEvent(
      CONFIG,
      groupEvent("ev-fresh"),
    );
    assert.ok(!("ignored" in other));

    // Process exit schedules a restart; the new process re-reports ready.
    first.exit(1);
    await eventually(() => spawns.length === 2);
    assert.equal(connection.snapshot().state, "failed");
    stubs[1]!.emitStderr("[event] ready event_count=1 bus_pid=456");
    await eventually(() => connection.snapshot().state === "connected");

    // Stop terminates the live child with SIGTERM and never restarts.
    await connection.stop();
    assert.deepEqual(stubs[1]!.kills, ["SIGTERM"]);
    const spawnsAfterStop = spawns.length;
    await delay(1200);
    assert.equal(spawns.length, spawnsAfterStop);
    assert.equal(connection.snapshot().state, "idle");
  } finally {
    await connection.stop();
    await h.close();
  }
});

it("maps reply targets onto dws sends: routing, idempotency keys, chunking and failures", async () => {
  const h = temporaryApp();
  const calls: { file: string; args: string[] }[] = [];
  let sendCount = 0;
  const exec: DwsExec = async (file, args) => {
    calls.push({ file, args });
    if (args[1] === "+messages-send") {
      sendCount++;
      return {
        stdout: JSON.stringify({
          ok: true,
          sendReceipt: { openTaskId: `task-${sendCount}` },
        }),
        stderr: "",
      };
    }
    if (args[1] === "+messages-query-send-status") {
      const task = args[args.indexOf("--open-task-id") + 1];
      return {
        stdout: JSON.stringify({
          messageRef: { openMessageId: `msg-${task}` },
        }),
        stderr: "",
      };
    }
    if (args[0] === "event" && args[1] === "status")
      return {
        stdout: JSON.stringify({ bus: { entry: { state: "running" } } }),
        stderr: "",
      };
    return { stdout: "", stderr: "unknown command" };
  };
  try {
    const saved = h.app.settings.saveChannel({
      type: "dingtalk-dws",
      name: "Personal bot",
      enabled: true,
      config: {
        dwsPath: "/opt/dws",
        listen: { kind: "at-me" },
        chats: ["cidGROUP01", "staffP2P"],
        actors: [],
      },
    });
    // Swap the exec seam on a dedicated adapter instance.
    const { DingtalkDwsAdapter } = await import("../src/channels/adapters/dingtalk-dws.js");
    const local = new DingtalkDwsAdapter(h.app.settings, h.app.store, exec);
    const delivery = (id: string, target: string, content: string): Delivery =>
      ({
        id,
        idempotencyKey: "k",
        channel: "dingtalk-dws",
        target,
        content,
        status: "pending",
        externalMessageId: null,
        createdAt: "",
        updatedAt: "",
      }) as Delivery;

    // Group reply → --group <cid>, as the logged-in user, --yes pre-authorized;
    // the external id is the openMessageId resolved from the task status.
    const group = await local.send(delivery("d0", "dingtalk-dws:group:cidGROUP01", "构建已通过"));
    assert.equal(group.externalMessageId, "msg-task-1");
    assert.equal(calls[0]!.file, "/opt/dws");
    assert.deepEqual(
      calls[0]!.args.slice(0, 6),
      ["chat", "+messages-send", "--as", "user", "--group", "cidGROUP01"],
    );
    assert.ok(calls[0]!.args.includes("--yes"));
    assert.ok(calls[0]!.args.includes("d0#0"));

    // DM reply → --open-dingtalk-id <sender open id>.
    await local.send(delivery("d1", "dingtalk-dws:p2p:staffP2P", "收到"));
    const sends = () => calls.filter((c) => c.args[1] === "+messages-send");
    assert.deepEqual(sends()[1]!.args.slice(4, 6), ["--open-dingtalk-id", "staffP2P"]);

    // Long replies chunk at 3000 with per-chunk idempotency keys, each
    // followed by a status query resolving the real message id.
    await local.send(delivery("d2", "dingtalk-dws:group:cidGROUP01", "x".repeat(7000)));
    assert.equal(sends().length, 5); // 1 + 1 + 3 chunks
    assert.deepEqual(
      sends().slice(2).map((c) => c.args[c.args.indexOf("--idempotency-key") + 1]),
      ["d2#0", "d2#1", "d2#2"],
    );
    assert.equal(
      calls.filter((c) => c.args[1] === "+messages-query-send-status").length,
      5,
    );

    // Targets outside the allowlist are rejected before any dws call.
    await assert.rejects(
      () => local.send(delivery("d3", "dingtalk-dws:group:cidOUTSIDE", "nope")),
      /outside the chat allowlist/,
    );
    await assert.rejects(
      () => local.send(delivery("d4", "telegram:123", "nope")),
      /Invalid dingtalk-dws target/,
    );
    assert.equal(sends().length, 5);

    // Credential probe: dws event status via the same exec seam.
    const probe = await local.testCredentials(saved.id);
    assert.deepEqual(probe, { ok: true, detail: "dws ok · bus running" });

    // A crashing dws surfaces the raw failure (DeliveryService marks the
    // delivery unknown and retries once dws is healthy again).
    const broken = new DingtalkDwsAdapter(
      h.app.settings,
      h.app.store,
      async () => {
        throw new Error("spawn dws ENOENT");
      },
    );
    await assert.rejects(
      () => broken.send(delivery("d5", "dingtalk-dws:group:cidGROUP01", "x")),
      /ENOENT/,
    );
  } finally {
    await h.close();
  }
});
