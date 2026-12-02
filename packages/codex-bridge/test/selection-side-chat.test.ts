import assert from "node:assert/strict";
import test from "node:test";
import { projectSessionsIndex, projectThread } from "../src/projection.js";
import {
  SELECTION_SIDE_CHAT_BOUNDARY,
  SELECTION_SIDE_CHAT_THREAD_SOURCE,
} from "../src/selection-side-chat.js";
import type { CodexThread, CodexTurn } from "../src/codex-types.js";
import { ThreadStateStore } from "../src/thread-state.js";
import { CommandRouter } from "../src/commands.js";
import { formatBridgeStateDiagnostic, type BridgeStateDiagnostic } from "../src/diagnostics.js";
import {
  setup,
  cwd,
  workspaceId,
  sessionId,
  selection,
  textInput,
} from "./fixtures/commands-fixture.js";
import { threadFixture } from "./projection-fixtures.test.js";
import { MAX_FRAME_BYTES } from "../src/rpc-framing.js";
import { CodexTransportError } from "../src/rpc-errors.js";

function childFixture(): CodexThread {
  return {
    ...threadFixture(),
    id: "child-1",
    forkedFromId: sessionId,
    threadSource: SELECTION_SIDE_CHAT_THREAD_SOURCE,
    turns: structuredClone(threadFixture().turns),
  };
}

/**
 * 原生 `itemsView="notLoaded"` 视图：保留编号、状态与时间，正文留在 rollout。
 * 辅助对话快路径只允许读到这一层（spec: codex-selection-side-chat）。
 */
function metadataRows(turns: readonly CodexTurn[]): CodexTurn[] {
  return turns.map((turn) => ({ ...turn, itemsView: "notLoaded" as const, items: [] }));
}

/** 按 threadId 分发的 read/resume/turns 处理器：parent 与 child 各自独立。 */
function scopeHandlers(h: Awaited<ReturnType<typeof setup>>, child: CodexThread) {
  const parent = h.authority.thread;
  h.rpc.handlers.set("thread/read", (p) => ({
    thread: p.threadId === child.id ? child : parent,
  }));
  h.rpc.handlers.set("thread/resume", (p) => ({
    thread: p.threadId === child.id ? child : parent,
  }));
  h.rpc.handlers.set("thread/turns/list", (p) => {
    const turns = p.threadId === child.id ? child.turns : parent.turns;
    return {
      data: p.itemsView === "notLoaded" ? metadataRows(turns) : turns,
      nextCursor: null,
    };
  });
  // 继承正文只在显式按需读取时出现；快路径与首发都不应走到这里。
  h.rpc.handlers.set("thread/items/list", (p) => {
    const turns = p.threadId === child.id ? child.turns : parent.turns;
    const turn = turns.find((candidate) => candidate.id === p.turnId);
    return {
      data: (turn?.items ?? []).map((item) => ({ turnId: p.turnId, item })),
      nextCursor: null,
    };
  });
  h.rpc.handlers.set("thread/queue/list", () => ({
    data: [],
    nextCursor: null,
  }));
}

test("createSelectionSideSession forks with persistent marker and hides inherited history", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));

  const ack = await h.execute(h.command("createSelectionSideSession", {}, "cmd-side-1"));
  assert.equal(ack.status, "accepted");
  assert.deepEqual(ack.result, {
    type: "createSelectionSideSession",
    sessionId: child.id,
  });
  assert.deepEqual(h.rpc.params("thread/fork"), [
    {
      threadId: sessionId,
      threadSource: SELECTION_SIDE_CHAT_THREAD_SOURCE,
      excludeTurns: true,
    },
  ]);

  // child 分页历史与父缓存求交：fork 保留源 turn id。
  const state = h.store.get(child.id);
  assert.equal(state?.sideChat?.parentThreadId, sessionId);
  assert.deepEqual([...(state?.sideChat?.inheritedTurnIds ?? [])], ["turn-1"]);
  assert.deepEqual(
    h.rpc.calls.map((call) => call.method),
    ["thread/fork", "thread/turns/list"],
    "hot creation must page child history and reuse parent turns without read/resume/queue RPCs",
  );

  // 投影跳过继承历史：child 自有内容为空时 snapshot 无行。
  const snapshot = projectThread(h.store.get(child.id)!.thread as unknown as CodexThread, {
    workspacePath: cwd,
    hiddenTurnIds: state!.sideChat!.inheritedTurnIds,
  });
  assert.equal(snapshot.rows.window.length, 0);
  assert.equal(snapshot.rows.firstRowId, null);

  // 任务列表隐藏 child（sessions-index 与原生 threadSource 判定）。
  const index = projectSessionsIndex([h.authority.thread, child], {
    workspacePath: cwd,
    workspaceId,
    logEpoch: "epoch-1",
  });
  assert.deepEqual(
    index.sessions.map((session) => session.sessionId),
    [sessionId],
  );
});

