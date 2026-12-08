import * as shared from "@codez/shared";
import type { CodexRpcPort } from "./contract.js";
import type { ThreadStateStore } from "./thread-state.js";
import { decorateNativeThread, selectionOverrides, turnMode } from "./command-input.js";
import {
  assertNativeThreadIdleForSettings,
  assertWritableThreadState,
  turnPermissionIntent,
} from "./control-common.js";
import { isSelectionSideChatThread } from "./selection-side-chat.js";
import { object, string, unsupported, type JsonObject } from "./json.js";
import { projectLegacySnapshot } from "./projection.js";
import { projectLegacySessionIndexInput } from "./projection-legacy.js";
import { listSessionSubagents } from "./session-subagents.js";
import { listTargetedThreads } from "./thread-queries.js";
import {
  readControlModelSettings,
  type ControlModelThreadOverride,
} from "./control-presentation.js";
import { nativeProjectSource } from "./project-origin.js";
import { sameExecutionPath } from "./execution-path.js";
import { isAbsolute } from "node:path";
import { z } from "zod";

const SUPPORTED_SESSION_METHODS = new Set([
  "session/list",
  "session/subagents",
  "session/index/read",
  "session/create",
  "session/read",
  "session/resume",
  "session/messages",
  "session/setModel",
  "session/setThoughtLevel",
  "session/setMode",
  "session/close",
]);

export function isLegacyThreadSettingsMethod(method: string): boolean {
  return (
    method === "session/setModel" ||
    method === "session/setThoughtLevel" ||
    method === "session/setMode"
  );
}

/**
 * 线程已生效的模型选择 → 控制面视图 override。线程还没有模型事实（新线程水合前）
 * 时保持全局 config 视图；不能把空字符串/非字符串脏值当成选择下发。
 */
