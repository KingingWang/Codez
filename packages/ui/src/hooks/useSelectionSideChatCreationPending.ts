import { useCallback, useSyncExternalStore } from "react";
import {
  hasSelectionSideChatPaneSurface,
  isSelectionSideChatCreationPending,
  subscribeSelectionSideChatRuntime,
} from "@/lib/selectionSideChatRuntime.js";

/**
 * 读取指定父作用域是否有辅助对话创建在途。
 *
 * pending creation registry（`selectionSideChatRuntime`）是唯一显示状态所有者：这里只做
 * 稳定布尔快照订阅，不在 UI 另建第二份 pending 缓存，也不派生假 session/tab。
 * `scopeKey` 为 null（无 active parent session）时恒为 false。
 */
export function useSelectionSideChatCreationPending(scopeKey: string | null): boolean {
  const getSnapshot = useCallback(
    () => (scopeKey === null ? false : isSelectionSideChatCreationPending(scopeKey)),
    [scopeKey],
  );
  // 订阅是模块级单例，返回布尔原语，React 用 Object.is 比较即可安全跳过无变化重渲染。
  return useSyncExternalStore(subscribeSelectionSideChatRuntime, getSnapshot, getSnapshot);
}

/**
 * 指定父作用域的可见反馈是否已由 Side Pane 状态条承载。
 *
 * composer 状态行据此让位（`display:none`，DOM 里的 pending 作用域标记保留），
 * 因此同一父作用域同屏只有一个可见指示；按 scopeKey 精确判定，别的父作用域不受影响。
 */
export function useSelectionSideChatPaneSurfaceActive(scopeKey: string | null): boolean {
  const getSnapshot = useCallback(
    () => (scopeKey === null ? false : hasSelectionSideChatPaneSurface(scopeKey)),
    [scopeKey],
  );
  return useSyncExternalStore(subscribeSelectionSideChatRuntime, getSnapshot, getSnapshot);
}
