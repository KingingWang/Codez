import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ThreadStateStore } from "../src/thread-state.js";
import { assembleLoadedThreadHistory } from "../src/thread-load.js";
import { projectThread } from "../src/projection.js";
import { SELECTION_SIDE_CHAT_THREAD_SOURCE } from "../src/selection-side-chat.js";
import type { CodexRpcPort } from "../src/contract.js";
import type { CodexThread, CodexTurn } from "../src/codex-types.js";

/**
 * 辅助对话 child 的冷加载与回放回归（spec: codex-selection-side-chat）：
 * 继承正文由原生拥有，冷加载只读元数据、只补自有轮；回放只合并继承轮生命周期；
 * 历史收尾的最终 live 读取与原子安装之间不得出现 await 缝隙。
 */
function port(
  read: (method: string, params: Record<string, unknown>) => unknown | Promise<unknown>,
): CodexRpcPort {
  return {
    async request<T>(method: string, params?: unknown): Promise<T> {
      return (await read(method, (params ?? {}) as Record<string, unknown>)) as T;
    },
    async respond() {},
    async respondError() {},
  };
}

const ownTurn = (id: string, text: string): CodexTurn => ({
  id,
  itemsView: "full",
  status: "completed",
  error: null,
  startedAt: 200,
  completedAt: 201,
  items: [
    {
      type: "userMessage",
      id: `${id}-user`,
      clientId: `${id}-command`,
      content: [{ type: "text", text, text_elements: [] }],
    },
  ],
});

function childThread(
  turns: readonly CodexTurn[],
  extra: Record<string, unknown> = {},
): CodexThread {
  return {
    id: "child-1",
    preview: "Side chat",
    name: null,
    modelProvider: "openai",
    model: null,
    reasoningEffort: null,
    cwd: "/workspace",
    createdAt: 100,
    updatedAt: 120,
    status: { type: "idle" },
    forkedFromId: "parent-1",
    threadSource: SELECTION_SIDE_CHAT_THREAD_SOURCE,
    turns: [...turns],
    ...extra,
  } as CodexThread;
}

/** 原生 notLoaded 视图：保留编号/状态/时间，正文留在 rollout。 */
const metadata = (turns: readonly CodexTurn[]): CodexTurn[] =>
  turns.map((turn) => ({ ...turn, itemsView: "notLoaded" as const, items: [] }));

test("history assembly keeps the final live read and install in one synchronous block", async () => {
  // 旧形态（最终 merge 在 helper 内、安装在 await 之后的调用方）里，排队中的微任务会落在
  // 缝隙中改写 live turns，再被旧分页结果覆盖。这里直接断言缝隙不存在。
  const live: unknown[] = [{ id: "a", itemsView: "full", items: [], status: "completed" }];
  let reads = 0;
  let gap: string | undefined;
  const result = await assembleLoadedThreadHistory({
    rpc: port(() => {
      throw new Error("no native read is expected");
    }),
    id: "t1",
    thread: { id: "t1", turns: [] },
    turns: live,
    liveTurns: () => {
      reads += 1;
      gap = undefined;
      Promise.resolve().then(() => {
        gap = `microtask ran after live read #${reads}`;
      });
      return live;
    },
    assertAvailable: () => {},
    install: (thread) => {
      assert.equal(gap, undefined, "install must not be separated from the final live read");
      assert.deepEqual(thread.turns, live);
      return "installed";
    },
  });
  assert.equal(result, "installed");
  assert.ok(reads >= 2, "hydration scan and final merge both read live turns");
});

