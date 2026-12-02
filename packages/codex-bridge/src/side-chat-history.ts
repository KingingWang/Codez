import type { CodexRpcPort } from "./contract.js";
import {
  hydrateSelectedNativeTurns,
  paginateNativeRows,
  type NativePageObserver,
} from "./native-paging.js";
import {
  resolveSelectionSideChatBoundary,
  selectionSideChatParentId,
  selectionSideChatOwnTurns,
  type SelectionSideChatBoundary,
} from "./selection-side-chat.js";

/** 边界缓存上限：超限按插入顺序淘汰最早的一条。 */
const MAX_BOUNDARIES = 256;

export interface SideChatBoundaryFacts {
  /** 该 child 已安装的边界（state.sideChat）：已证明集合优先于缓存与重新求交。 */
  established?: SelectionSideChatBoundary;
  /** 已加载父线程的内存 turns：命中即不再读父。 */
  cachedParentTurns?: readonly unknown[];
  /** 线程是否已删除：删除后不回写缓存，late 解析结果不能复活 tombstone 事实。 */
  isDeleted: () => boolean;
}

/**
 * 继承边界的有界缓存与解析（可重建投影事实，store 仍是唯一状态所有者）。
 * fork 之后集合不再改写，所以冷重载/invalidate 后仍可直接复用，不必重复读父元数据；
 * 只缓存成功建立的边界——父不可读的 fail-open 结果不缓存，下一次加载仍可重试。
 */
export class SideChatBoundaryCache {
  private readonly boundaries = new Map<string, SelectionSideChatBoundary>();

  /** 线程删除时丢弃其边界：身份不可再证明，后续加载回到 fail-open 判定。 */
  forget(id: string): void {
    this.boundaries.delete(id);
  }

  async resolve(
    rpc: CodexRpcPort,
    thread: Record<string, unknown>,
    childTurns: readonly unknown[],
    facts: SideChatBoundaryFacts,
  ): Promise<SelectionSideChatBoundary | undefined> {
    const id = typeof thread.id === "string" ? thread.id : undefined;
    const parentId = selectionSideChatParentId(thread);
    if (!id || parentId === undefined) return undefined;
    const established = facts.established;
    if (established && established.parentThreadId === parentId) return established;
    const cached = this.boundaries.get(id);
    if (cached) return cached;
    const boundary = await resolveSelectionSideChatBoundary(
      rpc,
      { ...thread, turns: childTurns },
      facts.cachedParentTurns,
    );
    if (!boundary || facts.isDeleted()) return boundary;
    this.boundaries.delete(id);
    this.boundaries.set(id, boundary);
    while (this.boundaries.size > MAX_BOUNDARIES) {
      const oldest = this.boundaries.keys().next();
      if (oldest.done) break;
      this.boundaries.delete(oldest.value);
    }
    return boundary;
  }
}

/**
 * 第一步结果：child 真实轮次元数据与已确立的继承边界。
 * `sideChat` 缺失即 fail-open（父不可读）：调用方必须完整加载、不裁剪。
 */
export interface SideChatMetadataRead {
  turns: unknown[];
  sideChat?: SelectionSideChatBoundary;
  /** 历史分页页数：只用于创建阶段的安全聚合计数，不携带任何内容。 */
  pages: number;
}

/**
 * 辅助对话 child 历史读取第一步，创建热路径与冷加载共用同一规则
 * （spec: codex-selection-side-chat「继承历史裁剪与创建快路径」）：
 *
 * 1. `thread/turns/list(itemsView="notLoaded")` 只读 child 真实轮次元数据；
 * 2. 与父 turn ID 求交确立继承边界（解析由调用方提供，store 拥有缓存与父线程内存事实）。
 *
 * 两步都是免锁只读，所以冷加载能在 authorize/resume 之前完成，让裁剪边界先于回放可见；
 * 读取与求交完成后复核 `assertAvailable`，线程被删除时不返回半成品历史。
 */
