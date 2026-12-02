import { memo, useLayoutEffect, useMemo } from "react";
import { LoaderCircle } from "lucide-react";
import { useCodezIntl } from "@/i18n/IntlProvider.js";
import { useSelectionSideChatCreationPending } from "@/hooks/useSelectionSideChatCreationPending.js";
import {
  buildSelectionSideChatKey,
  registerSelectionSideChatPaneSurface,
} from "@/lib/selectionSideChatRuntime.js";

/**
 * 辅助对话创建在途时，Side Pane 内容区顶部的只读状态条。
 *
 * 真实标签、编号和输入能力仍待成功 ACK 与订阅就绪，不提前创建草稿。
 * 面板可见时按 scopeKey 声明反馈承载，composer 的同作用域状态行让位；
 * DOM pending marker 仍唯一位于 composer，其他父作用域不受影响。
 *
 * `pointer-events-none` + 绝对定位：不改变任何 tab 内容布局，也不遮挡交互。
 */
export const SelectionSideChatCreationNotice = memo(function SelectionSideChatCreationNotice({
  workspaceKey,
  parentSessionId,
  surfaceVisible,
}: {
  workspaceKey: string;
  parentSessionId: string | null;
  /** 面板内容当前是否真的可见（收起、手机覆盖层或完整视图对话面时为 false）。 */
  surfaceVisible: boolean;
}) {
  const { intl } = useCodezIntl();
  // 反馈按父作用域聚合：固定入口与参数命令（不同文字不合并）都落到同一个 scope key。
  const scopeKey = useMemo(
    () => (parentSessionId ? buildSelectionSideChatKey(workspaceKey, parentSessionId) : null),
    [parentSessionId, workspaceKey],
  );
  const isCreating = useSelectionSideChatCreationPending(scopeKey);
  const isPresenting = isCreating && surfaceVisible && scopeKey !== null;
  // useLayoutEffect：声明在 paint 之前发布，composer 那份状态行在同一提交内让位，
  // 不会出现两份指示同屏闪一帧。
  useLayoutEffect(
    () =>
      isPresenting && scopeKey !== null
        ? registerSelectionSideChatPaneSurface(scopeKey)
        : undefined,
    [isPresenting, scopeKey],
  );
  if (!isPresenting) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      // 值 = 父会话 id：验收按同一父作用域的两种 status 元素选中真正可见的那一个并等 paint，
      // 因此这里必须可按父会话定位；DOM 唯一的 pending marker 仍在 composer 作用域那一份。
      data-side-chat-creation-pane-notice={parentSessionId}
      className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-1.5 border-b border-border/50 bg-background/90 px-3 py-1.5 text-ui-sm text-foreground-subtle"
    >
      <LoaderCircle
        aria-hidden="true"
        className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
      />
      <span className="min-w-0 truncate">
        {intl.formatMessage({ id: "sidePane.selectionChat.creating" })}
      </span>
    </div>
  );
});