test("cold load reads child and parent metadata only and skips the rollout scan without own turns", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codez-side-chat-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
  });
  // rollout 文件不存在：只有真的执行问答扫描才会失败，可据此判定扫描是否被跳过。
  const missingRollout = join(home, "sessions", "missing-child.jsonl");
  const inherited = ownTurn("turn-1", "inherited question");
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const rpc = port((method, params) => {
    calls.push({ method, params });
    if (method === "thread/read" || method === "thread/resume")
      return { thread: childThread([inherited], { path: missingRollout }) };
    if (method === "thread/turns/list") {
      const rows =
        params.threadId === "child-1" ? [inherited] : [{ id: "turn-1" }, { id: "parent-only" }];
      return {
        data: params.itemsView === "notLoaded" ? metadata(rows as CodexTurn[]) : rows,
        nextCursor: null,
      };
    }
    if (method === "thread/queue/list") return { data: [], nextCursor: null };
    throw new Error(`unexpected ${method}`);
  });

  const store = new ThreadStateStore(rpc, "/workspace");
  // 没有自有轮：跳过整份 rollout 的问答扫描，缺失文件不影响冷加载。
  const state = await store.ensure("child-1");
  assert.deepEqual([...state.sideChat!.inheritedTurnIds], ["turn-1"]);
  assert.deepEqual(
    calls
      .filter((call) => call.method === "thread/turns/list")
      .map((call) => [call.params.threadId, call.params.itemsView]),
    [
      ["child-1", "notLoaded"],
      ["parent-1", "notLoaded"],
    ],
    "child 与父都只读元数据",
  );
  assert.deepEqual(
    calls.filter((call) => call.method === "thread/items/list"),
    [],
    "继承正文不进 bridge",
  );
  assert.equal((state.thread.turns as CodexTurn[])[0]!.itemsView, "notLoaded");

  // 已有自有轮：保留问答扫描（不承诺消除其全部 IO），缺失 rollout 如实失败。
  calls.length = 0;
  const ownRpc = port((method, params) => {
    calls.push({ method, params });
    if (method === "thread/read" || method === "thread/resume")
      return {
        thread: childThread([inherited, ownTurn("own-1", "own")], { path: missingRollout }),
      };
    if (method === "thread/turns/list") {
      const rows =
        params.threadId === "child-1" ? [inherited, ownTurn("own-1", "own")] : [{ id: "turn-1" }];
      return {
        data: params.itemsView === "notLoaded" ? metadata(rows as CodexTurn[]) : rows,
        nextCursor: null,
      };
    }
    if (method === "thread/items/list")
      return {
        data: ownTurn("own-1", "own").items.map((item) => ({ turnId: params.turnId, item })),
        nextCursor: null,
      };
    if (method === "thread/queue/list") return { data: [], nextCursor: null };
    throw new Error(`unexpected ${method}`);
  });
  const ownStore = new ThreadStateStore(ownRpc, "/workspace");
  await assert.rejects(ownStore.ensure("child-1"), /missing-child\.jsonl|ENOENT/);
  assert.deepEqual(
    calls.filter((call) => call.method === "thread/items/list").map((call) => call.params.turnId),
    ["own-1"],
    "只补齐自有轮正文",
  );
});

