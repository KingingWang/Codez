import { memo, useMemo } from "react";
import { LoaderCircle } from "lucide-react";
import { useCodezIntl } from "@/i18n/IntlProvider.js";
import {
  useSelectionSideChatCreationPending,
  useSelectionSideChatPaneSurfaceActive,
} from "@/hooks/useSelectionSideChatCreationPending.js";
import { buildSelectionSideChatKey } from "@/lib/selectionSideChatRuntime.js";
import { cn } from "@/components/lib/utils.js";

/**
 * 辅助对话创建在途时，父会话 composer 既有作用域里的状态行。
 *
 * 右侧面板收起时面板状态条不可见（例如在 composer 里发 `/side <text>`），创建反馈必须留在
 * 用户当前所在的作用域（spec: codex-selection-side-chat「创建反馈与诊断」）。
 *
 * 这里同时是 pending 作用域标记 `data-side-chat-creation-pending="<parentSessionId>"` 的
 * 唯一承载者。标记唯一性由既有导航去重保证：同一 (workspaceScope, sessionId) 在 workbench
 * 里只会有一个主 pane —— `splitSessionIntoSnapshot` / `bindPaneSessionInSnapshot` 对已登记
 * session key 直接 no-op，`selectWorkbenchSession` 命中 `findPaneIdForSession` 时只 focus
 * 既有 pane，持久化恢复也跳过 session key 冲突的 group。
 *
 * 面板状态条正在承载同一父作用域的可见反馈时，这里让位为 `display:none`：DOM 里的标记与
 * 可访问性读取不受影响，同屏不会出现两个可见指示，且按 scopeKey 判定，别的父作用域不受影响。
 * 不新建 session/tab、不提前分配编号、不写入草稿。
 */
export const SelectionSideChatCreationStatus = memo(function SelectionSideChatCreationStatus({
  sessionId,
  workspacePath,
  workspaceIdentity,
}: {
  sessionId?: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  const { intl } = useCodezIntl();
  // 身份 key 与全仓一致：identity 优先，缺省回落路径；child composer 的 sessionId 不在
  // pending registry 里，因此辅助对话自己的输入框不会显示父作用域的创建反馈。
  const scopeKey = useMemo(
    () =>
      sessionId
        ? buildSelectionSideChatKey(workspaceIdentity?.trim() || workspacePath, sessionId)
        : null,
    [sessionId, workspaceIdentity, workspacePath],
  );
  const isCreating = useSelectionSideChatCreationPending(scopeKey);
  const paneSurfaceActive = useSelectionSideChatPaneSurfaceActive(scopeKey);
  if (!isCreating || !sessionId) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-side-chat-creation-pending={sessionId}
      className={cn(
        "mb-2 flex w-full min-w-0 items-center gap-2 rounded-xl border border-card-border bg-card px-3 py-2 text-ui-sm text-foreground-subtle",
        // 面板已承载同作用域的可见反馈：仅隐藏这一份，标记保留在 DOM 供验收与读屏读取。
        paneSurfaceActive && "hidden",
      )}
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
