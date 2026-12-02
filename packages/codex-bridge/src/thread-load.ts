import type { CodexRpcPort } from "./contract.js";
import { decorateNativeThread } from "./command-input.js";
import { sameExecutionPath } from "./execution-path.js";
import { object, string, type JsonObject } from "./json.js";
import { mergeNativeTurn } from "./merge-turn.js";
import { hydrateNativeTurnItems, paginateNativeRows } from "./native-paging.js";
import { applyNativeQuestionHistory, readNativeQuestionHistory } from "./question-history.js";
import { sideChatHasNoOwnTurns } from "./side-chat-history.js";
import type { SelectionSideChatBoundary } from "./selection-side-chat.js";
import { isWriterConflictError, type ThreadProjectionState } from "./thread-state-types.js";
import { isAbsolute } from "node:path";

/** 原生子线程身份只来自 parentThreadId；空串按无父线程处理，不能凭 thread id 猜测放权。 */
export function parentThreadIdOf(metadata: JsonObject): string | undefined {
  return typeof metadata.parentThreadId === "string" && metadata.parentThreadId.length > 0
    ? metadata.parentThreadId
    : undefined;
}

/** 原生 ThreadStatus（app-server-protocol v2/thread.rs）：本进程尚未把该线程加载进内存。 */
const NOT_LOADED_STATUS = "notLoaded";

/** 父线程归属：已加载用其事实，否则一次 lock-free thread/read；任何失败都不放宽边界。 */
export async function parentThreadOwnedByWorkspace(
  rpc: CodexRpcPort,
  cachedParent: JsonObject | undefined,
  cwd: string,
  parentThreadId: string,
): Promise<boolean> {
  try {
    const metadata = cachedParent
      ? object(cachedParent)
      : object(object(await rpc.request("thread/read", { threadId: parentThreadId })).thread);
    return await sameExecutionPath(metadata.cwd, cwd);
  } catch {
    return false;
  }
}

export interface ThreadLoadAccess {
  thread: Record<string, unknown>;
  readOnly?: ThreadProjectionState["readOnly"];
  /** resume 是否成功 attach：只有 attach 才有实时 item 流，未 attach 的只读条目可被 invalidate 重试。 */
  attached: boolean;
}

/**
 * 冷加载的工作区归属门禁：路径不是远端身份，但本进程只能操作其 Host 已授权工作区中的线程。
 * 原生 thread/read 返回物理路径；Host 可能传入符号链接或 Windows 短名拼写，字符串相等会把
 * 同一目录的会话误判成别的工作区，导致恢复历史失败。子代理可能跑在隔离 worktree 里
 * （cwd 与父不同）；只读下钻按父归属放行。判定失败抛错，不放行也不创建状态。
 */
export async function assertThreadOwnedByWorkspace(input: {
  rpc: CodexRpcPort;
  cwd: string;
  metadata: JsonObject;
  parentThreadId: string | undefined;
  cachedParentThread: JsonObject | undefined;
}): Promise<void> {
  const { rpc, cwd, metadata, parentThreadId, cachedParentThread } = input;
  if (await sameExecutionPath(metadata.cwd, cwd)) return;
  const ownedByParent =
    parentThreadId !== undefined &&
    (await parentThreadOwnedByWorkspace(rpc, cachedParentThread, cwd, parentThreadId));
  if (!ownedByParent) throw new Error("Thread belongs to a different workspace");
}

/**
 * load 期的 attach 与写权限判定，三条原生路径合并在这里：
 * 1. resume 成功 → attach，但仍按 parentThreadId 决定是否只读；
 * 2. 另一 writer（CLI/另一窗口）持有写锁时 resume 以 InvalidRequest 拒绝，但历史仍可读：
 *    用 lock-free 的 thread/read envelope（与 resume 响应同构，同过 decorateNativeThread）
 *    投影并标记 writer-conflict；签名不匹配的错误照旧抛出，不能把普通失败误判成冲突；
 * 3. 子代理线程另有一条原生拒绝路径：父线程未加载时 resume 直接 invalid_request
 *    （"cannot resume an unloaded multi-agent v2 sub-agent ...; use thread/read to inspect it"），
 *    不是写锁冲突，但同样只能只读投影——冷启下钻不应该整页失败。
 * attach 成功也不放开写：原生 V2 子线程由父 driver 拥有，客户端只是订阅者。
 */
