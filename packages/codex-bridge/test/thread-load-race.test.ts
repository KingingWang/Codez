import assert from "node:assert/strict";
import test from "node:test";
import type { CodexRpcPort, CodexNotification } from "../src/contract.js";
import { assembleLoadedThreadHistory } from "../src/thread-load.js";
import { ThreadStateStore } from "../src/thread-state.js";
import { projectThread } from "../src/projection.js";
import type { SelectionSideChatBoundary } from "../src/selection-side-chat.js";

const id = "load-race-thread";
const metadata = () => ({
  id,
  cwd: "/work",
  name: null,
  preview: "Thread",
  modelProvider: "openai",
  model: null,
  reasoningEffort: null,
  createdAt: 100,
  updatedAt: 120,
  status: { type: "idle" },
  forkedFromId: null,
  parentThreadId: null,
});
const turn = (turnId: string, status = "inProgress", itemsView = "full") => ({
  id: turnId,
  status,
  itemsView,
  items: [],
});

test("cold history assembly does not reinstall a thread deleted during the final hydration await", async () => {
  const rpc: CodexRpcPort = {
    async request<T>(method: string): Promise<T> {
      throw new Error(`Unexpected history hydration: ${method}`);
    },
    async respond() {},
    async respondError() {},
  };
  const store = new ThreadStateStore(rpc, "/work");
  const initial = [turn("old", "completed")];
  const state = store.put({ ...metadata(), turns: initial });
  let deletion: Promise<unknown> | undefined;
  let installAttempts = 0;
  let liveReads = 0;
  await assert.rejects(
    assembleLoadedThreadHistory({
      rpc,
      id,
      thread: metadata(),
      turns: initial,
      liveTurns: () => {
        if (++liveReads === 1) {
          // helper 返回 Promise 后、调用方恢复前，真实删除事件可先移除 provisional state。
          queueMicrotask(() => {
            deletion = store.apply({ method: "thread/deleted", params: { threadId: id } });
          });
        }
        return state.thread.turns as unknown[];
      },
      assertAvailable: () => {
        if (store.isDeleted(id)) throw new Error("Thread was deleted");
      },
      install: (loaded) => {
        installAttempts += 1;
        return store.installLoadedThread(id, loaded, {});
      },
    }),
    /Thread was deleted/,
  );
  assert.ok(deletion, "the native deletion must actually run");
  await deletion;
  assert.equal(installAttempts, 1, "the store rejects the stale installation before writing");
  assert.equal(store.getLoaded(id), undefined);
  assert.equal(store.isDeleted(id), true);
});

async function assembleWithQueuedEvents(input: {
  initial: ReturnType<typeof turn>[];
  events: CodexNotification[];
  sideChat?: SelectionSideChatBoundary;
}) {
  const calls: string[] = [];
  const rpc: CodexRpcPort = {
    async request<T>(method: string): Promise<T> {
      calls.push(method);
      throw new Error(`Unexpected history hydration: ${method}`);
    },
    async respond() {},
    async respondError() {},
  };
  const store = new ThreadStateStore(rpc, "/work");
  const state = store.put({ ...metadata(), turns: structuredClone(input.initial) });
  if (input.sideChat) state.sideChat = input.sideChat;
  assert.equal(store.getLoaded(id), undefined, "provisional state is not ready");
  let installations = 0;
  let liveReads = 0;
  const pending: Promise<unknown>[] = [];
  const loadedPublications: string[][] = [];
  store.onChange(() => {
    if (store.getLoaded(id)) {
      loadedPublications.push(
        (state.thread.turns as Array<{ id: string }>).map((value) => value.id),
      );
    }
  });
  await assembleLoadedThreadHistory({
    rpc,
    id,
    thread: metadata(),
    turns: structuredClone(input.initial),
    ...(input.sideChat ? { sideChat: input.sideChat } : {}),
    liveTurns: () => {
      liveReads += 1;
      if (liveReads === 2) {
        // 最终读取时排队真实 apply：旧 async merge → caller await → install 会让事件先落到
        // provisional 再被旧 merged 覆盖；同步 install 后事件则更新已安装的同一个 state。
        queueMicrotask(() => {
          for (const event of input.events) pending.push(store.apply(event));
        });
      }
      return state.thread.turns as unknown[];
    },
    assertAvailable: () => assert.equal(store.isDeleted(id), false),
    install: (loaded) => {
      installations += 1;
      return store.installLoadedThread(
        id,
        loaded,
        input.sideChat ? { sideChat: input.sideChat } : {},
      );
    },
  });
  assert.equal(liveReads, 2, "race probe must hit hydration and final live reads");
  assert.equal(pending.length, input.events.length, "queued native events must actually run");
  await Promise.all(pending);
  assert.equal(installations, 1, "history assembly publishes readiness exactly once");
  assert.equal(store.getLoaded(id), state);
  return { state, store, calls, loadedPublications };
}