export async function readSideChatMetadata(input: {
  rpc: CodexRpcPort;
  threadId: string;
  resolveBoundary: (
    childTurns: readonly unknown[],
  ) => Promise<SelectionSideChatBoundary | undefined>;
  assertAvailable?: () => void;
}): Promise<SideChatMetadataRead> {
  const { rpc, threadId, resolveBoundary, assertAvailable } = input;
  let pages = 0;
  const onPage: NativePageObserver = () => {
    pages += 1;
  };
  const metadataTurns = await paginateNativeRows(
    rpc,
    "thread/turns/list",
    { threadId, sortDirection: "asc", itemsView: "notLoaded" },
    "history",
    onPage,
  );
  assertAvailable?.();
  const sideChat = await resolveBoundary(metadataTurns);
  assertAvailable?.();
  return { turns: metadataTurns, sideChat, pages };
}

/**
 * 第二步：只补齐自有轮正文——已证明继承的轮保留编号、状态与时间，正文仍由原生拥有。
 * 边界缺失（fail-open）时改用既有完整 full 分页：完整加载、不裁剪、不猜测隐藏。
 */
export async function hydrateSideChatHistory(input: {
  rpc: CodexRpcPort;
  threadId: string;
  metadata: SideChatMetadataRead;
  assertAvailable?: () => void;
}): Promise<SideChatMetadataRead> {
  const { rpc, threadId, metadata, assertAvailable } = input;
  let pages = metadata.pages;
  const onPage: NativePageObserver = () => {
    pages += 1;
  };
  const sideChat = metadata.sideChat;
  if (!sideChat) {
    const turns = await paginateNativeRows(
      rpc,
      "thread/turns/list",
      { threadId, sortDirection: "asc", itemsView: "full" },
      "history",
      onPage,
    );
    assertAvailable?.();
    return { turns, pages };
  }
  const inherited = sideChat.inheritedTurnIds;
  const turns = await hydrateSelectedNativeTurns(
    rpc,
    threadId,
    metadata.turns,
    (turn) => !inherited.has(String(turn.id)),
    assertAvailable,
  );
  return { turns, sideChat, pages };
}

/** 没有任何自有轮：冷加载据此跳过整份 rollout 的问答历史扫描（继承轮的问题不进 UI）。 */
export function sideChatHasNoOwnTurns(
  turns: readonly unknown[],
  sideChat: SelectionSideChatBoundary | undefined,
): boolean {
  return sideChat !== undefined && selectionSideChatOwnTurns(turns, sideChat).length === 0;
}

/**
 * 冷加载第一步：只有辅助对话 child 才在 authorize/attach 之前做免锁只读，让裁剪边界先于
 * resume 回放可见；普通线程返回 undefined，保持既有 authorize → resume → full 分页顺序
 * 与授权等待语义不变（spec: codex-selection-side-chat）。
 */
export async function readSideChatMetadataBeforeAttach(input: {
  rpc: CodexRpcPort;
  threadId: string;
  /** thread/read 的原生元数据：身份只认持久化标记与 forkedFromId。 */
  metadata: Record<string, unknown>;
  resolveBoundary: (
    childTurns: readonly unknown[],
  ) => Promise<SelectionSideChatBoundary | undefined>;
  assertAvailable: () => void;
}): Promise<SideChatMetadataRead | undefined> {
  const { rpc, threadId, metadata, resolveBoundary, assertAvailable } = input;
  if (selectionSideChatParentId(metadata) === undefined) return undefined;
  return readSideChatMetadata({ rpc, threadId, resolveBoundary, assertAvailable });
}

/** 冷加载第二步（attach 之后）：辅助对话 child 只补自有轮正文，fail-open 则完整加载。 */
export async function readSideChatTurnBodies(input: {
  rpc: CodexRpcPort;
  threadId: string;
  metadata: SideChatMetadataRead;
  assertAvailable: () => void;
}): Promise<unknown[]> {
  const history = await hydrateSideChatHistory(input);
  return history.turns;
}