export async function attachThreadForLoad(input: {
  rpc: CodexRpcPort;
  id: string;
  read: JsonObject;
  parentThreadId: string | undefined;
  additionalDirectories?: string[];
  assertAvailable: () => void;
}): Promise<ThreadLoadAccess> {
  const { rpc, id, read, parentThreadId, additionalDirectories, assertAvailable } = input;
  // 子线程只在原生已把它加载进本进程时才 resume：resume 已加载线程是「回放历史 + 原子订阅」
  // （codex-rs app-server/src/thread_state.rs），不改盘；resume 未加载线程会把 rollout 从磁盘
  // 重新加载，实测（codex-cli 0.160.1）这一步会改写子线程 rollout 并把 thread.updatedAt 顶到
  // 当前时间，于是「已结束」目录里的 endedAt 变成打开时刻、排序也被打乱。
  // 已结束的子代理只需要历史，而 thread/read + thread/turns/list 都是免锁只读，所以跳过 resume。
  // 父线程之后若再驱动它，原生会把它加载进本进程；未 attach 的条目在 subscribe/resync 时被
  // invalidate 重载，那时状态已是 idle/active，再走 resume 订阅即可（自愈路径）。
  const status = object(read.thread).status as { type?: unknown } | null | undefined;
  if (parentThreadId !== undefined && status?.type === NOT_LOADED_STATUS) {
    assertAvailable();
    return { thread: decorateNativeThread(read), readOnly: "subagent-child", attached: false };
  }
  let attached = false;
  let readOnly: ThreadProjectionState["readOnly"];
  let thread: Record<string, unknown>;
  try {
    // 原因：单目录视图打开未归类的外部多目录线程时，Host 的 [] 不是缩权命令；
    // 只为明确归属的线程发送覆盖数组。已加载线程由上层 ensure 直接返回，不刷新实例。
    const runtimeWorkspaceRoots =
      additionalDirectories !== undefined && !parentThreadId
        ? [...new Set([String(object(read.thread).cwd), ...additionalDirectories])]
        : undefined;
    if (runtimeWorkspaceRoots?.some((path) => !isAbsolute(path)))
      throw new Error("Native workspace roots must be absolute");
    const resumed = object(
      await rpc.request("thread/resume", {
        threadId: id,
        // 原因：原生缺省 resume 会把完整历史塞进一个响应帧；下面始终用 turns/list
        // 分页恢复历史。长会话可能让缺省帧超过 32 MiB，且重复读取会拖慢冷打开。
        excludeTurns: true,
        ...(runtimeWorkspaceRoots ? { runtimeWorkspaceRoots } : {}),
      }),
    );
    assertAvailable();
    thread = decorateNativeThread(resumed);
    attached = true;
  } catch (error) {
    if (!parentThreadId && !isWriterConflictError(error)) throw error;
    assertAvailable();
    thread = decorateNativeThread(read);
    readOnly = parentThreadId ? "subagent-child" : "writer-conflict";
  }
  if (parentThreadId) readOnly = "subagent-child";
  return { thread, readOnly, attached };
}

/**
 * 普通线程的完整历史分页。调用顺序是既有合同的一部分：attach(resume) 之后才读历史，
 * 不能前移，否则原生调用时序与授权等待语义都会改变（thread-state.load 的唯一读取入口）。
 */
export function readFullThreadHistory(rpc: CodexRpcPort, threadId: string): Promise<unknown[]> {
  return paginateNativeRows(
    rpc,
    "thread/turns/list",
    { threadId, sortDirection: "asc", itemsView: "full" },
    "history",
  );
}