test("large side chat history keeps inherited bodies native: one fork, metadata-only paging", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  const template = child.turns[0]!;
  const text = "x".repeat(2 * 1024 * 1024);
  child.turns = Array.from({ length: 18 }, (_, index) => ({
    ...template,
    id: `inherited-${index}`,
    items: [
      {
        type: "agentMessage" as const,
        id: `message-${index}`,
        text,
        phase: "final_answer" as const,
      },
    ],
  }));
  h.store.get(sessionId)!.thread.turns = child.turns;
  scopeHandlers(h, child);
  let forks = 0;
  h.rpc.handlers.set("thread/fork", (p) => {
    forks += 1;
    // 原生已经创建 child 后才序列化响应；超限不能靠重发 fork 补救。
    if (p.excludeTurns !== true)
      throw new CodexTransportError("LIMIT", "Codex response frame exceeds size limit");
    return { thread: { ...child, turns: [] } };
  });
  h.rpc.handlers.set("thread/turns/list", (p) => {
    assert.equal(p.threadId, child.id, "the hot path must not reread parent history");
    // 快路径只允许元数据分页：完整正文回包会超过 32 MiB 单帧上限而被丢弃。
    assert.equal(p.itemsView, "notLoaded");
    const rows = metadataRows(child.turns);
    const offset = p.cursor ? Number(p.cursor) : 0;
    const data = rows.slice(offset, offset + Number(p.limit));
    const next = offset + data.length;
    return { data, nextCursor: next < rows.length ? String(next) : null };
  });
  h.rpc.handlers.set("thread/items/list", () => {
    throw new Error("inherited bodies must not be read on the creation fast path");
  });
  // 同一历史的完整回包超过单帧上限，元数据回包远低于上限：这是快路径成立的物理前提。
  assert.ok(Buffer.byteLength(JSON.stringify({ data: child.turns })) > MAX_FRAME_BYTES);
  assert.ok(
    Buffer.byteLength(JSON.stringify({ data: metadataRows(child.turns) })) < MAX_FRAME_BYTES,
  );

  const ack = await h.execute(h.command("createSelectionSideSession", {}, "cmd-side-large"));
  assert.equal(ack.status, "accepted");
  assert.equal(forks, 1);
  const state = h.store.get(child.id)!;
  // 原生完整保留 inherited turn/item；bridge 只驻留元数据（编号、状态、时间）。
  assert.deepEqual(state.thread.turns, metadataRows(child.turns));
  assert.deepEqual(
    [...state.sideChat!.inheritedTurnIds],
    child.turns.map((turn) => turn.id),
  );
  assert.deepEqual(h.rpc.params("thread/items/list"), []);
  assert.equal(
    projectThread(state.thread as unknown as CodexThread, {
      workspacePath: cwd,
      hiddenTurnIds: state.sideChat!.inheritedTurnIds,
    }).rows.window.length,
    0,
  );
  assert.equal((await h.store.ensure(child.id)).thread, state.thread);

  const send = await h.execute(
    h.command("sendText", { text: "Only answer this question" }, "cmd-side-large-send", child.id),
  );
  assert.equal(send.status, "accepted");
  const input = h.rpc.params("turn/start")[0]!.input as { text: string }[];
  assert.equal(input[0]!.text, `${SELECTION_SIDE_CHAT_BOUNDARY}\n\nOnly answer this question`);
  // 首发不把全量读取延后：隐藏历史仍然一次都没被读过正文。
  assert.deepEqual(h.rpc.params("thread/items/list"), []);
});

