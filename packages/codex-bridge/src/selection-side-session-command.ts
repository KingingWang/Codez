import {
  commandPayloadSchemas,
  localTtftNow,
  type CommandEnvelope,
  type CommandResult,
} from "@codez/shared/codez-protocol-v4";
import type { CodexRpcPort } from "./contract.js";
import type { ThreadStateStore } from "./thread-state.js";
import {
  decorateNativeThread,
  nativeInput,
  projectThreadMode,
  rememberThreadMode,
  selectionOverrides,
  type ResolveAttachments,
} from "./command-input.js";
import { string } from "./json.js";
import {
  SELECTION_SIDE_CHAT_THREAD_SOURCE,
  selectionSideChatOwnTurns,
  withSelectionSideChatBoundary,
} from "./selection-side-chat.js";
import { hydrateSideChatHistory, readSideChatMetadata } from "./side-chat-history.js";
import type { CodexProviderKeyGate } from "./provider-key-gate.js";
import { emitBridgeStateDiagnostic, type BridgeStateDiagnostic } from "./diagnostics.js";

export interface SelectionSideSessionContext {
  rpc: CodexRpcPort;
  store: ThreadStateStore;
  attachments?: ResolveAttachments;
  providerKeyGate?: CodexProviderKeyGate;
  /** 创建阶段的安全聚合诊断（stderr 闭合字段）；诊断失败不影响 ACK。 */
  onSideChatCreation?: (diagnostic: BridgeStateDiagnostic) => void;
}

/** 一次创建的安全聚合度量：只有耗时、页数与轮数计数，没有正文、参数、路径或凭据。 */
interface SideChatCreationMetrics {
  forkMs: number;
  /** 元数据分页、父子求交与自有正文补齐的总耗时。 */
  metadataMs: number;
  registrationMs: number;
  firstInputMs: number;
  /** child 历史分页总数，含 full 降级分页；不含父分页或定向 item 补齐。 */
  metadataPages: number;
  inheritedTurns: number;
  ownTurns: number;
}

/**
 * 创建辅助对话 child：原生 fork + threadSource 持久化标记；fork 复制父历史作为
 * 模型参考上下文、保留源 turn id，fork 后立即可写。firstInput 只落 child，
 * 作为首条自有输入随带边界指令（spec: codex-selection-side-chat）。
 */
export async function createSelectionSideSession(
  command: CommandEnvelope,
  context: SelectionSideSessionContext,
): Promise<CommandResult> {
  const startedAt = localTtftNow();
  // 度量对象在失败路径上同样保留已完成的阶段，便于定位卡在哪一步。
  const metrics: SideChatCreationMetrics = {
    forkMs: 0,
    metadataMs: 0,
    registrationMs: 0,
    firstInputMs: 0,
    metadataPages: 0,
    inheritedTurns: 0,
    ownTurns: 0,
  };
  let outcome: "accepted" | "failed" = "failed";
  try {
    const result = await executeSelectionSideSession(command, context, metrics);
    outcome = "accepted";
    return result;
  } finally {
    // 这里的耗时只覆盖创建命令自身的阶段：不含 CommandRouter.admit 中父线程 ensure 的等待，
    // 也不代表 Renderer「点击到可输入」的端到端时延（那由 Host/E2E 侧测量）。
    emitBridgeStateDiagnostic(context.onSideChatCreation, {
      kind: "sideChatCreation",
      outcome,
      ...metrics,
      totalMs: Math.max(0, localTtftNow() - startedAt),
    });
  }
}