/**
 * 加载期 live turns 的正文补齐：只做 IO 并返回 turnId → items，不做任何合并。
 * 合并必须由调用方在最后一个 await 之后的同步块内完成——helper 返回 Promise 会让调用方
 * await 多出让出一个微任务，排队中的原生事件可能落在合并与安装之间被旧分页结果覆盖。
 * `neverHydrate` 里的轮（辅助对话继承轮）只保留元数据：可见性由裁剪边界负责，正文只在
 * 显式全量读取时按需补齐（spec: codex-selection-side-chat）。
 */
export async function hydrateIncompleteLiveTurns(input: {
  rpc: CodexRpcPort;
  id: string;
  merged: Map<string, unknown>;
  liveTurns: () => readonly unknown[];
  assertAvailable: () => void;
  neverHydrate?: ReadonlySet<string>;
}): Promise<Map<string, unknown[]>> {
  const { rpc, id, merged, liveTurns, assertAvailable, neverHydrate } = input;
  const hydratedLive = new Map<string, unknown[]>();
  for (;;) {
    const incomplete = liveTurns()
      .map(object)
      .find((turn) => {
        const key = string(turn.id);
        return (
          (turn.itemsView === "summary" || turn.itemsView === "notLoaded") &&
          object(merged.get(key)).itemsView !== "full" &&
          !hydratedLive.has(key) &&
          !neverHydrate?.has(key)
        );
      });
    if (!incomplete) return hydratedLive;
    const key = string(incomplete.id);
    hydratedLive.set(key, await hydrateNativeTurnItems(rpc, id, key));
    assertAvailable();
  }
}

/**
 * 冷加载收尾：问答历史扫描 → live turns 正文补齐 → 最终 live 读取与身份合并 → `install`。
 *
 * 顺序不变量（控制流事实，不是注释愿望）：最后一次 live 读取、按 turn/item 身份合并、
 * 问答历史写回与 `install`（thread + 裁剪边界 + 只读/attach + loaded + 单次发布）全部在
 * 本函数最后一段同步执行，中间没有任何 await；排队中的原生事件只能落在补齐之前（被最终
 * 读取收进 merged）或安装之后（改写已安装状态），不会被旧分页结果覆盖。
 * 问答扫描因此前移到补齐之前：没有自有轮的辅助对话 child 直接跳过整份 rollout 扫描
 * （继承轮的问题不进 UI），已有自有轮仍保留该扫描。
 */
export async function assembleLoadedThreadHistory<T>(input: {
  rpc: CodexRpcPort;
  id: string;
  thread: Record<string, unknown>;
  turns: readonly unknown[];
  liveTurns: () => readonly unknown[];
  assertAvailable: () => void;
  sideChat?: SelectionSideChatBoundary;
  /** 同步安装回调：状态写入仍归 store 所有，helper 不建立第二个所有者。 */
  install: (thread: Record<string, unknown>) => T;
}): Promise<T> {
  const { rpc, id, thread, turns, liveTurns, assertAvailable, sideChat, install } = input;
  const merged = new Map(turns.map((turn) => [string(object(turn).id), turn]));
  const questions = sideChatHasNoOwnTurns(turns, sideChat)
    ? []
    : await readNativeQuestionHistory({ ...thread, turns: [...merged.values()] });
  assertAvailable();
  const hydratedLive = await hydrateIncompleteLiveTurns({
    rpc,
    id,
    merged,
    liveTurns,
    assertAvailable,
    neverHydrate: sideChat?.inheritedTurnIds,
  });
  // ↓ 同步块开始：到 install() 返回为止没有任何 await。
  for (const value of liveTurns()) {
    const live = object(value);
    const key = string(live.id);
    const old = merged.get(key);
    const items = hydratedLive.get(key);
    const resolved = items ? mergeNativeTurn({ ...live, itemsView: "full", items }, live) : live;
    merged.set(key, old ? mergeNativeTurn(object(old), resolved) : resolved);
  }
  thread.turns = [...merged.values()];
  // 冷读取不生成 pending/timer；只合入已证明的历史，保留加载期间的 live 事实。
  applyNativeQuestionHistory(thread, questions);
  return install(thread);
}