test("side chat history read failure and command replay do not repeat the native fork", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  h.rpc.handlers.set("thread/fork", () => ({
    thread: { ...child, turns: [] },
  }));
  h.rpc.handlers.set("thread/turns/list", () => {
    throw new Error("history unavailable");
  });
  const command = h.command("createSelectionSideSession", {}, "cmd-side-read-failed");
  const ack = await h.execute(command);
  assert.equal(ack.status, "failed");
  assert.equal(ack.message, "history unavailable");
  assert.deepEqual(await h.execute(command), ack);
  assert.equal(h.rpc.params("thread/fork").length, 1);
  assert.equal(h.store.getLoaded(child.id), undefined);
});

test("createSelectionSideSession with firstInput starts child turn with boundary instruction", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));
  const started: unknown[] = [];
  h.rpc.handlers.set("turn/start", (p) => {
    started.push(p);
    const turn = {
      id: "child-turn-1",
      itemsView: "full",
      status: "completed",
      items: [],
      startedAt: 200,
      completedAt: 201,
      error: null,
    };
    child.turns = [...child.turns, turn as CodexThread["turns"][number]];
    return { turn };
  });

  const ack = await h.execute(
    h.command(
      "createSelectionSideSession",
      { firstInput: { text: "解释这段代码", modelSelection: selection } },
      "cmd-side-2",
    ),
  );
  assert.equal(ack.status, "accepted");
  assert.equal(ack.result?.type, "createSelectionSideSession");
  assert.equal(ack.result?.sessionId, child.id);
  assert.equal(ack.result?.input?.delivery, "startNow");

  // firstInput 只落 child：turn/start 目标是 child，且文本以边界指令开头。
  assert.equal(started.length, 1);
  const params = started[0] as {
    threadId: string;
    input: { text: string }[];
    model?: string;
  };
  assert.equal(params.threadId, child.id);
  assert.ok(params.input[0]!.text.startsWith(`${SELECTION_SIDE_CHAT_BOUNDARY}\n\n`));
  assert.ok(params.input[0]!.text.endsWith("解释这段代码"));
  // modelSelection 经 selectionOverrides 下发到首个 turn。
  assert.equal(params.model, selection.modelId);

  // firstInput 已是首条自有输入：后续 sendText 不再重复拼接边界指令。
  const send = await h.execute(h.command("sendText", { text: "第二句" }, "cmd-side-3", child.id));
  assert.equal(send.status, "accepted");
  const second = (started[1] as { input: { text: string }[] }).input[0]!.text;
  assert.equal(second, "第二句");
});

test("sendText prepends boundary on first own input of an existing side chat", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));
  // 空副屏入口（无 firstInput）：首条输入来自之后的 sendText。
  const ack = await h.execute(h.command("createSelectionSideSession", {}, "cmd-side-4"));
  assert.equal(ack.status, "accepted");

  h.rpc.handlers.set("turn/start", () => {
    const turn = {
      id: `own-${child.turns.length}`,
      itemsView: "full",
      status: "completed",
      items: [],
      startedAt: 300,
      completedAt: 301,
      error: null,
    };
    child.turns = [...child.turns, turn as CodexThread["turns"][number]];
    return { turn };
  });
  const first = await h.execute(h.command("sendText", { text: "第一句" }, "cmd-side-5", child.id));
  assert.equal(first.status, "accepted");
  const firstText = (h.rpc.params("turn/start")[0] as { input: { text: string }[] }).input[0]!.text;
  assert.ok(firstText.startsWith(`${SELECTION_SIDE_CHAT_BOUNDARY}\n\n第一句`));

  const second = await h.execute(h.command("sendText", { text: "第二句" }, "cmd-side-6", child.id));
  assert.equal(second.status, "accepted");
  const secondText = (h.rpc.params("turn/start")[1] as { input: { text: string }[] }).input[0]!
    .text;
  assert.equal(secondText, "第二句");
});

test("createSelectionSideSession is allowed on a writer-conflict read-only parent", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));
  // writer-conflict 只读：fork 不取源写锁，与 forkAssistant 同一逃生通道。
  h.store.get(sessionId)!.readOnly = "writer-conflict";
  const ack = await h.execute(h.command("createSelectionSideSession", {}, "cmd-side-7"));
  assert.equal(ack.status, "accepted");
  assert.ok(ack.result?.type === "createSelectionSideSession");
  assert.equal(ack.result.sessionId, child.id);
});