async function executeSelectionSideSession(
  command: CommandEnvelope,
  context: SelectionSideSessionContext,
  metrics: SideChatCreationMetrics,
): Promise<CommandResult> {
  const { rpc, store, attachments } = context;
  const p = commandPayloadSchemas.createSelectionSideSession.parse(command.payload);
  const parentId = string(command.sessionId, "sessionId");
  // 只认已完整加载的父线程：未 loaded 的父投影可能缺运行期覆写，不能当作继承事实。
  const parentThread = store.getLoaded(parentId)?.thread;
  const forkStartedAt = localTtftNow();
  // fork 是有副作用的创建命令，只执行一次；excludeTurns 只省略回包、不截断继承历史。
  // 原因：完整历史超过 bridge 的 32 MiB 单帧限制时，缺省 fork 回包会被丢弃，
  // 但原生 child 可能已经创建，重发会生成重复 child。
  const forked = decorateNativeThread(
    await rpc.request("thread/fork", {
      threadId: parentId,
      threadSource: SELECTION_SIDE_CHAT_THREAD_SOURCE,
      excludeTurns: true,
    }),
  );
  metrics.forkMs = localTtftNow() - forkStartedAt;
  const childId = string(forked.id);
  const metadataStartedAt = localTtftNow();
  // 根因：过去 full 分页重复搬运 UI 不显示的继承正文。
  // 依据：原生拥有完整历史；store 按真实父子 turn ID 求交后，仅补齐自有正文。
  const assertAvailable = () => {
    if (store.isDeleted(childId)) throw new Error("Thread was deleted; refresh the session list");
  };
  const history = await hydrateSideChatHistory({
    rpc,
    threadId: childId,
    assertAvailable,
    metadata: await readSideChatMetadata({
      rpc,
      threadId: childId,
      resolveBoundary: (childTurns) => store.sideChatBoundary(forked, childTurns),
      assertAvailable,
    }),
  });
  metrics.metadataPages = history.pages;
  const sideChat = history.sideChat;
  const ownTurns = selectionSideChatOwnTurns(history.turns, sideChat);
  metrics.ownTurns = ownTurns.length;
  // fail-open（父不可读）时没有任何轮被证明继承，计数如实为 0，不猜测隐藏。
  metrics.inheritedTurns = history.turns.length - ownTurns.length;
  // 根因：fork 响应可能缺运行期配置覆写，重新冷加载又引入冗余 read/resume/queue RPC。
  // 依据：合并已加载父线程的生效配置，与上面的历史边界一起原子安装，不再重新冷加载。
  const inheritedThread: Record<string, unknown> = {
    ...(typeof parentThread?.model === "string" && parentThread.model
      ? { model: parentThread.model }
      : {}),
    ...(typeof parentThread?.modelProvider === "string" && parentThread.modelProvider
      ? { modelProvider: parentThread.modelProvider }
      : {}),
    ...(typeof parentThread?.reasoningEffort === "string" && parentThread.reasoningEffort
      ? { reasoningEffort: parentThread.reasoningEffort }
      : {}),
    ...(parentThread?.collaborationMode !== undefined
      ? { collaborationMode: parentThread.collaborationMode }
      : {}),
    ...(parentThread?.approvalPolicy !== undefined
      ? { approvalPolicy: parentThread.approvalPolicy }
      : {}),
    ...(parentThread?.approvalsReviewer !== undefined
      ? { approvalsReviewer: parentThread.approvalsReviewer }
      : {}),
    ...(parentThread?.sandboxPolicy !== undefined
      ? { sandboxPolicy: parentThread.sandboxPolicy }
      : {}),
    ...forked,
    ...(typeof forked.model === "string" && forked.model
      ? { model: forked.model }
      : typeof parentThread?.model === "string" && parentThread.model
        ? { model: parentThread.model }
        : {}),
    ...(typeof parentThread?.modelProvider === "string" && parentThread.modelProvider
      ? { modelProvider: parentThread.modelProvider }
      : {}),
    ...(typeof forked.reasoningEffort === "string" && forked.reasoningEffort
      ? { reasoningEffort: forked.reasoningEffort }
      : typeof parentThread?.reasoningEffort === "string" && parentThread.reasoningEffort
        ? { reasoningEffort: parentThread.reasoningEffort }
        : {}),
    ...(forked.collaborationMode !== undefined
      ? { collaborationMode: forked.collaborationMode }
      : parentThread?.collaborationMode !== undefined
        ? { collaborationMode: parentThread.collaborationMode }
        : {}),
  };
  inheritedThread.turns = history.turns;
  // 记住的权限档位必须在登记前写入：安装是一次性可见的，发布后不再补改字段。
  if (parentThread) rememberThreadMode(inheritedThread, projectThreadMode(parentThread));
  metrics.metadataMs = localTtftNow() - metadataStartedAt;
  const registrationStartedAt = localTtftNow();
  // 修复原因：过去先 markStarted（已 loaded 且已发布变更）再 await 求交补 sideChat，
  // 中间态里继承轮既可见又没有裁剪边界，订阅者可能投影出继承历史或对元数据轮 fatal。
  // 修复依据：thread、边界与 loaded 由 store 原子登记后才发布（installLoadedThread）。
  const childState = store.installLoadedThread(childId, inheritedThread, { sideChat });
  metrics.registrationMs = localTtftNow() - registrationStartedAt;
  if (!p.firstInput) return { type: "createSelectionSideSession", sessionId: childId };
  const firstInputStartedAt = localTtftNow();
  const childInput = await nativeInput(
    withSelectionSideChatBoundary(p.firstInput.text),
    undefined,
    childId,
    attachments,
  );
  // fork 继承父线程供应商；显式选择优先，缺省时由门禁回退到 config 默认供应商。
  await context.providerKeyGate?.assertTurnAllowed(
    p.firstInput.modelSelection?.providerId ??
      (typeof childState.thread.modelProvider === "string"
        ? childState.thread.modelProvider
        : undefined),
  );
  const started = await rpc.request("turn/start", {
    threadId: childId,
    input: childInput,
    clientUserMessageId: command.commandId,
    ...selectionOverrides(p.firstInput.modelSelection),
  });
  if (p.firstInput.modelSelection) {
    store.applySettings(childId, {
      model: p.firstInput.modelSelection.modelId,
      modelProvider: p.firstInput.modelSelection.providerId,
      ...(p.firstInput.modelSelection.options?.reasoningLevel
        ? { effort: p.firstInput.modelSelection.options.reasoningLevel }
        : {}),
    });
  }
  store.acceptTurnResponse(childId, started);
  metrics.firstInputMs = localTtftNow() - firstInputStartedAt;
  return {
    type: "createSelectionSideSession",
    sessionId: childId,
    input: { delivery: "startNow", inputId: command.commandId },
  };
}
