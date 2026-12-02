import assert from "node:assert/strict";
import test from "node:test";
import {
  SELECTION_SIDE_CHAT_THREAD_SOURCE,
  resolveSelectionSideChatBoundary,
  selectionSideChatOwnTurns,
  selectionSideChatParentId,
} from "../src/selection-side-chat.js";
import { hydrateSelectedNativeTurns, paginateNativeRows } from "../src/native-paging.js";
import type { CodexRpcPort } from "../src/contract.js";

/** 回归依据：spec codex-selection-side-chat「继承历史裁剪与创建快路径」「按需正文」。 */
function port(read: (method: string, params: Record<string, unknown>) => unknown): CodexRpcPort {
  return {
    async request<T>(method: string, params?: unknown): Promise<T> {
      return read(method, (params ?? {}) as Record<string, unknown>) as T;
    },
    async respond() {},
    async respondError() {},
  };
}

function child(overrides: Record<string, unknown> = {}) {
  return {
    id: "child-1",
    cwd: "/workspace",
    threadSource: SELECTION_SIDE_CHAT_THREAD_SOURCE,
    forkedFromId: "parent-1",
    turns: [
      { id: "turn-1", itemsView: "notLoaded", items: [], status: "completed" },
      { id: "own-1", itemsView: "notLoaded", items: [], status: "completed" },
    ],
    ...overrides,
  };
}

test("可裁剪 child 身份只由持久化标记与 forkedFromId 决定", () => {
  assert.equal(selectionSideChatParentId(child()), "parent-1");
  // 标记在但 forkedFromId 缺失/空串：身份成立却无法求交，必须 fail-open 而不是猜测隐藏。
  assert.equal(selectionSideChatParentId(child({ forkedFromId: undefined })), undefined);
  assert.equal(selectionSideChatParentId(child({ forkedFromId: "" })), undefined);
  assert.equal(selectionSideChatParentId(child({ threadSource: "codez_project:1" })), undefined);
});

test("冷父线程只求交 turn id：父分页只读元数据，不读继承正文", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const rpc = port((method, params) => {
    calls.push({ method, params });
    if (method === "thread/turns/list") {
      assert.equal(params.threadId, "parent-1");
      return {
        data: [
          { id: "turn-1", itemsView: "notLoaded", items: [] },
          { id: "parent-only", itemsView: "notLoaded", items: [] },
        ],
        nextCursor: null,
      };
    }
    throw new Error(`unexpected ${method}`);
  });

  const boundary = await resolveSelectionSideChatBoundary(rpc, child());
  assert.equal(boundary?.parentThreadId, "parent-1");
  // 继承集合 = child turns ∩ 父 turns；父之后的新增轮不属于 child。
  assert.deepEqual([...(boundary?.inheritedTurnIds ?? [])], ["turn-1"]);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["thread/turns/list"],
  );
  assert.deepEqual(calls[0]!.params, {
    threadId: "parent-1",
    sortDirection: "asc",
    itemsView: "notLoaded",
    cursor: undefined,
    limit: 100,
  });
});

test("父线程已在内存时求交不再发起任何原生读取", async () => {
  const calls: string[] = [];
  const rpc = port((method) => {
    calls.push(method);
    throw new Error(`unexpected ${method}`);
  });
  const boundary = await resolveSelectionSideChatBoundary(rpc, child(), [
    { id: "turn-1", itemsView: "full", items: [] },
  ]);
  assert.deepEqual([...(boundary?.inheritedTurnIds ?? [])], ["turn-1"]);
  assert.deepEqual(calls, []);
});

test("父读取失败保持 fail-open：不裁剪、不猜测隐藏", async () => {
  const rpc = port((method) => {
    if (method === "thread/turns/list") throw new Error("parent gone");
    throw new Error(`unexpected ${method}`);
  });
  assert.equal(await resolveSelectionSideChatBoundary(rpc, child()), undefined);
  // 非 child 线程（无标记）不产生边界。
  assert.equal(
    await resolveSelectionSideChatBoundary(rpc, {
      id: "plain",
      forkedFromId: "parent-1",
    }),
    undefined,
  );
});