test("parent turns/list failure fails open without trimming on a cold start", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/turns/list", (p) => {
    if (p.threadId === child.id)
      return {
        data: p.itemsView === "notLoaded" ? metadataRows(child.turns) : child.turns,
        nextCursor: null,
      };
    throw new Error("parent gone");
  });
  // 重启后的真冷启动：store 里没有任何已建立边界，父不可读 → fail-open 完整加载、不裁剪。
  const cold = new ThreadStateStore(h.rpc, cwd);
  const state = await cold.ensure(child.id);
  assert.equal(state.sideChat, undefined);
  assert.deepEqual(state.thread.turns, child.turns, "fail-open must load complete bodies");
});

test("an established boundary survives parent deletion without rereading the parent", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));
  const ack = await h.execute(h.command("createSelectionSideSession", {}, "cmd-side-8"));
  assert.equal(ack.status, "accepted");
  h.store.remove(sessionId);
  h.rpc.calls.length = 0;
  // 已建立的集合不随父删除/新增/revert 改写：重载复用 store 缓存，不再读父元数据。
  const state = await h.store.reloadAfterHistoryChange(child.id);
  assert.deepEqual([...(state.sideChat?.inheritedTurnIds ?? [])], ["turn-1"]);
  assert.deepEqual(
    h.rpc.params("thread/turns/list").map((p) => p.threadId),
    [child.id],
  );
  assert.deepEqual(h.rpc.params("thread/items/list"), []);
});

test("creation hydrates only own turns and publishes boundary together with loaded", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  const own: CodexTurn = {
    id: "own-1",
    itemsView: "full",
    status: "completed",
    error: null,
    startedAt: 150,
    completedAt: 151,
    items: [
      {
        type: "userMessage",
        id: "own-user",
        clientId: "cmd-own",
        content: [{ type: "text", text: "own question", text_elements: [] }],
      },
    ],
  };
  child.turns = [...child.turns, own];
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));
  // 订阅者视角：一旦 child 对快照可见（loaded），裁剪边界必须已经在同一状态上。
  const publishedUnbounded: boolean[] = [];
  const off = h.store.onChange((id) => {
    if (id !== child.id) return;
    const state = h.store.getLoaded(child.id);
    if (state) publishedUnbounded.push(state.sideChat === undefined);
  });

  const ack = await h.execute(h.command("createSelectionSideSession", {}, "cmd-side-own"));
  off();
  assert.equal(ack.status, "accepted");
  assert.deepEqual(publishedUnbounded, [false], "loaded child published without its boundary");
  // 只有自有轮补正文；继承轮保留元数据。
  assert.deepEqual(
    h.rpc.params("thread/items/list").map((p) => p.turnId),
    ["own-1"],
  );
  const state = h.store.get(child.id)!;
  assert.deepEqual([...state.sideChat!.inheritedTurnIds], ["turn-1"]);
  const turns = state.thread.turns as CodexTurn[];
  assert.equal(turns[0]!.itemsView, "notLoaded");
  assert.deepEqual(turns[0]!.items, []);
  assert.equal(turns[1]!.itemsView, "full");
  assert.deepEqual(turns[1]!.items, own.items);
  // 可见行只来自自有轮。
  const snapshot = projectThread(state.thread as unknown as CodexThread, {
    workspacePath: cwd,
    hiddenTurnIds: state.sideChat!.inheritedTurnIds,
  });
  assert.deepEqual([...new Set(snapshot.rows.window.map((row) => row.turnId))], ["own-1"]);
});

