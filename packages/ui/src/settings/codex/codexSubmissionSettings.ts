import type { ConversationSnapshot, SessionConfigState } from "@codez/shared/codez-protocol-v4";

export function resolveCodexPrewarmConfig(
  draft: Partial<SessionConfigState>,
): Partial<SessionConfigState> | undefined {
  const selection = draft.modelSelection;
  if (!selection?.providerId || !selection.modelId || !draft.mode) return undefined;
  // 展示层空 thought/provider 不是原生配置；native 明确拒绝空 reasoning_effort。
  return {
    mode: draft.mode,
    planEnabled: draft.planEnabled ?? false,
    modelSelection: selection,
    provider: selection.providerId,
    model: selection.modelId,
    ...(selection.options?.reasoningLevel ? { thought: selection.options.reasoningLevel } : {}),
  };
}

export function isQueueSendNowAvailable(
  nativeCodex: boolean,
  availability: ConversationSnapshot["availability"]["sendQueuedNow"] | undefined,
): boolean {
  // 原生 busy 也可抢占（bridge interrupt+start，specs/codex-desktop-adapter.md），
  // 可用性以投影 availability 为准；旧 UI 的按钮曾忽略 availability 并发送必拒绝的命令。
  return !nativeCodex || availability?.allowed === true;
}

export function isCodexComposerBusy(
  snapshot: Pick<ConversationSnapshot, "control"> | null | undefined,
): boolean {
  const control = snapshot?.control;
  return Boolean(
    control &&
    (control.phase === "running" ||
      control.phase === "prewarming" ||
      control.canStop ||
      control.stopState === "stopping"),
  );
}
