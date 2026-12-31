// 浏览器验收夹具（docs/ui/composer-text-draft-persistence.md 2026-12-31）。
// 把真实草稿存储与命令账本暴露给验收脚本，使用真实浏览器 localStorage，复现
// 项目/远程草稿提交被接纳后 __draft__ 残留、每次新建被灌回输入框的事故。
import { PendingCommandRegistry } from "@/v4/pendingCommandRegistry.js";
import {
  V4_DRAFT_SCOPE_ROOT,
  clearV4ComposerDraft,
  ensurePendingTaskDraft,
  persistV4ComposerDraft,
  readPendingTaskDraft,
  readV4ComposerDraft,
  resolveComposerScope,
} from "@/v4/composer/composerDraftStore.js";

(window as unknown as Record<string, unknown>).__composerDraftAcceptance = {
  PendingCommandRegistry,
  V4_DRAFT_SCOPE_ROOT,
  clearV4ComposerDraft,
  ensurePendingTaskDraft,
  persistV4ComposerDraft,
  readPendingTaskDraft,
  readV4ComposerDraft,
  resolveComposerScope,
};
