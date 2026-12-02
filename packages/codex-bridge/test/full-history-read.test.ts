import assert from "node:assert/strict";
import test from "node:test";
import type { CodexRpcPort } from "../src/contract.js";
import { ThreadStateStore } from "../src/thread-state.js";
import { array, object } from "../src/json.js";
import { threadFixture } from "./projection-fixtures.test.js";

function fixture() {
  const thread = threadFixture();
  const original = structuredClone(thread.turns[0]!);
  const page = {
    data: original.items.map((item) => ({ turnId: original.id, item })),
    nextCursor: null,
  };
  const gate = Promise.withResolvers<typeof page>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  const rpc = {
    async request(method: string, params: unknown) {
      assert.equal(method, "thread/items/list");
      assert.equal(object(params).threadId, thread.id);
      assert.equal(object(params).turnId, original.id);
      calls += 1;
      started.resolve();
      return gate.promise;
    },
  } as unknown as CodexRpcPort;
  const store = new ThreadStateStore(rpc, thread.cwd);
  const state = store.markStarted({
    ...thread,
    turns: [{ ...original, status: "inProgress", itemsView: "notLoaded", items: [] }],
  });
  state.sideChat = { parentThreadId: "parent", inheritedTurnIds: new Set([original.id]) };
  return { store, rpc, state, thread, original, gate, started, page, calls: () => calls };
}

test("concurrent full reads coalesce per turn and preserve terminal/live items", async () => {
  const h = fixture();
  const first = h.store.ensureFullHistory(h.thread.id);
  const second = h.store.ensureFullHistory(h.thread.id);
  await h.started.promise;
  assert.equal(h.calls(), 1);
  const live = object(array(h.state.thread.turns)[0]);
  live.status = "completed";
  live.completedAt = 250;
  live.items = [{ ...h.original.items.at(-1), text: "newer terminal result" }];
  h.gate.resolve(h.page);
  const results = await Promise.all([first, second]);
  assert.ok(results.every((state) => state === h.state));
  const complete = object(array(h.state.thread.turns)[0]);
  assert.equal(complete.itemsView, "full");
  assert.equal(complete.status, "completed");
  assert.equal(complete.completedAt, 250);
  assert.equal(array(complete.items).length, h.original.items.length);
  assert.equal(object(array(complete.items).at(-1)).text, "newer terminal result");
  await h.store.ensureFullHistory(h.thread.id);
  assert.equal(h.calls(), 1);
});

for (const invalidation of ["epoch", "replacement", "deletion"] as const) {
  test(`full history read rejects stale ${invalidation} without resurrecting content`, async () => {
    const h = fixture();
    const pending = h.store.ensureFullHistory(h.thread.id);
    const rejected = assert.rejects(pending, /changed|deleted/i);
    await h.started.promise;
    if (invalidation === "epoch") h.state.epoch = "new-history-epoch";
    else if (invalidation === "replacement") {
      h.state.readOnly = "writer-conflict";
      h.store.invalidate(h.thread.id);
      h.store.markStarted({ ...h.thread, turns: [] });
    } else h.store.remove(h.thread.id);
    h.gate.resolve(h.page);
    await rejected;
    if (invalidation === "deletion") assert.equal(h.store.get(h.thread.id), undefined);
    else {
      assert.equal(array(object(array(h.state.thread.turns)[0]).items).length, 0);
      if (invalidation === "replacement") {
        assert.notEqual(h.store.get(h.thread.id), h.state);
        assert.deepEqual(h.store.get(h.thread.id)?.thread.turns, []);
      }
    }
  });
}

test("failed read releases its in-flight entry so an explicit retry can read again", async () => {
  const h = fixture();
  const first = h.store.ensureFullHistory(h.thread.id);
  const rejected = assert.rejects(first, /synthetic paging failure/);
  await h.started.promise;
  h.gate.reject(new Error("synthetic paging failure"));
  await rejected;
  // 新的只读调用可重试；并非重新 fork 或重放未知结果的写命令。
  let retries = 0;
  h.rpc.request = async <T>() => {
    retries += 1;
    return h.page as T;
  };
  await h.store.ensureFullHistory(h.thread.id);
  assert.equal(retries, 1);
  assert.equal(object(array(h.state.thread.turns)[0]).itemsView, "full");
});
