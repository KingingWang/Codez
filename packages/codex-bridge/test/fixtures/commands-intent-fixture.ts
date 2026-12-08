import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { codexQueuedSubmissionSchema } from "../../src/codex-types.js";
import { createCodexProviderKeyGate } from "../../src/provider-key-gate.js";
import {
  attachment,
  deferred,
  queueMutations,
  setup,
  sessionId,
  textInput,
  turn,
} from "./commands-fixture.js";
const routes = [
  { busy: false, delivery: "queue", method: "thread/queue/add" },
  { busy: false, delivery: "guide", method: "turn/start" },
  { busy: true, delivery: "queue", method: "thread/queue/add" },
  { busy: true, delivery: "guide", method: "turn/steer" },
  { busy: true, delivery: undefined, method: "thread/queue/add" },
  { busy: true, delivery: "startNow", method: "turn/start" },
] as const;

function settings(h: Awaited<ReturnType<typeof setup>>, mode = "build", planEnabled = false) {
  Object.assign(h.authority.thread, {
    sandboxPolicy:
      mode === "yolo" ? { type: "dangerFullAccess" } : { type: "readOnly", networkAccess: false },
    approvalPolicy: mode === "yolo" ? "never" : "untrusted",
    collaborationMode: {
      mode: planEnabled ? "plan" : "default",
      settings: {
        model: "fixture-model",
        reasoning_effort: "medium",
        developer_instructions: null,
      },
    },
  });
  h.store.markStarted(structuredClone(h.authority.thread));
  // 跟进输入不得重写 bridge 记住的档位，或变更独立的 Plan 维度。
  if (mode !== "plan") h.store.rememberMode(sessionId, mode);
  h.rpc.handlers.set("thread/queue/add", () => ({
    queuedSubmission: {
      id: "native-added",
      input: textInput("input"),
      clientUserMessageId: "same-settings",
    },
  }));
}

export async function verifyNativeInputIntent(t: TestContext) {
  for (const route of routes) {
    await t.test(
      `${route.busy}:${route.delivery} accepts content without applying stale client settings`,
      async (t) => {
        const h = await setup(t, route.busy);
        settings(h, "build", true);
        h.context.providerKeyGate = createCodexProviderKeyGate({
          rpc: h.rpc,
          blockedProviderIds: new Set(["stale-provider"]),
        });
        const command = h.command("sendText", {
          text: "input",
          requestedDelivery: route.delivery,
          modelSelection: {
            providerId: "stale-provider",
            modelId: "stale-model",
            options: { reasoningLevel: "high" },
          },
          mode: "yolo",
          planEnabled: false,
        });
        const {
          turns: _turns,
          status: _status,
          updatedAt: _updatedAt,
          ...before
        } = structuredClone(h.state.thread);
        const ack = await h.execute(command);
        assert.equal(ack.status, "accepted", ack.message);
        assert.deepEqual(h.rpc.params(route.method), [
          {
            threadId: sessionId,
            input: textInput("input"),
            clientUserMessageId: command.commandId,
            ...(route.method === "turn/steer" ? { expectedTurnId: "live-turn" } : {}),
          },
        ]);
        assert.deepEqual(
          h.rpc.methods(),
          route.method === "thread/queue/add"
            ? ["thread/queue/add", "thread/queue/list"]
            : [
                ...(route.busy && route.delivery === "startNow" ? ["turn/interrupt"] : []),
                route.method,
              ],
        );
        const {
          turns: _newTurns,
          status: _newStatus,
          updatedAt: _newUpdatedAt,
          ...after
        } = h.state.thread;
        assert.deepEqual(after, before);
        const calls = h.rpc.calls.length;
        assert.deepEqual(await h.execute(command), ack);
        assert.equal(h.rpc.calls.length, calls);
      },
    );
  }
  await t.test("guide settling during attachment resolution starts without settings", async (t) => {
    const h = await setup(t, true);
    settings(h);
    const resolving = deferred();
    const release = deferred();
    const attachmentInput = { type: "localImage", path: "/workspace/fixture.png" };
    h.context.attachments = async () => {
      resolving.resolve();
      await release.promise;
      return [attachmentInput];
    };
    const command = h.command("sendText", {
      text: "late guide",
      requestedDelivery: "guide",
      attachments: [attachment],
      mode: "yolo",
      planEnabled: true,
    });
    h.rpc.handlers.set("turn/start", () => ({ turn: turn("next-turn") }));
    const pending = h.execute(command);
    await resolving.promise;
    await h.store.apply({
      method: "turn/completed",
      params: { threadId: sessionId, turn: { ...turn(), status: "completed" } },
    });
    await h.store.apply({
      method: "thread/status/changed",
      params: { threadId: sessionId, status: { type: "idle" } },
    });
    release.resolve();
    const ack = await pending;
    assert.deepEqual(ack.result, {
      type: "inputAccepted",
      delivery: "startNow",
      inputId: command.commandId,
    });
    assert.deepEqual(h.rpc.calls, [
      {
        method: "turn/start",
        params: {
          threadId: sessionId,
          input: [...textInput("late guide"), attachmentInput],
          clientUserMessageId: command.commandId,
        },
      },
    ]);
  });
  await t.test("guide still checks the effective provider's key", async (t) => {
    const h = await setup(t, true);
    settings(h);
    h.context.providerKeyGate = createCodexProviderKeyGate({
      rpc: h.rpc,
      blockedProviderIds: new Set(["openai"]),
    });
    const ack = await h.execute(
      h.command("sendText", {
        text: "input",
        requestedDelivery: "guide",
        modelSelection: { providerId: "other", modelId: "other" },
      }),
    );
    assert.equal(ack.status, "failed");
    assert.match(ack.message ?? "", /provider "openai"/);
    assert.deepEqual(h.rpc.calls, []);
  });
  await verifyHeldIntent(t);
  await verifyQueueTextEdit(t);
}