test("replay of inherited turns merges lifecycle metadata but never accumulates bodies", async () => {
  const inherited = ownTurn("turn-1", "inherited");
  const itemReads: unknown[] = [];
  const child = childThread([inherited]);
  const rpc = port((method, params) => {
    if (method === "thread/read" || method === "thread/resume") return { thread: child };
    if (method === "thread/turns/list") {
      const rows = params.threadId === "child-1" ? [inherited] : [{ id: "turn-1" }];
      return {
        data: params.itemsView === "notLoaded" ? metadata(rows as CodexTurn[]) : rows,
        nextCursor: null,
      };
    }
    if (method === "thread/items/list") {
      itemReads.push(params.turnId);
      return { data: [], nextCursor: null };
    }
    if (method === "thread/queue/list") return { data: [], nextCursor: null };
    throw new Error(`unexpected ${method}`);
  });
  const store = new ThreadStateStore(rpc, "/workspace");
  const state = await store.ensure("child-1");
  const turns = () => state.thread.turns as CodexTurn[];
  assert.deepEqual(itemReads, []);

  // 继承轮的 item 生命周期、流式 delta 与 plan 更新都不进投影缓存。
  await store.apply({
    method: "item/completed",
    params: {
      threadId: "child-1",
      turnId: "turn-1",
      item: { type: "agentMessage", id: "leak", text: "inherited body", phase: "final_answer" },
    },
  });
  await store.apply({
    method: "item/agentMessage/delta",
    params: { threadId: "child-1", turnId: "turn-1", itemId: "leak", delta: "more" },
  });
  await store.apply({
    method: "turn/plan/updated",
    params: {
      threadId: "child-1",
      turnId: "turn-1",
      plan: [{ step: "inherited step", status: "in_progress" }],
    },
  });
  assert.deepEqual(turns()[0]!.items, []);
  assert.equal(turns()[0]!.itemsView, "notLoaded");
  assert.deepEqual(itemReads, [], "继承轮不触发正文补读");

  // 生命周期元数据仍合并：终态与时间更新，正文仍不补读、不积累。
  await store.apply({
    method: "turn/completed",
    params: {
      threadId: "child-1",
      turn: {
        id: "turn-1",
        status: "completed",
        itemsView: "summary",
        items: [{ type: "agentMessage", id: "leak2", text: "body", phase: "final_answer" }],
        startedAt: 200,
        completedAt: 999,
        error: null,
      },
    },
  });
  assert.equal(turns()[0]!.status, "completed");
  assert.equal(turns()[0]!.completedAt, 999);
  assert.deepEqual(turns()[0]!.items, []);
  assert.equal(turns()[0]!.itemsView, "notLoaded");
  assert.deepEqual(itemReads, []);

  // 终态保护：迟到的 inProgress 摘要不能把已终结的继承轮退回运行中。
  await store.apply({
    method: "turn/completed",
    params: {
      threadId: "child-1",
      turn: {
        id: "turn-1",
        status: "inProgress",
        itemsView: "notLoaded",
        items: [],
        startedAt: 200,
        completedAt: null,
        error: null,
      },
    },
  });
  assert.equal(turns()[0]!.status, "completed");
  assert.equal(turns()[0]!.completedAt, 999);

  // 自有轮的实时流不受影响：新轮落地为 full，并出现在可见行里。
  await store.apply({
    method: "turn/started",
    params: {
      threadId: "child-1",
      turn: {
        id: "own-9",
        status: "inProgress",
        itemsView: "full",
        items: [],
        startedAt: 300,
        completedAt: null,
        error: null,
      },
    },
  });
  await store.apply({
    method: "item/completed",
    params: {
      threadId: "child-1",
      turnId: "own-9",
      item: {
        type: "userMessage",
        id: "own-9-user",
        clientId: "cmd",
        content: [{ type: "text", text: "own input", text_elements: [] }],
      },
    },
  });
  const own = turns().find((turn) => turn.id === "own-9")!;
  assert.equal(own.itemsView, "full");
  assert.equal(own.items.length, 1);
  const snapshot = projectThread(state.thread as unknown as CodexThread, {
    workspacePath: "/workspace",
    hiddenTurnIds: state.sideChat!.inheritedTurnIds,
  });
  assert.deepEqual([...new Set(snapshot.rows.window.map((row) => row.turnId))], ["own-9"]);
  // 计划进度只来自非隐藏轮：继承轮的 plan item 从未落地，自有轮没有计划。
  assert.equal(snapshot.plan, null);
});

test("plan progress derives only from visible own turns while Plan mode config is inherited", () => {
  const planItem = {
    type: "planUpdate" as const,
    id: "plan-1",
    plan: [{ step: "inherited step", status: "in_progress" }],
  };
  const inherited: CodexTurn = { ...ownTurn("turn-1", "inherited"), items: [planItem] };
  const thread = childThread([inherited], {
    collaborationMode: {
      mode: "plan",
      settings: { model: null, reasoning_effort: null, developer_instructions: null },
    },
  });
  const hidden = new Set(["turn-1"]);
  assert.equal(
    projectThread(thread as unknown as CodexThread, {
      workspacePath: "/workspace",
      hiddenTurnIds: hidden,
    }).plan,
    null,
    "继承轮的计划不进辅助对话计划卡",
  );
  // 同一历史在不裁剪视图下仍有计划：差异只来自隐藏归属，不来自计划解析本身。
  assert.equal(
    projectThread(thread as unknown as CodexThread, { workspacePath: "/workspace" }).plan?.items
      .length,
    1,
  );
});
