// 受管 worktree UI 模块对服务层的唯一类型入口（docs/git/worktree.md §3）。
export type {
  IManagedWorktreeInventoryService,
  IManagedWorktreeService,
  StartManagedWorktreeCreationResult,
} from "@codez/services";
export type {
  ManagedWorktreeError,
  ManagedWorktreeInventoryEntry,
  ManagedWorktreeInventoryTask,
  ManagedWorktreeUsage,
} from "@codez/shared";