async function verifyHeldIntent(t: TestContext) {
  for (const heldQueueDisposition of ["clearQueueAndSend", "keepQueueAndSend"] as const) {
    for (const requestedDelivery of ["startNow", "queue", "guide"] as const) {
      await t.test(
        `held item guard ${heldQueueDisposition}:${requestedDelivery} rejects`,
        async (t) => {
          const h = await setup(t, requestedDelivery === "guide");
          settings(h);
          const before = structuredClone(h.authority.queue);
          const ack = await h.execute(
            h.command("sendText", {
              text: "input",
              requestedDelivery,
              heldQueueDisposition,
              expectedHeldQueueItemIds: ["q1", "q2"],
            }),
          );
          assert.equal(ack.status, "failed", "native queue has no held/clear-and-send transaction");
          assert.ok(ack.message);
          assert.deepEqual(h.rpc.calls, [], "do not clear, start, enqueue, or steer a held intent");
          assert.deepEqual(h.authority.queue, before);
        },
      );
    }
    // 裸 heldQueueDisposition（无 item guard）无可执行事务：legacy 仅在 held(choice)
    // 路由消费它，Codex 投影永不报 choice。replayable（Bot/Automation/手机）发送端
    // 无条件携带 keepQueueAndSend 对齐旧 session/send 语义，bridge 必须接受并忽略，
    // 按默认 delivery 正常送达。
    await t.test(`bare ${heldQueueDisposition} is ignored when idle`, async (t) => {
      const h = await setup(t, false);
      settings(h);
      const ack = await h.execute(
        h.command(
          "sendText",
          { text: "input", heldQueueDisposition },
          `held-${heldQueueDisposition}`,
        ),
      );
      assert.equal(ack.status, "accepted", ack.message);
      assert.equal(h.rpc.params("turn/start").length, 1);
      assert.equal(h.rpc.params("thread/queue/add").length, 0);
      assert.equal(h.rpc.params("turn/steer").length, 0);
    });
    await t.test(`bare ${heldQueueDisposition} is ignored while running`, async (t) => {
      const h = await setup(t, true);
      settings(h);
      queueMutations(h);
      const ack = await h.execute(
        h.command(
          "sendText",
          { text: "input", heldQueueDisposition },
          `held-${heldQueueDisposition}`,
        ),
      );
      assert.equal(ack.status, "accepted", ack.message);
      // busy 默认投递是 queue：replayable 发送端 busy 消息入队，与 legacy Bot 语义对齐。
      assert.deepEqual(h.rpc.methods(), ["thread/queue/add", "thread/queue/list"]);
    });
  }
}

async function verifyQueueTextEdit(t: TestContext) {
  for (const newText of ["Replacement\n  preserve spaces", ""]) {
    await t.test(
      `editQueueItem preserves native media with ${newText ? "replacement" : "empty"} text`,
      async (t) => {
        const h = await setup(t);
        const nonText = [
          { type: "image", detail: null, url: "data:image/png;base64,aGVsbG8=" },
          { type: "localImage", path: "/fixture/original.png" },
          { type: "mention", name: "context", path: "/fixture/context.md" },
          { type: "skill", name: "fixture", path: "/fixture/SKILL.md" },
        ];
        let item = codexQueuedSubmissionSchema.parse({
          id: "external-native",
          clientUserMessageId: "external-command",
          input: [
            ...textInput("Old text"),
            nonText[0],
            ...textInput("More old text"),
            ...nonText.slice(1),
          ],
        });
        // Cached queue is intentionally stale: the native list owns newer externally added media.
        h.state.queue = [{ ...item, input: textInput("Stale text-only cache") }];
        h.rpc.handlers.set("thread/queue/list", () => ({ data: [item], nextCursor: null }));
        h.rpc.handlers.set("thread/queue/update", (params) => {
          item = codexQueuedSubmissionSchema.parse({ ...item, input: params.input });
          return { queuedSubmission: item };
        });
        const command = h.command("editQueueItem", { queueItemId: item.id, newText });
        const ack = await h.execute(command);
        assert.equal(ack.status, "accepted", ack.message);
        assert.deepEqual(h.rpc.methods(), [
          "thread/queue/list",
          "thread/queue/update",
          "thread/queue/list",
        ]);
        assert.deepEqual(h.rpc.params("thread/queue/update"), [
          {
            threadId: sessionId,
            queuedSubmissionId: item.id,
            input: [...(newText ? textInput(newText) : []), ...nonText],
          },
        ]);
        assert.equal(item.clientUserMessageId, "external-command");
        assert.deepEqual(h.state.queue, [item]);
        assert.deepEqual(await h.execute(command), ack);
        assert.equal(h.rpc.params("thread/queue/update").length, 1);
      },
    );
  }
  await t.test("editQueueItem missing from native authority fails before update", async (t) => {
    const h = await setup(t);
    h.rpc.handlers.set("thread/queue/list", () => ({ data: [], nextCursor: null }));
    h.rpc.handlers.set("thread/queue/update", () => ({}));
    const ack = await h.execute(h.command("editQueueItem", { queueItemId: "q1", newText: "edit" }));
    assert.equal(ack.status, "failed");
    assert.deepEqual(h.rpc.methods(), ["thread/queue/list"]);
  });
}