test("cold history assembly retains a native turn queued between final read and installation", async () => {
  const h = await assembleWithQueuedEvents({
    initial: [turn("old", "completed")],
    events: [{ method: "turn/started", params: { threadId: id, turn: turn("new") } }],
  });
  assert.deepEqual(
    (h.state.thread.turns as Array<{ id: string }>).map((value) => value.id),
    ["old", "new"],
  );
  assert.deepEqual(h.loadedPublications, [["old"], ["old", "new"]]);
});

test("cold history assembly retains a terminal update queued at the installation boundary", async () => {
  const h = await assembleWithQueuedEvents({
    initial: [turn("old")],
    events: [
      {
        method: "turn/completed",
        params: { threadId: id, turn: { ...turn("old", "completed"), completedAt: 200 } },
      },
    ],
  });
  assert.equal((h.state.thread.turns as Array<{ status: string }>)[0]?.status, "completed");
  assert.equal(h.loadedPublications.length, 2);
});

test("side-chat cold assembly retains own events without hydrating inherited replay", async () => {
  const sideChat: SelectionSideChatBoundary = {
    parentThreadId: "parent",
    inheritedTurnIds: new Set(["inherited"]),
  };
  const h = await assembleWithQueuedEvents({
    initial: [turn("inherited", "inProgress", "notLoaded")],
    sideChat,
    events: [
      {
        method: "turn/completed",
        params: {
          threadId: id,
          turn: {
            ...turn("inherited", "completed"),
            items: [{ type: "agentMessage", id: "hidden-item", text: "inherited-body" }],
          },
        },
      },
      {
        method: "turn/completed",
        params: {
          threadId: id,
          turn: {
            ...turn("own", "completed"),
            items: [{ type: "agentMessage", id: "own-item", text: "own-body" }],
          },
        },
      },
    ],
  });
  const turns = h.state.thread.turns as Array<{
    id: string;
    status: string;
    itemsView: string;
    items: unknown[];
  }>;
  assert.equal(turns[0]?.status, "completed");
  assert.equal(turns[0]?.itemsView, "notLoaded");
  assert.deepEqual(turns[0]?.items, []);
  assert.equal(turns[1]?.id, "own");
  assert.equal(turns[1]?.itemsView, "full");
  assert.deepEqual(h.calls, [], "inherited replay never triggers items/list");
  const snapshot = projectThread(h.state.thread, {
    workspacePath: "/work",
    logEpoch: h.state.epoch,
    seq: h.state.seq,
    revision: h.state.revision,
    hiddenTurnIds: sideChat.inheritedTurnIds,
  });
  assert.ok(snapshot.rows.window.some((row) => row.turnId === "own"));
  assert.equal(
    snapshot.rows.window.some((row) => row.turnId === "inherited"),
    false,
  );
  assert.equal(h.loadedPublications.length, 3);
});