test("creation emits one closed aggregate diagnostic and a throwing sink cannot affect the ACK", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));
  const diagnostics: BridgeStateDiagnostic[] = [];
  const router = new CommandRouter({
    ...h.context,
    onSideChatCreation: (diagnostic) => {
      diagnostics.push(diagnostic);
      throw new Error("stderr unavailable");
    },
  });

  const ack = await router.execute(h.command("createSelectionSideSession", {}, "cmd-side-diag"));
  assert.equal(ack.status, "accepted", "diagnostic failures must not affect the ACK");
  assert.equal(diagnostics.length, 1, "每次创建只记录一份聚合诊断");
  const diagnostic = diagnostics[0] as Extract<BridgeStateDiagnostic, { kind: "sideChatCreation" }>;
  assert.equal(diagnostic.kind, "sideChatCreation");
  assert.equal(diagnostic.outcome, "accepted");
  assert.equal(diagnostic.inheritedTurns, 1);
  assert.equal(diagnostic.ownTurns, 0);
  assert.equal(diagnostic.metadataPages, 1);
  assert.equal(diagnostic.firstInputMs, 0);
  for (const value of [
    diagnostic.forkMs,
    diagnostic.metadataMs,
    diagnostic.registrationMs,
    diagnostic.totalMs,
  ])
    assert.ok(Number.isFinite(value) && value >= 0);
  // 闭合聚合：不含会话/命令 ID、正文、路径或凭据。
  assert.doesNotMatch(JSON.stringify(diagnostic), /child-1|thread-1|cmd-side-diag|workspace/);
  assert.ok(
    formatBridgeStateDiagnostic(diagnostic).startsWith(
      "Codex desktop bridge state: sideChatCreation; outcome=accepted;",
    ),
  );
});

test("failed creation reports outcome=failed exactly once", async (t) => {
  const h = await setup(t);
  const child = childFixture();
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: { ...child, turns: [] } }));
  h.rpc.handlers.set("thread/turns/list", (p) => {
    if (p.threadId === child.id) throw new Error("history unavailable");
    throw new Error("parent gone");
  });
  const diagnostics: BridgeStateDiagnostic[] = [];
  const router = new CommandRouter({
    ...h.context,
    onSideChatCreation: (diagnostic) => diagnostics.push(diagnostic),
  });

  const ack = await router.execute(h.command("createSelectionSideSession", {}, "cmd-side-fail"));
  assert.equal(ack.status, "failed");
  assert.equal(ack.message, "history unavailable");
  assert.equal(diagnostics.length, 1);
  const diagnostic = diagnostics[0] as Extract<BridgeStateDiagnostic, { kind: "sideChatCreation" }>;
  assert.equal(diagnostic.outcome, "failed");
  assert.equal(diagnostic.inheritedTurns, 0);
  assert.equal(diagnostic.ownTurns, 0);
  assert.equal(h.store.getLoaded(child.id), undefined, "failed creation must not register");
});

test("createSelectionSideSession inherits parent active model, provider, effort and mode when fork response omits runtime overrides", async (t) => {
  const h = await setup(t);
  const parent = h.store.get(sessionId)!;
  parent.thread.model = "glm-5.3";
  parent.thread.modelProvider = "ollama1";
  parent.thread.reasoningEffort = "high";
  parent.thread.collaborationMode = {
    mode: "plan",
    settings: {
      model: "glm-5.3",
      reasoning_effort: "high",
      developer_instructions: null,
    },
  };
  h.store.rememberMode(sessionId, "yolo");

  const child = {
    ...childFixture(),
    model: null,
    modelProvider: "openai",
    reasoningEffort: null,
  };
  scopeHandlers(h, child);
  h.rpc.handlers.set("thread/fork", () => ({ thread: child }));

  const ack = await h.execute(h.command("createSelectionSideSession", {}, "cmd-side-inherit"));
  assert.equal(ack.status, "accepted");
  const childState = h.store.get(child.id)!;
  assert.equal(childState.thread.model, "glm-5.3");
  assert.equal(childState.thread.modelProvider, "ollama1");
  assert.equal(childState.thread.reasoningEffort, "high");
  assert.deepEqual(childState.thread.collaborationMode, parent.thread.collaborationMode);

  const snapshot = projectThread(childState.thread as unknown as CodexThread, {
    workspacePath: cwd,
    hiddenTurnIds: childState.sideChat?.inheritedTurnIds,
  });
  assert.equal(snapshot.config.provider, "ollama1");
  assert.equal(snapshot.config.model, "glm-5.3");
  assert.equal(snapshot.config.thought, "high");
});

test("legacy fixture text input shape stays intact", () => {
  assert.deepEqual(textInput("x"), [{ type: "text", text: "x", text_elements: [] }]);
});
