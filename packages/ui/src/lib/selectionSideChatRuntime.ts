import type { ConversationSelectionReference } from "@/lib/conversationSelectionReference.js";

/**
 * registry 透传宿主冻结的展示意图，不拥有显示状态。
 * 合并等待者共享结果对象，Side Pane 据此只裁决一次；失败时随 pending 释放。
 */
export interface SelectionSideChatCreationResult {
  childSessionId: string;
  /** 宿主私有结构；registry 只透传，读取方自行窄化。无宿主认领时为 null。 */
  displayIntent: unknown;
}

const pendingCreations = new Map<string, Promise<SelectionSideChatCreationResult>>();

type SelectionSideChatDisplayIntentProvider = (scopeKey: string) => unknown;
const displayIntentProviders = new Set<SelectionSideChatDisplayIntentProvider>();

/**
 * 宿主（side pane 显示状态所有者）注册展示事实快照器，在创建开始瞬间被同步调用。
 * 同一渲染进程可保活多个 workspace shell，因此按 scopeKey 认领：不属于本 shell 的作用域
 * 返回 null，由下一个 provider 应答；无人认领时展示事实为 null，ACK 沿用既有打开语义。
 */
export function registerSelectionSideChatDisplayIntentProvider(
  provider: SelectionSideChatDisplayIntentProvider,
): () => void {
  displayIntentProviders.add(provider);
  return () => displayIntentProviders.delete(provider);
}

function freezeSelectionSideChatDisplayIntent(key: string): unknown {
  const scopeKey = resolveSelectionSideChatScopeKey(key);
  for (const provider of displayIntentProviders) {
    const intent = provider(scopeKey);
    if (intent !== null && intent !== undefined) return intent;
  }
  return null;
}

const paneSurfaceClaims = new Map<string, Set<symbol>>();

/** 面板声明仅让同一父作用域的 composer 反馈让位；pending 事实仍归 pendingCreations。 */
export function registerSelectionSideChatPaneSurface(scopeKey: string): () => void {
  const token = Symbol(scopeKey);
  const claims = paneSurfaceClaims.get(scopeKey) ?? new Set<symbol>();
  claims.add(token);
  paneSurfaceClaims.set(scopeKey, claims);
  emitChange();

  return () => {
    const current = paneSurfaceClaims.get(scopeKey);
    current?.delete(token);
    if (current?.size === 0) paneSurfaceClaims.delete(scopeKey);
    emitChange();
  };
}

/** 指定父作用域当前是否已由面板状态条承载可见反馈。 */
export function hasSelectionSideChatPaneSurface(scopeKey: string): boolean {
  return (paneSurfaceClaims.get(scopeKey)?.size ?? 0) > 0;
}

const blockedChildSessionIds = new Set<string>();
const listeners = new Set<() => void>();
type SelectionSideChatOpener = (reference?: ConversationSelectionReference) => Promise<void>;
interface SelectionSideChatOpenerEntry {
  focused: boolean;
  referenceBlocked: boolean;
  open: SelectionSideChatOpener;
}
const openers = new Map<string, Map<symbol, SelectionSideChatOpenerEntry>>();

export function buildSelectionSideChatKey(workspaceKey: string, parentSessionId: string): string {
  return `${workspaceKey}\0${parentSessionId}`;
}

/**
 * 参数命令（`/side <text>`、`/btw <text>`）的 pending key 必须与固定入口的父作用域 key 区分：
 * 不同文字不能合并成同一个 child（创建非幂等），但显示反馈仍按父作用域聚合。
 * key 格式只由本模块拥有，避免调用方各自手写分隔符。
 */
const PROMPT_PENDING_KEY_INFIX = "\0prompt\0";

export function buildSelectionSideChatPromptKey(scopeKey: string, text: string): string {
  return `${scopeKey}${PROMPT_PENDING_KEY_INFIX}${text}`;
}

/** 把任意 pending key 归约回父作用域 key（workspaceKey + parentSessionId）。 */
function resolveSelectionSideChatScopeKey(pendingKey: string): string {
  const index = pendingKey.indexOf(PROMPT_PENDING_KEY_INFIX);
  return index < 0 ? pendingKey : pendingKey.slice(0, index);
}