function threadModelOverride(thread: JsonObject): ControlModelThreadOverride | undefined {
  const model = typeof thread.model === "string" ? thread.model.trim() : "";
  if (!model) return undefined;
  const modelProvider = typeof thread.modelProvider === "string" ? thread.modelProvider.trim() : "";
  const reasoningEffort =
    typeof thread.reasoningEffort === "string" ? thread.reasoningEffort.trim() : "";
  return {
    model,
    ...(modelProvider ? { modelProvider } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export async function handleLegacySession(
  method: string,
  params: unknown,
  rpc: CodexRpcPort,
  store: ThreadStateStore,
  workspaceId: string,
  requestedWorkspacePath?: string,
): Promise<unknown> {
  // 根因：不支持的生命周期探测过去先 ensure 冷线程，完整恢复历史后才返回 -32601。
  // 能力拒绝先于任何恢复；不会改写会话，也不应为这类探测拉取继承正文。
  if (!SUPPORTED_SESSION_METHODS.has(method)) unsupported(method);
  const p = object(params ?? {});
  const inputWorkspacePath =
    requestedWorkspacePath ??
    (p.workspace && typeof object(p.workspace).workspacePath === "string"
      ? String(object(p.workspace).workspacePath)
      : undefined);
  if (inputWorkspacePath !== undefined && !(await sameExecutionPath(inputWorkspacePath, store.cwd)))
    throw new Error("Workspace mismatch");
  // 修复原因：main.ts 启动时将 store.cwd 规范化为物理 realpath，但 Host 项目与会话订阅
  // 保存的是软链接路径（如 /home/user/workspace vs /home/back/disk/home/user/workspace）。
  // 若回包把 workspacePath 改写成物理路径，subscribeConversationV4 的父链归属校验会因
  // 字符串不等抛 project.session-lineage-invalid，session/read 也会在 task-index 中找不到行。
  const responseWorkspacePath =
    inputWorkspacePath ??
    ((await sameExecutionPath(workspaceId, store.cwd)) ? workspaceId : store.cwd);
  // task-index 按 workspaceIdentity 持久化；只改 workspaceKey 会把远端新会话
  // 写进本地路径分区。身份只取 Host 已授权的 workspaceId，不能从路径猜测远端。
  const workspace = {
    workspacePath: responseWorkspacePath,
    workspaceKey: workspaceId,
    ...(workspaceId !== responseWorkspacePath || object(p.workspace ?? {}).workspaceIdentity
      ? { workspaceIdentity: workspaceId }
      : {}),
  };
  if (method === "session/list") {
    const sessionIds =
      p.sessionIds === undefined
        ? undefined
        : z.array(z.string().trim().min(1)).min(1).max(64).parse(p.sessionIds);
    const threads = sessionIds
      ? await listTargetedThreads(
          rpc,
          store.cwd,
          sessionIds,
          (id) => store.get(id)?.thread,
          (thread) => store.refreshActivityThread(thread),
          (id) => store.get(id)?.readOnly === "writer-conflict",
        )
      : await store.listAndStageForIndexRefresh();
    return {
      // 修复原因：辅助对话 child 不写入主任务表（tasks-index.sqlite），远程项目下
      // subscribeConversationV4 必须通过带 sessionIds 的 session/list 沿 parentSessionId
      // 回溯到主会话，再由主会话通过 assertRemoteTaskDirectories 校验项目归属。
      // 若对精确 sessionIds 查询也过滤 selection_side_chat，回溯会拿到空结果并用 child ID
      // 查主任务表，在远程项目下稳定触发 project.remote-project-required。
      // 因此仅在未传 sessionIds 的工作区列表枚举时隐藏辅助对话（spec: codex-selection-side-chat）。
      sessions: (sessionIds
        ? threads
        : threads.filter((thread) => !isSelectionSideChatThread(thread))
      ).map((thread) => {
        // 定向读取同样会等待其他行；出口只覆盖 activity，不回写旧 title/cwd 或等待期的旧 clock。
        const session = projectLegacySnapshot(store.activityThread(thread), store.cwd).session;
        session.workspace = workspace;
        return session;
      }),
    };
  }
  // 子代理目录：子线程被 sourceKinds 挡在任务列表外，这是唯一按父查询子线程的入口。
  if (method === "session/subagents") return listSessionSubagents(p, rpc, store);
  if (method === "session/index/read") {
    // 根因：task-index existing-only 重读不该拉起/恢复整段原生历史，也不该把 15MB 级
    // tool output 重新投影并穿越 stdio。历史只命中缓存；缺省模型另行走既有小配置读取。
    // Bridge 内部 scope 会附加 workspace；wire strict 合同仍只接受 sessionId。
    const parsed = shared.codezSessionIndexReadParamsSchema.parse({ sessionId: p.sessionId });
    const state = store.getLoaded(parsed.sessionId);
    if (!state) throw new Error("session-not-resident");
    const watermark = { logEpoch: state.epoch, revision: state.revision, seq: state.seq };
    const input = projectLegacySessionIndexInput(state.thread, responseWorkspacePath);
    input.session.workspace = workspace;
    if (!input.settings.model.current || !input.settings.thoughtLevel.current) {
      // 仅在线程模型/档位缺失时补小配置视图，与 full 的全局默认回退保持一致。
      // 等待期间若原生线程换代，旧捕获点不得带着新水位或旧模型落库。
      input.settings = await readControlModelSettings(
        { rpc, cwd: store.cwd, auxiliary: { supports: () => false } },
        threadModelOverride(state.thread),
      );
      if (
        state.epoch !== watermark.logEpoch ||
        state.revision !== watermark.revision ||
        state.seq !== watermark.seq
      ) {
        throw new Error("session-index-stale");
      }
    }
    return shared.codezSessionIndexReadResultSchema.parse({
      ...shared.projectSessionIndexContent(input),
      watermark,
    });
  }
  let sessionId: string;
  if (method === "session/create") {
    const parsed = shared.codezSessionCreateParamsSchema.parse(p);
    if (parsed.additionalDirectories?.some((path) => !isAbsolute(path)) || !isAbsolute(store.cwd))
      throw new Error("Native workspace roots must be absolute");
    const thread = decorateNativeThread(
      await rpc.request("thread/start", {
        cwd: store.cwd,
        historyMode: "paginated",
        model: parsed.model?.modelId,
        modelProvider: parsed.model?.providerId,
        ...(parsed.additionalDirectories
          ? { runtimeWorkspaceRoots: [...new Set([store.cwd, ...parsed.additionalDirectories])] }
          : {}),
        ...(parsed.codexProjectId !== undefined
          ? { threadSource: nativeProjectSource(parsed.codexProjectId) }
          : {}),
      }),
    );
    store.markStarted(thread);
    sessionId = string(thread.id);
  } else sessionId = string(p.sessionId, "sessionId");
  const additionalDirectories =
    method === "session/resume" || method === "session/read"
      ? z.array(z.string().min(1)).max(256).optional().parse(p.additionalDirectories)
      : undefined;
  const contentProfile =
    method === "session/read"
      ? z.enum(["full", "index"]).optional().parse(p.contentProfile)
      : undefined;
  let state = await store.ensure(sessionId, additionalDirectories);
  // 修复依据：辅助对话的驻留投影可省略继承正文，但显式 legacy 历史接口仍承诺原完整返回。
  // resident-only index/read 和定向 list 已在上方返回，不能落入这个按需补全入口。
  if (method === "session/read" || method === "session/messages" || method === "session/resume")
    state = await store.ensureFullHistory(sessionId);
  const native = { threadId: sessionId };
  const controlContext = { rpc, cwd: store.cwd, auxiliary: { supports: () => false } };
  if (isLegacyThreadSettingsMethod(method)) {
    assertWritableThreadState(state, method);
    assertNativeThreadIdleForSettings(state.thread);
  }
  switch (method) {
    case "session/create":
    case "session/read":
    case "session/resume":
      break;
    case "session/messages": {
      const snapshot = projectLegacySnapshot(state.thread, store.cwd);
      return shared.codezSessionMessagesResultSchema.parse({ messages: snapshot.messages });
    }
    case "session/setModel": {
      const selection = shared.modelSelectionSchema.parse(p.model);
      // 跨 provider 换模型由 codex 原生按 catalog 路由；线程 provider 记录跟随选择。
      await rpc.request("thread/settings/update", { ...native, ...selectionOverrides(selection) });
      store.applySettings(sessionId, {
        ...selectionOverrides(selection),
        modelProvider: selection.providerId,
      });
      break;
    }
    case "session/setThoughtLevel":
      await rpc.request("thread/settings/update", { ...native, effort: p.thoughtLevel });
      store.applySettings(sessionId, { effort: p.thoughtLevel });
      break;
    case "session/setMode": {
      // 显式切换与 v4 sendText 同一迁移规则（specs/codex-permission-modes.md）。
      const mode = string(p.mode);
      const permissions = await turnPermissionIntent(controlContext, state.thread, mode);
      const settings = {
        ...native,
        ...turnMode(
          mode,
          string(state.thread.model),
          undefined,
          state.thread.reasoningEffort as string | undefined,
          permissions,
        ),
      };
      assertNativeThreadIdleForSettings(state.thread);
      await rpc.request("thread/settings/update", settings);
      store.applySettings(sessionId, settings);
      store.rememberMode(sessionId, mode);
      break;
    }
    case "session/close":
      await rpc.request("thread/unsubscribe", native);
      // 桌面结果为 strict schema，额外 sessionId 会让成功卸载被误判为失败。
      return shared.codezSessionCloseResultSchema.parse({ closed: true });
    default:
      unsupported(method);
  }
  const snapshot = projectLegacySnapshot(state.thread, store.cwd);
  snapshot.session.workspace = workspace;
  // 修复根因：回包 settings 曾整体替换为全局 config 视图（config/read + model/list），
  // 把刚经 thread/settings/update 生效的线程级模型/档位覆盖回 config.toml 默认，
  // Bot（飞书/Telegram/微信）切模型后回包、任务索引回填与状态卡全部停在旧模型。
  // 目录与缺省档仍由全局视图提供；current 以线程状态（store.applySettings 后的真值）为准。
  snapshot.settings = await readControlModelSettings(
    controlContext,
    threadModelOverride(state.thread),
  );
  const validated = shared.codezSessionStateSnapshotSchema.parse(snapshot);
  // 原因：task-index 传来的 index 过去被桥接忽略，完整工具/推理历史曾使单条
  // bridge→Host 响应超 32 MiB。只剥离索引不读取的字段，不改消息身份和事实。
  return contentProfile === "index" ? shared.elideSessionSnapshotForIndex(validated) : validated;
}
