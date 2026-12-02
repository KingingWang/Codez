import type { CodexRpcPort } from "./contract.js";
import { array, object, string, type JsonObject } from "./json.js";
import { paginateNativeRows } from "./native-paging.js";

/**
 * 辅助对话（selection side chat）child 线程的标记、边界指令与继承裁剪规则。
 * 语义与 legacy codez-cli 运行时的 selection_side_chat 对齐（spec：
 * specs/codex-selection-side-chat.md）。
 *
 * 标记走原生 rollout 持久化字段 threadSource（协议 ThreadSource::Feature(String)
 * 原样回读），thread/read 与 thread/list 都返回；bridge 不引入本地持久化文件，
 * 重启后仍能识别 child 并重建裁剪边界。
 */
export const SELECTION_SIDE_CHAT_THREAD_SOURCE = "codez_selection_side_chat";

/**
 * 与 legacy（apps/codez-cli/.../session-fork.ts SELECTION_SIDE_CHAT_BOUNDARY）同文案；
 * 继承历史只进模型上下文、不自动继续父工作。改任一侧必须同步另一侧。
 */
export const SELECTION_SIDE_CHAT_BOUNDARY = [
  "The preceding conversation was inherited from the parent task for reference only.",
  "Do not continue the parent's active work automatically; answer only new questions sent in this side chat.",
  "Modify the workspace only when the user explicitly asks you to do so in this side chat.",
].join(" ");

/** 边界指令拼在 child 的第一条自有输入前；后续输入不再重复。 */
export function withSelectionSideChatBoundary(text: string): string {
  return `${SELECTION_SIDE_CHAT_BOUNDARY}\n\n${text}`;
}

/** 仅以持久化标记判定 child 身份；forkedFromId 缺失时身份成立但无法裁剪继承历史。 */
export function isSelectionSideChatThread(thread: unknown): boolean {
  return object(thread).threadSource === SELECTION_SIDE_CHAT_THREAD_SOURCE;
}

/**
 * 可裁剪 child 的父线程 ID：持久化标记与 forkedFromId 同时在场才有继承边界可求。
 * 缺 forkedFromId（旧原生/异常元数据）时返回 undefined，调用方保持 fail-open：
 * 完整加载、不裁剪，不猜测哪些轮属于父线程。
 */
export function selectionSideChatParentId(thread: unknown): string | undefined {
  const value = object(thread);
  return value.threadSource === SELECTION_SIDE_CHAT_THREAD_SOURCE &&
    typeof value.forkedFromId === "string" &&
    value.forkedFromId.length > 0
    ? value.forkedFromId
    : undefined;
}

/**
 * child 的自有轮：turn id 不在继承集合里的轮一律算自有（fork 保留源 turn id，
 * 父之后的新增/revert 不改写已建立集合）。没有边界（fail-open）时全部视为自有。
 */
export function selectionSideChatOwnTurns(
  turns: readonly unknown[],
  boundary: SelectionSideChatBoundary | undefined,
): unknown[] {
  const inherited = boundary?.inheritedTurnIds;
  if (!inherited?.size) return [...turns];
  return turns.filter((turn) => !inherited.has(string(object(turn).id)));
}

/**
 * 回放/实时事件里的继承轮判定（spec: codex-selection-side-chat「回放」）。
 * 继承轮只合并生命周期元数据，绝不补读或积累 item/delta 正文。
 */
export function isInheritedSideChatTurn(
  boundary: SelectionSideChatBoundary | undefined,
  turnId: unknown,
): boolean {
  return typeof turnId === "string" && boundary?.inheritedTurnIds.has(turnId) === true;
}

/** 继承轮的生命周期合并输入：丢弃回放携带的正文，只保留身份、状态与时间。 */
export function inheritedLifecycleTurn(turn: JsonObject): JsonObject {
  return { ...turn, items: [], itemsView: "notLoaded" };
}

/**
 * 是否需要为下一次输入拼接边界指令：child 当前所有 turn 都来自父线程继承
 * （fork 保留源 turn id），即还没有任何自有输入。turn id 不在继承集合里的
 * turn 一律视为自有 turn（父之后的 revert/新增不影响本判定）。
 */
export function selectionSideChatNeedsBoundary(
  thread: unknown,
  inheritedTurnIds: ReadonlySet<string>,
): boolean {
  return array(object(thread).turns)
    .map((turn) => string(object(turn).id))
    .every((id) => inheritedTurnIds.has(id));
}

/** sendText 入口：child 尚无自有输入时给文本拼边界指令，否则原样返回。 */
export function applySelectionSideChatBoundary(
  sideChat: SelectionSideChatBoundary | undefined,
  thread: unknown,
  text: string,
): string {
  return sideChat && selectionSideChatNeedsBoundary(thread, sideChat.inheritedTurnIds)
    ? withSelectionSideChatBoundary(text)
    : text;
}

/** 辅助对话 child 的继承裁剪边界：fork 保留源 turn id，继承集合 = child turns ∩ 父 turns。 */
export interface SelectionSideChatBoundary {
  parentThreadId: string;
  inheritedTurnIds: ReadonlySet<string>;
}

/**
 * load 时按父线程当前 turn id 求交重建继承边界。父读取失败（已删除/不可读）
 * fail-open 返回 undefined：child 保持可用、不裁剪。
 * 若父线程已在 store 内存加载（如 createSelectionSideSession 热路径），直接用内存
 * turns 求交，省去额外的 thread/turns/list 往返。
 * 父线程未加载时只分页父轮次元数据（itemsView=notLoaded）：求交只需要 turn id，
 * 继承正文由原生拥有，创建与冷加载路径都不读（spec: codex-selection-side-chat）。
 */
export async function resolveSelectionSideChatBoundary(
  rpc: CodexRpcPort,
  thread: Record<string, unknown>,
  cachedParentTurns?: readonly unknown[],
): Promise<SelectionSideChatBoundary | undefined> {
  const parentThreadId = selectionSideChatParentId(thread);
  if (parentThreadId === undefined) return undefined;
  try {
    // 分页终止判定共用 native-paging；抛错仍落在本函数的 fail-open catch 内。
    const parentTurns =
      cachedParentTurns ??
      (await paginateNativeRows(
        rpc,
        "thread/turns/list",
        {
          threadId: parentThreadId,
          sortDirection: "asc",
          itemsView: "notLoaded",
        },
        "history",
      ));
    const parentTurnIds = new Set(parentTurns.map((turn) => string(object(turn).id)));
    return {
      parentThreadId,
      inheritedTurnIds: new Set(
        array(thread.turns)
          .map((turn) => string(object(turn).id))
          .filter((turnId) => parentTurnIds.has(turnId)),
      ),
    };
  } catch {
    return undefined;
  }
}