test("自有轮判定：继承集合外的轮一律自有，无边界时全部自有", () => {
  const boundary = {
    parentThreadId: "parent-1",
    inheritedTurnIds: new Set(["turn-1"]),
  };
  assert.deepEqual(
    selectionSideChatOwnTurns(child().turns, boundary).map((turn) => (turn as { id: string }).id),
    ["own-1"],
  );
  assert.equal(selectionSideChatOwnTurns(child().turns, undefined).length, 2);
  assert.equal(
    selectionSideChatOwnTurns(child().turns, {
      parentThreadId: "parent-1",
      inheritedTurnIds: new Set(),
    }).length,
    2,
  );
});

test("按需正文只补齐选中轮：继承轮保留元数据、已 full 轮不重读", async () => {
  const reads: Array<{
    method: string;
    turnId?: unknown;
    itemsView?: unknown;
  }> = [];
  const turns = [
    {
      id: "inherited-1",
      itemsView: "notLoaded",
      items: [],
      status: "completed",
    },
    {
      id: "own-1",
      itemsView: "notLoaded",
      status: "completed",
      items: [{ id: "partial", type: "agentMessage" }],
    },
    {
      id: "own-2",
      itemsView: "full",
      status: "completed",
      items: [{ id: "kept", type: "agentMessage" }],
    },
  ];
  const rpc = port((method, params) => {
    reads.push({ method, turnId: params.turnId, itemsView: params.itemsView });
    if (method === "thread/turns/list") return { data: turns, nextCursor: null };
    assert.equal(method, "thread/items/list");
    return {
      data: [
        {
          turnId: params.turnId,
          item: { id: "partial", type: "agentMessage", text: "full" },
        },
        {
          turnId: params.turnId,
          item: { id: "extra", type: "agentMessage", text: "extra" },
        },
      ],
      nextCursor: null,
    };
  });

  const metadata = await paginateNativeRows(
    rpc,
    "thread/turns/list",
    { threadId: "child-1", sortDirection: "asc", itemsView: "notLoaded" },
    "history",
  );
  const inherited = new Set(["inherited-1"]);
  const hydrated = await hydrateSelectedNativeTurns(
    rpc,
    "child-1",
    metadata,
    (turn) => !inherited.has(String(turn.id)),
  );

  // 继承轮原样保留 notLoaded 元数据（同一引用），自有轮补齐为 full。
  assert.equal(hydrated[0], metadata[0]);
  assert.equal((hydrated[0] as { itemsView: string }).itemsView, "notLoaded");
  assert.deepEqual(hydrated[1], {
    id: "own-1",
    itemsView: "full",
    status: "completed",
    // 元数据页已携带的 item 用完整读取覆盖同 id 项，并保留新增项顺序。
    items: [
      { id: "partial", type: "agentMessage", text: "full" },
      { id: "extra", type: "agentMessage", text: "extra" },
    ],
  });
  assert.equal(hydrated[2], metadata[2], "already full turns are never reread");
  assert.deepEqual(
    reads.filter((read) => read.method === "thread/items/list").map((read) => read.turnId),
    ["own-1"],
  );
});

test("按需正文在删除后停止，不返回半成品历史", async () => {
  let available = true;
  const rpc = port((method, params) => {
    if (method === "thread/items/list") {
      available = false;
      return {
        data: [{ turnId: params.turnId, item: { id: "i", type: "agentMessage" } }],
      };
    }
    throw new Error(`unexpected ${method}`);
  });
  await assert.rejects(
    hydrateSelectedNativeTurns(
      rpc,
      "child-1",
      [
        { id: "own-1", itemsView: "notLoaded", items: [] },
        { id: "own-2", itemsView: "notLoaded", items: [] },
      ],
      () => true,
      () => {
        if (!available) throw new Error("Thread was deleted; refresh the session list");
      },
    ),
    /Thread was deleted/,
  );
});

test("分页观测只上报行数，供创建阶段安全聚合计数", async () => {
  const pages: number[] = [];
  const turns = ["a", "b", "c"].map((id) => ({
    id,
    itemsView: "notLoaded",
    items: [],
  }));
  const rpc = port((method, params) => {
    assert.equal(method, "thread/turns/list");
    const start = params.cursor === undefined ? 0 : Number(params.cursor);
    const data = turns.slice(start, start + 2);
    return {
      data,
      nextCursor: start + data.length < turns.length ? String(start + 2) : null,
    };
  });
  const rows = await paginateNativeRows(
    rpc,
    "thread/turns/list",
    { threadId: "child-1", sortDirection: "asc", itemsView: "notLoaded" },
    "history",
    (count) => pages.push(count),
  );
  assert.deepEqual(rows, turns);
  assert.deepEqual(pages, [2, 1]);
});