/**
 * 复用既有 child 前的存活探测（session/read）在不同运行时下的「不存在」错误签名不同：
 * legacy codez-cli 抛 sessionNotFound；codex-bridge 抛 DeletedThreadError
 * （"Thread was deleted; refresh the session list"）或原生 thread-not-found 错误。
 * 三种签名统一视为「child 已消失，需要重建」；其余错误照常上抛。
 */
export function isSelectionSideChatMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("sessionNotFound") ||
    message.includes("Thread was deleted") ||
    /thread.*not found/i.test(message)
  );
}

/**
 * 同一个用户手势在 command pending 期间只创建一次；完成后立即释放 parent scope，
 * 让固定入口的下一次点击可以创建新的 child，而不是退化回旧的单例绑定。
 * 展示事实在命令发出前冻结，并随结果对象交给全部等待者。
 */
export async function createSelectionSideChat(
  key: string,
  create: () => Promise<string>,
): Promise<SelectionSideChatCreationResult> {
  const current = pendingCreations.get(key);
  if (current) return current;
  const displayIntent = freezeSelectionSideChatDisplayIntent(key);
  const pending = create()
    .then((childSessionId) => ({ childSessionId, displayIntent }))
    .finally(() => {
      if (pendingCreations.get(key) === pending) {
        pendingCreations.delete(key);
      }
      emitChange();
    });
  pendingCreations.set(key, pending);
  // 根因：过去只在 settle 时通知，长耗时创建期间没有可见反馈；登记后立即通知订阅者。
  emitChange();
  return pending;
}

/**
 * 指定父作用域是否有在途创建（含参数命令派生 key）。
 * 这是 UI 唯一的 pending 读取入口：反馈不新建 session/tab，也不提前分配编号或草稿。
 */
export function isSelectionSideChatCreationPending(scopeKey: string): boolean {
  if (pendingCreations.has(scopeKey)) return true;
  const prefix = `${scopeKey}${PROMPT_PENDING_KEY_INFIX}`;
  for (const key of pendingCreations.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

export function clearSelectionSideChat(childSessionId: string): void {
  const changed = blockedChildSessionIds.delete(childSessionId);
  if (!changed) return;
  emitChange();
}

export function setSelectionSideChatBlocked(childSessionId: string, blocked: boolean): void {
  const changed = blocked
    ? !blockedChildSessionIds.has(childSessionId)
    : blockedChildSessionIds.has(childSessionId);
  if (!changed) return;
  if (blocked) blockedChildSessionIds.add(childSessionId);
  else blockedChildSessionIds.delete(childSessionId);
  emitChange();
}

export function isSelectionSideChatBlocked(childSessionId: string): boolean {
  return blockedChildSessionIds.has(childSessionId);
}

export function subscribeSelectionSideChatRuntime(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Side Pane 的固定入口位于会话 Provider 外，不能自己拼协议命令。
 * 由已挂载的主 SessionPane 注册创建能力，launcher 只按 workspace + parent 路由；
 * 同一父会话被多个分屏展示时优先交给 focused pane，保持命令 owner 与当前输入焦点一致。
 */
export function registerSelectionSideChatOpener(
  key: string,
  opener: SelectionSideChatOpener,
  focused: boolean,
  referenceBlocked = false,
): () => void {
  const token = Symbol(key);
  const scoped = openers.get(key) ?? new Map<symbol, SelectionSideChatOpenerEntry>();
  scoped.set(token, { focused, open: opener, referenceBlocked });
  openers.set(key, scoped);
  emitChange();

  return () => {
    const current = openers.get(key);
    current?.delete(token);
    if (current?.size === 0) openers.delete(key);
    emitChange();
  };
}

function getSelectionSideChatOpener(key: string): SelectionSideChatOpenerEntry | undefined {
  const scoped = openers.get(key);
  if (!scoped?.size) return undefined;
  const candidates = Array.from(scoped.values());
  return candidates.find((candidate) => candidate.focused) ?? candidates[0];
}

export function getSelectionSideChatOpenState(key: string): "ready" | "blocked" | "unavailable" {
  const target = getSelectionSideChatOpener(key);
  return !target ? "unavailable" : target.referenceBlocked ? "blocked" : "ready";
}

export function requestSelectionSideChatOpen(
  key: string,
  reference?: ConversationSelectionReference,
): boolean {
  const target = getSelectionSideChatOpener(key);
  if (!target || (reference && target.referenceBlocked)) return false;
  if (reference) void target.open(reference);
  else void target.open();
  return true;
}

function emitChange(): void {
  for (const listener of listeners) listener();
}
