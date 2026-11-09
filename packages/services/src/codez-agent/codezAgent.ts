import type {
  V4SessionDeletionParams,
  V4SessionDeletionExecuteParams,
  V4SessionDeletionPreview,
  V4SessionDeletionPreviewBatchParams,
  V4SessionDeletionPreviewBatchResult,
  V4SessionDeletionResult,
} from "@codez/shared/codez-protocol-v4";
import type { PluginUiToolResultNotification } from "@codez/shared/mcp-apps";
import type {
  ContextComposition,
  ContextCompositionChangedEvent,
  ModelRequestMetricsFact,
} from "@codez/shared/codez-protocol-v4";
import type { CodezAgentContextCompositionParams } from "#src/codez-agent/contextCompositionClient.js";
import type {
  CodezAgentPluginMentionItemsParams,
  CodezAgentPluginMentionItemsResult,
} from "#src/codez-agent/pluginHostQueriesClient.js";
import type {
  BackgroundBashOutputResult,
  SessionDebugSnapshot,
  CodezSessionContentProfile,
  CodezSessionIndexReadResult,
  DesktopBrowserCommandRelayRequest,
  DesktopBrowserCommandRelayResponse,
  DesktopBrowserControlUpdate,
} from "@codez/shared";
/* eslint-disable max-lines -- Codez agent service 接口集中声明 protocol/session/workspace 方法，拆分会增加 service descriptor 迁移成本。 */
import type { RemoteConversationTelemetryEvent } from "@codez/shared/conversation-telemetry";
import type { Event, IDisposable } from "@codez/rpc";
import { ServiceChannels } from "@codez/shared";
import type { AppUsageRange, AppUsageSnapshot, CodezTaskTokenUsageResult } from "@codez/shared";
import type { DynamicWorkflowMode } from "@codez/shared";
import type { CodezAutomation, CodezAutomationRun } from "@codez/shared";
import type {
  CodexRequest,
  CodezStorageStartupState,
  CodezDeliveryKind,
  CodezAgentMcpServer,
  CodezBackgroundTurnAttribution,
  TraceId,
  CodezSessionCompactResult,
  CodezSessionGoalAction,
  CodezSessionGoalResult,
  CodezMessageWithParts,
  ModelSelection,
  CodezSessionImportHistory,
  CodezPermissionRequestParams,
  AgentLaneResourceSample,
  CodezMcpTelemetryEvent,
  CodezMcpResourceSample,
  CodezToolExecResource,
  CodezProcessChildProcess,
  CodezMcpListResult,
  WorkspaceMcpTrustDecision,
  CodezWorkspaceMcpTrustResult,
  CodezPluginsListResult,
  CodezAgentRoleScope,
  CodezAgentRoleWriteInput,
  CodezAgentsListResult,
  CodezCatalogModelEntry,
  CodezCatalogReadModelsResult,
  CodezCatalogReadResult,
  CodezAgentsWriteResult,
  CodezMcpProjectConfigWriteAction,
  CodezMcpProjectConfigWriteResult,
  CodezHooksConfigScope,
  CodezHooksConfigWriteAction,
  CodezHookCommandEntry,
  CodezHooksConfigWriteResult,
  CodezPluginsOverviewResult,
  CodezPluginsMarketplaceMutationResult,
  CodezPluginsInstallResult,
  CodezPluginsReferenceCatalogResult,
  CodezSkillsReferenceCatalogResult,
  CodezMcpReadResourceResult,
  CodezMcpUiCallToolResult,
  CodezMcpUiCancelCallResult,
  CodezMcpUiReadResourceResult,
  CodezMcpUiListResourcesResult,
  CodezMcpUiAppToolAcceptedResult,
  CodezMcpUiRegisterAppToolsResult,
  CodezMcpUiUnregisterAppToolsResult,
  CodezMcpUiListResourceTemplatesResult,
  CodezPluginsListUiSurfacesResult,
  CodezWorkflowsDeleteResult,
  CodezWorkflowsForRunResult,
  CodezWorkflowsGetResult,
  CodezWorkflowsListResult,
  CodezWorkflowsMoveResult,
  CodezWorkflowsRunsResult,
  CodezWorkflowsSaveResult,
  CodezWorkflowsUpdateMetaResult,
  CodezPluginsUninstallResult,
  CodezPluginsRestoreBuiltinResult,
  CodezPluginsConfigureResult,
  CodezPluginsDescribeResult,
  CodezPluginsValidateResult,
  CodezPluginsSetEnabledResult,
  CodezPluginsWorkspaceTrustResult,
  CodezPluginsCancelOperationResult,
  CodezPluginOperationProgressNotification,
  CodezProviderRuntimeHeadersRequestParams,
  RequestVerificationConfig,
  CodezProviderRuntimeHeadersCancelled,
  CodezProviderTestModelConnectivityParams,
  CodezProviderTestModelConnectivityResult,
  CodezUserInputRequestParams,
  CodezUserInputResponse,
  CodezSessionEvent,
  CodezSessionInfo,
  CodezSessionMode,
  CodezSessionPersistence,
  CodezSessionSendResult,
  CodezSessionRequestRuntimePreferencesParams,
  CodezSessionRuntimePreferencesResult,
  CodezSessionStateSnapshot,
  CodezSessionSubagentsResult,
  CodezStateUpdatedNotification,
  CodezTaskClientMode,
  CodezBrowserAmbientContext,
  CodezWorkspacePresentation,
  CodezWorkspaceGenerateTextResult,
  CodezWorkspaceGenerateTextParams,
  CodezWorkspaceHookTrustGrantResult,
  CodezAutomationBotDeliveryTarget,
} from "@codez/shared";
import type {
  ClientHello,
  CommandAck,
  CommandEnvelope,
  CommandKey,
  CommandsQueryResult,
  ConversationTopicWireCandidate,
  ConversationTelemetryInput,
  CuaPermissionObservation,
  ConversationRowTarget,
  HelloMessage,
  SessionsIndexTopicWireCandidate,
  SessionsIndexReconcileResult,
  V4AttachmentBeginResult,
  V4AttachmentChunkResult,
  V4AttachmentCommitResult,
  V4AttachmentPreviewSourceResult,
  V4AttachmentReadResult,
  V4ConversationAttachmentReadResult,
  V4ConversationAttachmentStatResult,
  V4ConnectionFlowState,
  V4ConversationFileChangesResult,
  V4ConversationFileRewindPreviewResult,
  V4ConversationInputPredictionResult,
  V4ConversationPlansResult,
  V4ConversationWorkflowRunEventsResult,
  V4ConversationWorkflowRunArtifactDataResult,
  V4ConversationWorkflowRunArtifactReadResult,
  V4ConversationWorkflowRunArtifactsResult,
  V4ConversationWorkflowRunNodeResultResult,
  V4ConversationWorkflowRunWorkspaceResult,
  V4ConversationWorkflowRunsResult,
  CodexConversationHistoryRunsParams,
  CodexConversationHistoryRunsResult,
  V4ConversationRowPayloadResult,
  V4ConversationRowsRangeResult,
  V4ConversationResyncResult,
  V4ConversationSubscribeResult,
  V4SessionsIndexSubscribeResult,
  V4WorkspaceConfigSubscribeResult,
  WorkspaceConfigTopicWireCandidate,
} from "@codez/shared/codez-protocol-v4";
import type {
  V4SessionDataMeasureResult,
  V4SessionDataParams,
  V4SessionDataPurgeResult,
} from "@codez/shared/codez-protocol-v4";
import { createServiceDescriptor } from "../descriptors.js";
import type { CodexUsageCacheSnapshot } from "../usage-stats/codexUsageObservationCache.js";

export * from "./codezAgentPluginParams.js";
export * from "./codezAgentWorkflowParams.js";
export type { CodezAgentContextCompositionParams } from "#src/codez-agent/contextCompositionClient.js";
export type {
  CodezAgentPluginMentionItemsParams,
  CodezAgentPluginMentionItemsResult,
} from "#src/codez-agent/pluginHostQueriesClient.js";
import type {
  CodezAgentAddPluginMarketplaceParams,
  CodezAgentAutomationIdParams,
  CodezAgentCancelPluginOperationParams,
  CodezAgentConfigurePluginParams,
  CodezAgentResetPluginConfigParams,
  CodezAgentCreateAutomationParams,
  CodezAgentDeleteAutomationRunParams,
  CodezAgentDescribePluginParams,
  CodezAgentInstallPluginParams,
  CodezAgentListMcpServerStatusesParams,
  CodezAgentPluginViewParams,
  CodezAgentPluginReferenceCatalogParams,
  CodezAgentSkillReferenceCatalogParams,
  CodezAgentReadMcpResourceParams,
  CodezAgentReadMcpResourceForUiParams,
  CodezAgentListMcpResourcesForUiParams,
  CodezAgentAppToolCallForUiParams,
  CodezAgentAppToolInstanceForUiParams,
  CodezAgentRegisterAppToolsForUiParams,
  CodezAgentResolveAppToolCallForUiParams,
  CodezAgentMcpResourceSubscriptionForUiParams,
  CodezAgentCallMcpToolForUiParams,
  CodezAgentCancelMcpToolCallForUiParams,
  CodezAgentResolveSuggestedPluginReferenceParams,
  CodezAgentRemovePluginMarketplaceParams,
  CodezAgentRestoreBuiltinPluginParams,
  CodezAgentSetPluginEnabledParams,
  CodezAgentSetWorkspacePluginTrustParams,
  CodezAgentSetAutomationEnabledParams,
  CodezAgentUninstallPluginParams,
  CodezAgentUpdatePluginMarketplaceParams,
  CodezAgentUpdatePluginParams,
  CodezAgentUpdateAutomationParams,
  CodezAgentValidatePluginParams,
  CodezAgentWorkspaceTarget,
} from "./codezAgentPluginParams.js";
import type {
  CodezAgentDeleteSavedWorkflowParams,
  CodezAgentFindSavedWorkflowForRunParams,
  CodezAgentGetSavedWorkflowParams,
  CodezAgentListSavedWorkflowRunsParams,
  CodezAgentListSavedWorkflowsParams,
  CodezAgentMoveSavedWorkflowParams,
  CodezAgentSaveSavedWorkflowFromRunParams,
  CodezAgentUpdateSavedWorkflowMetaParams,
} from "./codezAgentWorkflowParams.js";

export interface CodezAgentSessionTarget extends CodezAgentWorkspaceTarget {
  sessionId: string;
}

export interface CodezAgentResumeSessionParams extends CodezAgentSessionTarget {
  additionalDirectories?: string[];
  model?: ModelSelection;
  thoughtLevel?: string;
  mcpServers?: CodezAgentMcpServer[];
  // 冷恢复会重建 runtime，工具面隔离必须和 create 保持同一安全边界（CUA 只放行 codez-cua 工具、
  // 禁 Bash 等）。否则 resume 后模型可见工具面/执行权限会比创建时更宽。
  toolAllowlist?: string[];
  toolDenylist?: string[];
}

export interface CodezAgentInitializeResult {
  available: boolean;
  workspaceKey: string;
  protocolName?: string;
  protocolVersion?: number;
  transportKind?: "stdio" | "websocket";
  reason?: string;
  reasonCode?: "provider_not_ready";
}

export interface CodezAgentRunAutomationNowResult {
  status: "queued" | "duplicate";
}

export interface CodezAgentWorkspaceRuntimeIdentity {
  generation: number;
  identity: string;
  processId?: number;
  workspaceKey: string;
}

export const CODEZ_AGENT_RUNTIME_UNAVAILABLE_CODE = "CODEZ_AGENT_RUNTIME_UNAVAILABLE";

export type CodezAgentRuntimePolicy = "start-if-needed" | "existing-only";

export interface CodezAgentRuntimeLifecycleEvent extends CodezAgentWorkspaceTarget {
  workspaceKey: string;
  runtimeIdentity: CodezAgentWorkspaceRuntimeIdentity;
  state: "available" | "unavailable";
}

/**
 * runtime 进程意外退出（晚于同一进程的 unavailable，退出码已知）。只用于向用户说明原因；
 * 回合、子代理的收口由 CLI 投影在重连后给出，界面不据此改写会话状态。
 */
export interface CodezAgentRuntimeExitedEvent extends CodezAgentWorkspaceTarget {
  workspaceKey: string;
  runtimeIdentity: CodezAgentWorkspaceRuntimeIdentity;
  exitCode: number | null;
  signal: string | null;
  /** `native_out_of_memory`：Windows 0xE0000008，系统可提交内存耗尽。 */
  cause?: "native_out_of_memory";
  exitedAt: number;
}

export type CodezAgentCuaPermissionObservation = CuaPermissionObservation &
  CodezAgentWorkspaceTarget;

export interface CodezAgentCreateSessionParams extends CodezAgentWorkspaceTarget {
  projectId?: string | null;
  additionalDirectories?: string[];
  sessionId?: string;
  sessionTraceId?: TraceId;
  parentSessionId?: string;
  mode?: CodezSessionMode;
  model?: ModelSelection;
  persistence?: CodezSessionPersistence;
  thoughtLevel?: string;
  /** automation 执行会话关闭模型二次命名，保持首条用户 query 作为稳定标题。 */
  titleGenerationEnabled?: boolean;
  mcpServers?: CodezAgentMcpServer[];
  toolAllowlist?: string[];
  toolDenylist?: string[];
  importedHistory?: CodezSessionImportHistory;
}

export interface CodezAgentListSessionsParams extends CodezAgentWorkspaceTarget {
  sessionIds?: string[];
  runtimePolicy?: CodezAgentRuntimePolicy;
  limit?: number;
}

export interface CodezAgentListSessionSubagentsParams extends CodezAgentSessionTarget {
  endedCursor?: string;
  endedLimit?: number;
  /** 远程 workspace 的宿主连接身份；只用于选择现有 Host，不进入 CLI wire query。 */
  remoteSessionId?: string;
}

export interface CodezAgentAppUsageParams {
  range: AppUsageRange;
  timeZone?: string;
}

export interface CodezAgentTaskTokenUsageParams extends CodezAgentSessionTarget {}

export interface CodezAgentReadSessionParams extends CodezAgentSessionTarget {
  deliveryKind?: CodezDeliveryKind;
  messageLimit?: number;
  afterSeq?: number;
  /** 被动索引/观察者只能读取现有 runtime，禁止为了读快照拉起 session。 */
  runtimePolicy?: CodezAgentRuntimePolicy;
  /** "index" 仅供 task index：返回剥离大载荷的同结构 snapshot，禁止回写 UI 状态。 */
  contentProfile?: CodezSessionContentProfile;
}

export interface CodezAgentReadSessionIndexParams extends CodezAgentSessionTarget {
  deliveryKind?: CodezDeliveryKind;
}

export interface CodezAgentReadSessionMessagesParams extends CodezAgentSessionTarget {
  afterMessageId?: string;
  limit?: number;
  direction?: "forward" | "backward";
}

export interface CodezAgentReadSessionEventsParams extends CodezAgentSessionTarget {
  afterSeq?: number;
  limit?: number;
  /** App 后台状态读取只观察现有 CLI，不因 runtime 消失重启。 */
  runtimePolicy?: CodezAgentRuntimePolicy;
}

export type CodezAgentReadWorkspacePresentationParams = CodezAgentWorkspaceTarget;

export interface CodezAgentGrantWorkspaceHookTrustParams extends CodezAgentWorkspaceTarget {
  bundleDigest: string;
  hookDeclarationDigest: string;
}

export interface CodezAgentSendPromptParamsBase extends CodezAgentSessionTarget {
  modelSelection?: ModelSelection;
  modelSelectionBasis?: ModelSelection;
  modelExecution?: import("@codez/shared/codez-protocol-v4").CommandPayloadMap["sendText"]["modelExecution"];
  inputId?: string;
  queryId?: string;
  messageId?: string;
  sessionTraceId?: TraceId;
  content: string;
  attachments?: Record<string, unknown>[];
  /** provider-only 的当前 IAB 状态；UI/session persistence 仍使用 content 原文。 */
  browserAmbientContext?: CodezBrowserAmbientContext;
  clientMode?: CodezTaskClientMode;
  expectedRevision?: number;
  expectedProviderRevision?: string;
  runtimeProviderHeaders?: Record<string, string>;
  toolDenylist?: string[];
  /** Bot 来源 turn 的稳定回推地址；只在当前 turn 内供 CronCreate 读取。 */
  botDeliveryTarget?: CodezAutomationBotDeliveryTarget;
}

export type CodezAgentSendPromptParams = CodezAgentSendPromptParamsBase &
  CodezBackgroundTurnAttribution;

export interface CodezAgentCompactParams extends CodezAgentSessionTarget {
  inputId?: string;
  instructions?: string;
  expectedRevision?: number;
}

export interface CodezAgentGoalParams extends CodezAgentSessionTarget {
  inputId?: string;
  action: CodezSessionGoalAction;
  objective?: string;
  expectedRevision?: number;
}

export interface CodezAgentSetModelParams extends CodezAgentSessionTarget {
  model: ModelSelection;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface CodezAgentSetThoughtLevelParams extends CodezAgentSessionTarget {
  thoughtLevel?: string;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface CodezAgentSetModeParams extends CodezAgentSessionTarget {
  mode: CodezSessionMode;
  expectedRevision?: number;
}

export interface CodezAgentGenerateWorkspaceTextParams extends CodezAgentWorkspaceTarget {
  selection: CodezWorkspaceGenerateTextParams["selection"];
  prompt?: string;
  messages?: CodezWorkspaceGenerateTextParams["messages"];
  tools?: CodezWorkspaceGenerateTextParams["tools"];
  querySource: string;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /**
   * 协议层 RPC 超时。thinking 模型的长请求会超过协议 client 默认的
   * 3 分钟；调用方必须把自身 deadline 透传到这里，否则默认超时先触发、
   * 还会被 onRequestTimeout 误判 stale 杀进程。
   */
  requestTimeoutMs?: number;
}

export interface CodezAgentTestModelConnectivityParams extends CodezAgentWorkspaceTarget {
  selection: CodezProviderTestModelConnectivityParams["selection"];
  signal?: AbortSignal;
}

// 合并时曾混用 Agent 完整鉴权响应；UI 只能回传请求校验，账号鉴权必须由 Host 合成。
export type ProviderRuntimeHeadersUiResponse =
  | { headersApplied: true; runtimeProviderHeaders: Record<string, string>; errorMessage?: string }
  | { headersApplied: false; errorMessage?: string };

export interface CodezAgentRespondProviderRuntimeHeadersParams extends CodezAgentSessionTarget {
  requestId: string;
  response: ProviderRuntimeHeadersUiResponse;
}

export interface CodezAgentSessionRuntimePreferencesRequest extends CodezSessionRequestRuntimePreferencesParams {
  requestId: string;
}

export interface CodezAgentRespondSessionRuntimePreferencesParams {
  requestId: string;
  resolution:
    | { status: "resolved"; preferences: CodezSessionRuntimePreferencesResult }
    | { status: "failed"; message: string };
}

export interface CodezAgentSessionSubscribeParams extends CodezAgentSessionTarget {
  deliveryKind: CodezDeliveryKind;
  afterSeq?: number;
  includeSnapshot?: boolean;
  eventCoalescing?: {
    mode: "background-summary";
    intervalMs?: number;
  };
}

// ── v4 conversation 通道（竖切）──
// host 只做转发：subscribe/unsubscribe/command 透传给 CLI v4 gateway，
// v4/conversation/frame 通知按 workspace fan-out 给 renderer。

export interface CodezAgentConversationSubscribeParams extends CodezAgentSessionTarget {
  retryInitialization?: string;
  /** 水位不变量：仅当客户端真持有该时刻一致状态才允许带。 */
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
}

export interface CodezAgentConversationUnsubscribeParams extends CodezAgentWorkspaceTarget {
  subscriptionId: string;
  runtimePolicy?: CodezAgentRuntimePolicy;
}

export interface CodezAgentConversationResyncParams extends CodezAgentWorkspaceTarget {
  subscriptionId: string;
  base: { logEpoch: string; seq: number } | null;
  forceSnapshot?: boolean;
  runtimePolicy?: CodezAgentRuntimePolicy;
}

/** 行分页 query（rows/range）：按游标向上取一窗历史行。 */
export interface CodezAgentConversationRowsRangeParams extends CodezAgentSessionTarget {
  /** 取 rowId < beforeRowId 的行；缺省 = 从当前尾部向前。 */
  beforeRowId?: number;
  /** 1..rowsRangeMaxLimit（200）。 */
  limit: number;
  /**
   * 手机预加载：只读热会话。工作区 CLI 未运行、执行端不支持、会话不在内存都报
   * proto.sessionNotResident，不拉起进程、不冷恢复。
   */
  residency?: "resident-only";
}

/** 按 rowId 按需读取折叠 toolCall / reasoning 行的完整载荷。 */
export interface CodezAgentConversationRowPayloadParams extends CodezAgentSessionTarget {
  rowId: number;
}

/** 当前有效分支里的终态 ExitPlanMode 目录。 */
export type CodezAgentConversationPlansParams = CodezAgentSessionTarget;

/** 手机远控输入预测（ghost hint）；线格式见 docs/web-remote-control/mobile-input-prediction.md。 */
export interface CodezAgentConversationInputPredictionParams extends CodezAgentSessionTarget {
  /** 手机当前看到的会话 revision；参与 CLI 侧缓存键，回包据此丢弃过期结果。 */
  revision: number;
  /** 当前草稿；缺省/空 = 预测下一条输入，非空 = 续写草稿。 */
  draft?: string;
  /** 手机侧请求 id，原样回声，用于丢弃过期回包。 */
  requestId?: string;
}

/** workflow run 的事件日志分页（详情页审计面）；cursor = journal sequence。 */
export interface CodezAgentConversationWorkflowRunEventsParams extends CodezAgentSessionTarget {
  runId: string;
  afterSequence?: number;
  limit?: number;
}

/** dwf run 的枚举（重启后的发现查询）。 */
export interface CodezAgentConversationWorkflowRunsParams extends CodezAgentSessionTarget {
  limit?: number;
}

/** Codex 原生 turn 的独立只读历史投影查询。 */
export interface CodezAgentCodexHistoryRunsParams extends CodezAgentSessionTarget {
  limit?: number;
  status?: CodexConversationHistoryRunsParams["status"];
  beforeTurnId?: string;
}

// ── dwf 用户面产物──
// ⚠ 术语：artifact = 脚本经 `artifact.*` 发布给**用户**看的产出（文件 / markdown / 预置看板），
// 不是 run 的顶层返回值（引擎内部对后者的同名叫法）。

/** 产物清单；UI 冷恢复与中枢详情的 durable 读法。 */
export interface CodezAgentConversationWorkflowRunArtifactsParams extends CodezAgentSessionTarget {
  runId: string;
}

/** 预置看板的取数面；cursor = journal sequence（严格大于）。 */
export interface CodezAgentConversationWorkflowRunArtifactDataParams extends CodezAgentSessionTarget {
  runId: string;
  artifactId: string;
  afterSequence?: number;
  limit?: number;
}

/** 内容产物的字节，一次一块（≤ 512 KiB，形状逐字照 attachmentRead）。 */
export interface CodezAgentConversationWorkflowRunArtifactReadParams extends CodezAgentSessionTarget {
  runId: string;
  artifactId: string;
  version: number;
  offset: number;
  limit: number;
}

// ── dwf 工作区 transcript──
/** 轻行清单：一个 run 的 files.* / git.* / world.run 行，不带正文。 */
export interface CodezAgentConversationWorkflowRunWorkspaceParams extends CodezAgentSessionTarget {
  runId: string;
}

/** 一个工作区节点的正文，按 maxBytes 保形有界化（缺省与上限在 CLI 网关侧）。 */
export interface CodezAgentConversationWorkflowRunNodeResultParams extends CodezAgentSessionTarget {
  runId: string;
  siteId: string;
  ordinal: number;
  maxBytes?: number;
}

export interface CodezAgentBackgroundBashOutputParams extends CodezAgentSessionTarget {
  workId: string;
}

export interface CodezAgentConversationFileChangesParams extends CodezAgentSessionTarget {
  target: ConversationRowTarget;
  baseRevision: number;
  baseLogEpoch: string;
}

export interface CodezAgentConversationFileRewindPreviewParams extends CodezAgentSessionTarget {
  target: ConversationRowTarget;
  baseRevision: number;
  baseLogEpoch: string;
}

/**
 * Host 进程内的受管 worktree 服务发送命令时设置的标记。只有带此标记的命令可以携带
 * createSession.cwd / worktreeCreation 与 forkAssistant.targetCwd；Symbol 键无法经 RPC 序列化伪造。
 */
export const HOST_WORKTREE_COMMAND: unique symbol = Symbol("codez.hostWorktreeCommand");
export interface CodezAgentConversationFileRewindProjectionOverlayParams extends CodezAgentSessionTarget {
  target: ConversationRowTarget;
  turnId: string;
}

export interface CodezAgentConversationCommandParams extends CodezAgentWorkspaceTarget {
  /** 仅 Host 消费；显式 NULL 表示全局任务，不向 CLI 发送项目概念。 */
  projectId?: string | null;
  envelope: CommandEnvelope;
  /** 只有 Host 进程内的受管 worktree 服务设置（见 HOST_WORKTREE_COMMAND）。 */
  [HOST_WORKTREE_COMMAND]?: true;
  /** 仅 host 内部用于 Browser Use runtime 边界，不进入 v4 wire envelope。 */
  clientMode?: CodezTaskClientMode;
}

export interface CodezAgentCommandsQueryParams extends CodezAgentWorkspaceTarget {
  clock?: true;
  commands: CommandKey[];
}

/** UI 不携带 connectionId；connection scope 以 trusted carrier 注入 wire identity。 */
export interface CodezAgentAttachmentBeginParams extends CodezAgentSessionTarget {
  uploadId: string;
  fileName: string;
  mime: string;
  totalBytes: number;
  totalChunks: number;
  checksum: string;
}

export interface CodezAgentAttachmentChunkParams extends CodezAgentSessionTarget {
  uploadId: string;
  chunkIndex: number;
  dataBase64: string;
}

export interface CodezAgentAttachmentTerminalParams extends CodezAgentSessionTarget {
  uploadId: string;
}

export interface CodezAgentAttachmentReadParams extends CodezAgentSessionTarget {
  ref: string;
  target?: ConversationRowTarget;
  attachmentIndex?: number;
  offset: number;
  limit: number;
}

export interface CodezAgentConversationAttachmentReadParams extends CodezAgentSessionTarget {
  ref: string;
  target: ConversationRowTarget;
  attachmentIndex: number;
  offset: number;
  limit: number;
}

export interface CodezAgentConversationAttachmentStatParams extends CodezAgentSessionTarget {
  ref: string;
  target: ConversationRowTarget;
  attachmentIndex: number;
}

export interface CodezAgentAttachmentPreviewSourceParams extends CodezAgentSessionTarget {
  ref: string;
  target?: ConversationRowTarget;
  attachmentIndex?: number;
}

/** host scope 内部 transport 控制面；connectionId 只能经 trusted carrier 注入。 */
export interface CodezAgentConnectionFlowParams extends CodezAgentWorkspaceTarget {
  state: V4ConnectionFlowState;
}

/** sessions-index：workspace 级列表订阅（无 sessionId 维度）。 */
export interface CodezAgentSessionsIndexSubscribeParams extends CodezAgentWorkspaceTarget {
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
  /**
   * 订阅者作用域后缀：CLI 侧重订阅替换按 (connectionId, topic) 判定，
   * host 进程内多个独立消费者（renderer 侧栏 / task-index syncer）订阅同一 topic 时
   * 必须用不同 connectionId，否则互相替换对方的订阅代际。缺省共享 host 连接 id。
   */
  subscriberScope?: string;
  /**
   * task-list 等被动观察者必须使用 existing-only；runtime 不存在时返回稳定 unavailable，
   * 禁止为了建立列表订阅而启动 Agent。缺省保持显式会话入口的旧行为。
   */
  runtimePolicy?: CodezAgentRuntimePolicy;
}

/** workspace-config：workspace 级配置目录订阅（config options + slash 目录）。 */
export interface CodezAgentWorkspaceConfigSubscribeParams extends CodezAgentWorkspaceTarget {
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
  subscriberScope?: string;
  runtimePolicy?: CodezAgentRuntimePolicy;
}

/** Host 为 App 应答方绑定的本次配置；不扩展 Agent wire 协议。 */
export type CodezAgentProviderRuntimeHeadersRequest = CodezProviderRuntimeHeadersRequestParams & {
  requestVerificationConfig?: RequestVerificationConfig;
};

export type CodezAgentServiceEvent =
  | { type: "session.event"; event: CodezSessionEvent }
  | { type: "state.updated"; notification: CodezStateUpdatedNotification }
  | { type: "permission.request"; request: CodezPermissionRequestParams }
  | { type: "userInput.request"; request: CodezUserInputRequestParams }
  | {
      type: "userInput.response";
      requestId: string;
      response: CodezUserInputResponse;
    }
  | { type: "providerRuntimeHeaders.request"; request: CodezAgentProviderRuntimeHeadersRequest }
  | { type: "snapshot"; snapshot: CodezSessionStateSnapshot };

export interface CodezAgentAppRuntimePreferences {
  askUserQuestionAutoResolutionEnabled: boolean;
  modelIoFullRetentionEnabled?: boolean;
  pluginAutoRecommendationEnabled?: boolean;
  /** Host 记忆总开关；缺省不改动 CLI 侧现状（兼容旧调用方）。 */
  memoryEnabled?: boolean;
  /** 对话中注入记忆；缺省按 CLI 本地配置。 */
  memoryUseEnabled?: boolean;
  /** 成功 turn 后自动提取记忆；缺省按 CLI 本地配置。 */
  memoryExtractionEnabled?: boolean;
  /** 记忆提取专用模型；null/缺省 = 跟随会话模型。 */
  memoryExtractionModel?: ModelSelection | null;
}

export interface CodezAgentLocalRuntimeChildProcesses {
  pid: number;
  provider: string;
  workspacePath: string;
  lane?: string;
  children: CodezProcessChildProcess[];
}

export interface CodezAgentStorageStartupSnapshot {
  generation: number;
  state: CodezStorageStartupState | null;
}

// Codex 子智能体（agent roles）文件管理参数。agents/* 是 bridge 控制面方法族，
// 载体必须是真实 workspace client——project scope 解析 `<cwd>/.codex/agents`，
// 远程 workspace 由远端 bridge 进程解析其 CODEX_HOME（spec：specs/codex-desktop-subagents.md）。
export interface CodezAgentWriteAgentRoleParams extends CodezAgentWorkspaceTarget {
  scope: CodezAgentRoleScope;
  /** 提供 = 更新既有角色（不支持改名）；缺省 = 新建。 */
  originalName?: string;
  role: CodezAgentRoleWriteInput;
}

/**
 * Codex 项目层 MCP 配置写入（spec: specs/codex-desktop-mcp-settings.md）。
 * 载体铁律与 listAgentRoles 相同：项目配置文件在 workspace 所属机器上，
 * 远程 workspace 必须由远端 bridge 进程写。
 */
export interface CodezAgentMcpProjectConfigWriteParams extends CodezAgentWorkspaceTarget {
  action: CodezMcpProjectConfigWriteAction;
  name: string;
  config?: Record<string, unknown>;
  enabled?: boolean;
  dotCodexFolder?: string;
}

/**
 * Codex 用户层/项目层 hooks.json 配置写入（spec: specs/codex-desktop-hooks-and-commands.md）。
 * 载体铁律与 writeCodexProjectMcpConfig 相同：必须经真实 workspace carrier 发往目标机器 bridge。
 */
export interface CodezAgentHooksConfigWriteParams extends CodezAgentWorkspaceTarget {
  scope: CodezHooksConfigScope;
  action: CodezHooksConfigWriteAction;
  dotCodexFolder?: string;
  target?: CodezHookCommandEntry;
  hook?: CodezHookCommandEntry;
}

export interface CodezAgentDeleteAgentRoleParams extends CodezAgentWorkspaceTarget {
  scope: CodezAgentRoleScope;
  name: string;
}

export interface ICodezAgentService {
  /** Native settings RPC; startup does not require legacy provider/model readiness. */
  codexRequest(params: CodezAgentWorkspaceTarget & { request: CodexRequest }): Promise<unknown>;
  /** 控制面不需要账号或模型，且不发送普通协议请求。 */
  prepareStorage(params: CodezAgentWorkspaceTarget): Promise<void>;
  getStorageStartupState(
    params: CodezAgentWorkspaceTarget,
  ): Promise<CodezAgentStorageStartupSnapshot | null>;
  onDynamicStorageStartupState(
    params: CodezAgentWorkspaceTarget,
  ): Event<CodezAgentStorageStartupSnapshot>;
  initialize(params: CodezAgentWorkspaceTarget): Promise<CodezAgentInitializeResult>;
  /**
   * 同步 App 全局运行时偏好到所有已活动 workspace；不得为此启动空闲 Agent。
   */
  syncAppRuntimePreferences(preferences: CodezAgentAppRuntimePreferences): Promise<void>;
  /**
   * 动态工作流用户选择变化的信号（docs/dynamic-workflow/launch.md「The user's choice」）：Host 重新计算
   * 生效模式并串行重发 workspace/updateDynamicWorkflowPolicy。有本机设置权威的 Host 以设置文件为准；
   * desktop-attached remote Host 以传入值为准（缺席 = 跟随服务端）。不得为此启动空闲 Agent。
   * Host 记下选择即返回，不等 CLI 应答；返回后重读的可用性快照已是新模式。
   */
  syncDynamicWorkflowUserMode(params: { mode?: DynamicWorkflowMode }): Promise<void>;
  getWorkspaceRuntimeIdentity(
    params: CodezAgentWorkspaceTarget,
  ): Promise<CodezAgentWorkspaceRuntimeIdentity>;
  createSession(params: CodezAgentCreateSessionParams): Promise<CodezSessionStateSnapshot>;
  resumeSession(params: CodezAgentResumeSessionParams): Promise<CodezSessionStateSnapshot>;
  listSessions(params: CodezAgentListSessionsParams): Promise<CodezSessionInfo[]>;
  listSessionSubagents(
    params: CodezAgentListSessionSubagentsParams,
  ): Promise<CodezSessionSubagentsResult>;
  getAppUsageStats(params: CodezAgentAppUsageParams): Promise<AppUsageSnapshot>;
  previewSessionDeletion?(params: V4SessionDeletionParams): Promise<V4SessionDeletionPreview>;
  /** 批量预检：按 workspace 分组，每组整批一次 CLI 扫描；结果按 items 顺序逐项返回。 */
  previewSessionDeletions?(
    params: V4SessionDeletionPreviewBatchParams,
  ): Promise<V4SessionDeletionPreviewBatchResult>;
  executeSessionDeletion?(params: V4SessionDeletionExecuteParams): Promise<V4SessionDeletionResult>;
  /** 项目数据删除前的测量：只读，用本机已有 runtime 或管理面进程，不为某个项目拉起 Agent。 */
  measureSessionData?(params: V4SessionDataParams): Promise<V4SessionDataMeasureResult>;
  /**
   * 彻底删除会话与目录记忆。workspace 已有 Agent 进程时交给它（它持有会话运行态，能判断运行中
   * 并释放已加载会话）；否则交给管理面进程。只用于本机。
   */
  purgeSessionData?(
    params: V4SessionDataParams & { workspace: CodezAgentWorkspaceTarget },
  ): Promise<V4SessionDataPurgeResult>;
  /** 该 workspace 的 CLI 是否在 runtime/capabilities 中声明 worktreeCwd（只供 Host 进程内调用）。 */
  supportsWorktreeCwd?(target: CodezAgentWorkspaceTarget): Promise<boolean>;
  /**
   * 该 workspace 的 CLI 是否在 runtime/capabilities 中声明 extensionInputSource（只供 Host 进程内调用）。
   * 代扩展发消息前必须确认；false 时调用方报 unavailable，不去掉来源后发送
   * （apps/codez-cli/docs/design/v2/conversation-input-source.md §7）。
   */
  supportsExtensionInputSource?(target: CodezAgentWorkspaceTarget): Promise<boolean>;
  /**
   * 该 workspace 的 CLI 是否在 runtime/capabilities 中声明 conversationQuoteComment。
   * renderer 据此决定是否提供选区“批注”入口；未实现（旧 Host / 远端）按不支持处理。
   */
  supportsConversationQuoteComment?(target: CodezAgentWorkspaceTarget): Promise<boolean>;
  getCodexUsageObservations(params: CodezAgentWorkspaceTarget): Promise<CodexUsageCacheSnapshot>;
  getTaskTokenUsage(params: CodezAgentTaskTokenUsageParams): Promise<CodezTaskTokenUsageResult>;
  readSession(params: CodezAgentReadSessionParams): Promise<CodezSessionStateSnapshot>;
  /** 被动任务索引读取；实现固定 existing-only，不得为索引冷加载 session。 */
  readSessionIndex?(params: CodezAgentReadSessionIndexParams): Promise<CodezSessionIndexReadResult>;
  readSessionMessages(
    params: CodezAgentReadSessionMessagesParams,
  ): Promise<CodezMessageWithParts[]>;
  readSessionDebug(params: CodezAgentSessionTarget): Promise<SessionDebugSnapshot>;
  readSessionEvents(params: CodezAgentReadSessionEventsParams): Promise<CodezSessionEvent[]>;
  readWorkspacePresentation(
    params: CodezAgentReadWorkspacePresentationParams,
  ): Promise<CodezWorkspacePresentation>;
  /** 无 task/session 的 Settings 预信任；Agent 会重新发现并校验 canonical snapshot。 */
  grantWorkspaceHookTrust(
    params: CodezAgentGrantWorkspaceHookTrustParams,
  ): Promise<CodezWorkspaceHookTrustGrantResult>;
  setWorkspaceMcpTrust(params: WorkspaceMcpTrustDecision): Promise<CodezWorkspaceMcpTrustResult>;
  listMcpServerStatuses(params: CodezAgentListMcpServerStatusesParams): Promise<CodezMcpListResult>;
  listPlugins(params: CodezAgentPluginViewParams): Promise<CodezPluginsListResult>;
  /**
   * Codex 子智能体（agent roles）文件列表：user/project 两 scope 的托管目录。
   * 走 workspace 级 agent client（bridge 按 attachment cwd 校验 project scope），
   * 不走独立 plugin management 进程。
   */
  listAgentRoles(params: CodezAgentWorkspaceTarget): Promise<CodezAgentsListResult>;
  /**
   * Codex 模型目录（model_catalog_json）的 slug→provider 映射。
   * 走真实 workspace carrier（远程 workspace 的目录文件在远端机器上），
   * 承载约束与 listAgentRoles 相同。specs/codex-model-provider-grouping.md。
   */
  readCodexCatalog(params: CodezAgentWorkspaceTarget): Promise<CodezCatalogReadResult>;
  /**
   * Codex 模型目录管理（specs/codex-model-provider-management.md）：
   * 完整原始条目读取与按 slug upsert/删除。载体铁律与 readCodexCatalog 相同；
   * 写后返回最新 slug→provider 映射，调用方无需二次读取。
   */
  readCodexCatalogModels(params: CodezAgentWorkspaceTarget): Promise<CodezCatalogReadModelsResult>;
  writeCodexCatalogModel(
    params: CodezAgentWorkspaceTarget & {
      model: CodezCatalogModelEntry;
      originalSlug?: string;
    },
  ): Promise<CodezCatalogReadResult>;
  deleteCodexCatalogModel(
    params: CodezAgentWorkspaceTarget & { slug: string },
  ): Promise<CodezCatalogReadResult>;
  /** 新建或更新角色 TOML；更新传 originalName，不支持改名（删除+新建）。 */
  writeAgentRole(params: CodezAgentWriteAgentRoleParams): Promise<CodezAgentsWriteResult>;
  /**
   * Codex 项目层 MCP 配置的 upsert/delete/set-enabled（spec: specs/codex-desktop-mcp-settings.md）。
   * 原生 config/batchWrite 禁写项目层，由 bridge 直接改 `.codex/config.toml` 并 reload。
   */
  writeCodexProjectMcpConfig(
    params: CodezAgentMcpProjectConfigWriteParams,
  ): Promise<CodezMcpProjectConfigWriteResult>;
  /** Codex 用户层/项目层 hooks.json 增删改（spec: specs/codex-desktop-hooks-and-commands.md）。 */
  writeCodexHooksConfig(
    params: CodezAgentHooksConfigWriteParams,
  ): Promise<CodezHooksConfigWriteResult>;
  /** 删除角色 TOML；按 effective name 定位，文件必须存在于该 scope。 */
  deleteAgentRole(params: CodezAgentDeleteAgentRoleParams): Promise<void>;
  /**
   * Plugin 对话引用 catalog：session-scoped 只读投影。
   * 走 workspace 级 agent client（session 记录只存在于该进程），不走独立插件管理进程。
   */
  getPluginReferenceCatalog(
    params: CodezAgentPluginReferenceCatalogParams,
  ): Promise<CodezPluginsReferenceCatalogResult>;
  /** Composer Skill 引用 catalog；带 sessionId 时读取该 runtime 的冻结快照。 */
  getSkillReferenceCatalog(
    params: CodezAgentSkillReferenceCatalogParams,
  ): Promise<CodezSkillsReferenceCatalogResult>;
  /** 插件 UI：读取插件 MCP 的 `ui://` 资源；走 session 所在 workspace agent 进程。 */
  openMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPrepareSandboxParams & {
      accountContext?: string;
    },
  ): Promise<import("@codez/shared/mcp-apps").McpAppInstance>;
  validateMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<void>;
  recycleMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<boolean>;
  closeMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<void>;
  readMcpResource(params: CodezAgentReadMcpResourceParams): Promise<CodezMcpReadResourceResult>;
  /** 插件 UI：UI 发起的工具调用；复用既有权限审批，不产生 transcript row。 */
  sampleMcpApp(
    params: import("../plugin-ui-bridge/samplingContract.js").PluginUiSamplingParams,
  ): Promise<import("@codez/shared/mcp-apps").McpAppsSamplingResult>;
  cancelMcpAppSampling(
    params: import("../plugin-ui-bridge/samplingContract.js").PluginUiCancelSamplingParams,
  ): Promise<{ cancelled: boolean }>;
  callMcpToolForUi(params: CodezAgentCallMcpToolForUiParams): Promise<CodezMcpUiCallToolResult>;
  /** 插件 UI 取消带 callId 的进行中 UI 工具调用；agent 侧 abort 到 MCP client。 */
  cancelMcpToolCallForUi(
    params: CodezAgentCancelMcpToolCallForUiParams,
  ): Promise<CodezMcpUiCancelCallResult>;
  /** 插件 UI 页面发起的 `resources/read`，agent 侧限同插件服务器、8 MiB、mimeType 白名单。 */
  readMcpResourceForUi(
    params: CodezAgentReadMcpResourceForUiParams,
  ): Promise<CodezMcpUiReadResourceResult>;
  /** 插件 UI 页面发起的 resources/list、resources/templates/list、subscribe、unsubscribe 代理。 */
  listMcpResourcesForUi(
    params: CodezAgentListMcpResourcesForUiParams,
  ): Promise<CodezMcpUiListResourcesResult>;
  listMcpResourceTemplatesForUi(
    params: CodezAgentListMcpResourcesForUiParams,
  ): Promise<CodezMcpUiListResourceTemplatesResult>;
  subscribeMcpResourceForUi(params: CodezAgentMcpResourceSubscriptionForUiParams): Promise<void>;
  unsubscribeMcpResourceForUi(params: CodezAgentMcpResourceSubscriptionForUiParams): Promise<void>;
  /** App-Provided Tools：页面工具登记 / 注销与模型调用的认领 / 回传（信箱投递走 v4 live 增量）。 */
  registerAppToolsForUi(
    params: CodezAgentRegisterAppToolsForUiParams,
  ): Promise<CodezMcpUiRegisterAppToolsResult>;
  unregisterAppToolsForUi(
    params: CodezAgentAppToolInstanceForUiParams,
  ): Promise<CodezMcpUiUnregisterAppToolsResult>;
  claimAppToolCallForUi(
    params: CodezAgentAppToolCallForUiParams,
  ): Promise<CodezMcpUiAppToolAcceptedResult>;
  resolveAppToolCallForUi(
    params: CodezAgentResolveAppToolCallForUiParams,
  ): Promise<CodezMcpUiAppToolAcceptedResult>;
  /** 插件 UI 工作区级面板入口（已启用插件清单 `ui.surfaces[]`）。 */
  listPluginUiSurfaces(
    params: CodezAgentWorkspaceTarget,
  ): Promise<CodezPluginsListUiSurfacesResult>;
  // 已保存工作流的 GUI 中枢：workspace 级、无会话，每次调用现扫 `<cwd>/.codez/workflows/`。
  // 全局档传 `scope: "global"`：带 workspace 就用它当载体，不带则由 services 层自选本机载体运行时。
  listSavedWorkflows(params: CodezAgentListSavedWorkflowsParams): Promise<CodezWorkflowsListResult>;
  getSavedWorkflow(params: CodezAgentGetSavedWorkflowParams): Promise<CodezWorkflowsGetResult>;
  updateSavedWorkflowMeta(
    params: CodezAgentUpdateSavedWorkflowMetaParams,
  ): Promise<CodezWorkflowsUpdateMetaResult>;
  deleteSavedWorkflow(
    params: CodezAgentDeleteSavedWorkflowParams,
  ): Promise<CodezWorkflowsDeleteResult>;
  listSavedWorkflowRuns(
    params: CodezAgentListSavedWorkflowRunsParams,
  ): Promise<CodezWorkflowsRunsResult>;
  // 在项目档 / 全局档之间移动同名文件：
  // `workspace` 是载体（移到项目传目标项目、移到全局传源项目），`to` 是落点档；不覆盖已存在的目标。
  moveSavedWorkflow(params: CodezAgentMoveSavedWorkflowParams): Promise<CodezWorkflowsMoveResult>;
  // 完成卡的「直接保存」（docs/dynamic-workflow/transcript-and-notifications.md）：按 runId 从
  // journal 取这次 run 实际跑过的脚本落盘，不经模型回合。两者都必带 workspace（journal 在那里）。
  saveSavedWorkflowFromRun(
    params: CodezAgentSaveSavedWorkflowFromRunParams,
  ): Promise<CodezWorkflowsSaveResult>;
  /** 这次 run 对应哪个已保存工作流（推导，不记忆）；顺带回 run 的实参供「再次运行」预填。 */
  findSavedWorkflowForRun(
    params: CodezAgentFindSavedWorkflowForRunParams,
  ): Promise<CodezWorkflowsForRunResult>;
  resolveSuggestedPluginReference(
    params: CodezAgentResolveSuggestedPluginReferenceParams,
  ): Promise<import("@codez/shared").CodezPluginsResolveSuggestedReferenceResult>;
  /** 推荐项 Plugin 首次本地检查缺失后的 operation-scoped 刷新进度。 */
  onDynamicPluginOperationProgress(
    operationId: string,
  ): Event<CodezPluginOperationProgressNotification>;
  getPluginsOverview(params: CodezAgentPluginViewParams): Promise<CodezPluginsOverviewResult>;
  /**
   * 资源管理器：枚举本 Host 内全部本地 Agent 进程（含 plugin / mcp-status 泳道），
   * 并向每个存活 runtime 请求 `process/childProcesses`；单个 runtime 失败只让它的 children 为空。
   */
  collectLocalRuntimeChildProcesses(
    signal?: AbortSignal,
  ): Promise<CodezAgentLocalRuntimeChildProcesses[]>;
  addPluginMarketplace(
    params: CodezAgentAddPluginMarketplaceParams,
  ): Promise<CodezPluginsMarketplaceMutationResult>;
  removePluginMarketplace(
    params: CodezAgentRemovePluginMarketplaceParams,
  ): Promise<CodezPluginsMarketplaceMutationResult>;
  updatePluginMarketplace(
    params: CodezAgentUpdatePluginMarketplaceParams,
  ): Promise<CodezPluginsMarketplaceMutationResult>;
  installPlugin(params: CodezAgentInstallPluginParams): Promise<CodezPluginsInstallResult>;
  cancelPluginOperation(
    params: CodezAgentCancelPluginOperationParams,
  ): Promise<CodezPluginsCancelOperationResult>;
  uninstallPlugin(params: CodezAgentUninstallPluginParams): Promise<CodezPluginsUninstallResult>;
  updatePlugin(params: CodezAgentUpdatePluginParams): Promise<CodezPluginsInstallResult>;
  restoreBuiltinPlugin(
    params: CodezAgentRestoreBuiltinPluginParams,
  ): Promise<CodezPluginsRestoreBuiltinResult>;
  configurePlugin(params: CodezAgentConfigurePluginParams): Promise<CodezPluginsConfigureResult>;
  resetPluginConfig(
    params: CodezAgentResetPluginConfigParams,
  ): Promise<CodezPluginsConfigureResult>;
  validatePlugin(params: CodezAgentValidatePluginParams): Promise<CodezPluginsValidateResult>;
  describePlugin(params: CodezAgentDescribePluginParams): Promise<CodezPluginsDescribeResult>;
  setPluginEnabled(params: CodezAgentSetPluginEnabledParams): Promise<CodezPluginsSetEnabledResult>;
  setWorkspacePluginTrust(
    params: CodezAgentSetWorkspacePluginTrustParams,
  ): Promise<CodezPluginsWorkspaceTrustResult>;
  // ---- 定时任务(automation)管理 ----
  listAutomations(params: CodezAgentWorkspaceTarget): Promise<CodezAutomation[]>;
  listAllAutomations(): Promise<CodezAutomation[]>;
  createAutomation(params: CodezAgentCreateAutomationParams): Promise<CodezAutomation>;
  updateAutomation(params: CodezAgentUpdateAutomationParams): Promise<CodezAutomation | null>;
  deleteAutomation(params: CodezAgentAutomationIdParams): Promise<void>;
  setAutomationEnabled(params: CodezAgentSetAutomationEnabledParams): Promise<void>;
  restartAutomation(params: CodezAgentAutomationIdParams): Promise<void>;
  runAutomationNow(params: CodezAgentAutomationIdParams): Promise<CodezAgentRunAutomationNowResult>;
  listAutomationRuns(params: CodezAgentAutomationIdParams): Promise<CodezAutomationRun[]>;
  deleteAutomationRun(params: CodezAgentDeleteAutomationRunParams): Promise<void>;
  generateWorkspaceText(
    params: CodezAgentGenerateWorkspaceTextParams,
  ): Promise<CodezWorkspaceGenerateTextResult>;
  canGenerateWorkspaceText(params: CodezAgentWorkspaceTarget): Promise<boolean>;
  testModelConnectivity(
    params: CodezAgentTestModelConnectivityParams,
  ): Promise<CodezProviderTestModelConnectivityResult>;
  /**
   * @deprecated：send 主路径已收敛 v4 sendText 命令。仅剩两个消费点——
   * adapter 带附件输入回退（待附件命令面落地后移除）与 codezSessionService
   * pass-through；新代码禁止回用。
   */
  sendPrompt(params: CodezAgentSendPromptParams): Promise<CodezSessionSendResult>;
  compactSession(params: CodezAgentCompactParams): Promise<CodezSessionCompactResult>;
  goalSession(params: CodezAgentGoalParams): Promise<CodezSessionGoalResult>;
  closeSession(
    params: CodezAgentSessionTarget & { expectedPersistence?: "deferred" | "immediate" },
  ): Promise<boolean>;
  /**
   * 请求全部存活的 CLI 进程卸载 cwd 位于 directory 内的驻留会话（session/releaseUnderDirectory，
   * docs/git/worktree.md §8.3）。会话选择与忙闲由 CLI 判断，一个进程内任一会话忙时该进程全部不卸载，
   * 任一进程报告忙即停止。不按 workspace 选择进程，也不为卸载启动进程。
   */
  releaseSessionsUnderDirectory?(params: {
    directory: string;
  }): Promise<{ released: string[]; busy: string[] }>;
  /**
   * 按 commandId 查询 CLI 对一条命令的裁决（commands/query）；Host 内部用于确认失败的会话命令
   * 是否实际执行（docs/git/worktree.md §3.5）。CLI 没有记录时返回 "unknown"。
   */
  queryCommandResult?(
    params: CodezAgentWorkspaceTarget & { key: CommandKey },
  ): Promise<CommandAck | "unknown">;
  setModel(params: CodezAgentSetModelParams): Promise<CodezSessionStateSnapshot>;
  setThoughtLevel(params: CodezAgentSetThoughtLevelParams): Promise<CodezSessionStateSnapshot>;
  setMode(params: CodezAgentSetModeParams): Promise<CodezSessionStateSnapshot>;
  respondProviderRuntimeHeaders(
    params: CodezAgentRespondProviderRuntimeHeadersParams,
  ): Promise<void>;
  respondSessionRuntimePreferences(
    params: CodezAgentRespondSessionRuntimePreferencesParams,
  ): Promise<void>;
  /**
   * v4 UI 的 Start Plan runtime-auth bridge 只需要本地 pending request 事件，
   * 不能为此额外打开旧 `session/subscribe`，否则会把旧 replay/continuous 读路径
   * 重新带回 v4 pane。
   */
  onDynamicProviderRuntimeHeadersRequest(
    params: CodezAgentSessionTarget,
  ): Event<CodezAgentProviderRuntimeHeadersRequest>;
  /**
   * Start Plan runtime headers 的 workspace 级订阅入口（生产应答方使用）。
   * Bug 原因（2026-08-16 web 远控卡死）：session 级入口只随桌面 pane 挂载订阅，
   * web 远控新建会话在桌面没有 pane、web 端无应答方，请求校验请求滞留 pending，
   * 任务永久「工作中」。桌面窗口用本入口为每个打开的 workspace tab 维持常驻应答方；
   * 订阅时先注册 live listener 再按 workspaceKey 前缀补投 pending，与 session 级同语义。
   */
  onDynamicWorkspaceProviderRuntimeHeadersRequest(
    params: CodezAgentWorkspaceTarget,
  ): Event<CodezAgentProviderRuntimeHeadersRequest>;
  /** 只投递本 workspace 的校验取消，不属于 conversation stream。 */
  onDynamicWorkspaceProviderRuntimeHeadersCancelled(
    params: CodezAgentWorkspaceTarget,
  ): Event<CodezProviderRuntimeHeadersCancelled>;
  onDynamicSessionRuntimePreferencesRequest(): Event<CodezAgentSessionRuntimePreferencesRequest>;
  /**
   * desktop → remote：授予/撤销桌面内置浏览器中继能力（spec: codex-desktop-native-browser-cua
   * 「Remote workspace relay」）。仅 desktop-attached-remote server 实现真实 relay；
   * 其它 authority mode 下为 no-op。状态变化时远端自行释放活动 workspace runtime。
   */
  updateDesktopBrowserControl(params: DesktopBrowserControlUpdate): Promise<void>;
  /**
   * remote → desktop（dynamic event）：远端 relay socket 收到一条待中继的浏览器命令，
   * payload 为原始 broker 请求行；Host 侧换入窗口 token 后打给 Main broker。
   */
  onDynamicDesktopBrowserCommandRequest(): Event<DesktopBrowserCommandRelayRequest>;
  /** desktop → remote：回传中继命令结果（原始 broker 响应行）。 */
  respondDesktopBrowserCommand(params: DesktopBrowserCommandRelayResponse): Promise<void>;
  /**
   * CLI 进程级资源样本，带 services 打的 lane 标签（CLI 自己不知道 lane）。
   * 使用 dynamic event 避免 RPC 服务在无人订阅时缓冲周期事件；
   * 该事件不属于 session/conversation continuous 或 replayable 状态。
   */
  onDynamicProcessResourceSample(): Event<AgentLaneResourceSample>;
  /** 插件启动超时的工作区提示；订阅时补投当前进程的降级事实。 */
  onDynamicPluginStartupDegraded(params: CodezAgentWorkspaceTarget): Event<void>;
  /** MCP 进程生命周期与低频内存事件，仅供可信 Host relay 上报 ARMS。 */
  /** 仅 trusted Host relay 订阅；手机统计不依赖 renderer 生命周期。 */
  onDynamicRemoteConversationTelemetry(): Event<RemoteConversationTelemetryEvent>;

  onDynamicMcpTelemetry(): Event<CodezMcpTelemetryEvent>;
  /** MCP 进程树资源事实，只供可信 Host 汇总上报。 */
  onDynamicMcpResourceSamples(): Event<CodezMcpResourceSample[]>;
  /** Bash 完成事实，仅可信 Host 资源旁路订阅。 */
  onDynamicToolExecResource(): Event<CodezToolExecResource>;
  /**
   * @deprecated 旧协议订阅面（session/subscribe + session/event + state.updated）。
   * task-index syncer 已迁 v4 sessions-index/workspace-config 帧；
   * 仅剩 codezTaskServiceAdapter.onDynamicTaskEvent（replayable 读路径）消费。
   * 写路径已收敛 v4 命令面；本订阅是读路径投影源。
   */
  onDynamicSessionEvent(params: CodezAgentSessionSubscribeParams): Event<CodezAgentServiceEvent>;
  // ── v4 conversation 通道（竖切）──
  /** RPC attachment 建立后先读取 host 可信 hello。 */
  helloConversationV4(): Promise<HelloMessage>;
  /** hello 校验后回送 clientHello；metadata 不能覆盖 connection mode/profile。 */
  initializeConversationV4(clientHello: ClientHello): Promise<void>;
  /** 仅供 trusted host relay/facade；terminal RPC caller 必须被 connection scope 拒绝。 */
  setConnectionFlowStateV4(params: CodezAgentConnectionFlowParams): Promise<void>;
  subscribeConversationV4(
    params: CodezAgentConversationSubscribeParams,
  ): Promise<V4ConversationSubscribeResult>;
  resyncConversationV4(
    params: CodezAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeConversationV4(params: CodezAgentConversationUnsubscribeParams): Promise<void>;
  /** rows/range 行分页 query（loadOlder 游标向上补历史）。 */
  conversationRowsRangeV4(
    params: CodezAgentConversationRowsRangeParams,
  ): Promise<V4ConversationRowsRangeResult>;
  /** rowPayload 单行完整载荷按需读取。 */
  conversationRowPayloadV4?(
    params: CodezAgentConversationRowPayloadParams,
  ): Promise<V4ConversationRowPayloadResult>;
  conversationPlansV4(
    params: CodezAgentConversationPlansParams,
  ): Promise<V4ConversationPlansResult>;
  /** 输入预测：只读、无状态；Host 开关关闭 / 无运行时 / 失败一律回空结果，不抛错。 */
  conversationInputPredictionV4(
    params: CodezAgentConversationInputPredictionParams,
  ): Promise<V4ConversationInputPredictionResult>;
  /** workflow run 事件日志分页；与 plans 同族（只读、无状态、超时重发安全）。 */
  conversationWorkflowRunEventsV4(
    params: CodezAgentConversationWorkflowRunEventsParams,
  ): Promise<V4ConversationWorkflowRunEventsResult>;
  /** workflow run 枚举；journal-backed 的重启后发现面。 */
  conversationWorkflowRunsV4(
    params: CodezAgentConversationWorkflowRunsParams,
  ): Promise<V4ConversationWorkflowRunsResult>;
  /** Codex thread-history projection；独立于 legacy DWF workflowRuns。 */
  codexHistoryRunsV4(
    params: CodezAgentCodexHistoryRunsParams,
  ): Promise<CodexConversationHistoryRunsResult>;
  /** workflow run 的用户面产物清单；与 plans 同族（只读、无状态、超时重发安全）。 */
  conversationWorkflowRunArtifactsV4(
    params: CodezAgentConversationWorkflowRunArtifactsParams,
  ): Promise<V4ConversationWorkflowRunArtifactsResult>;
  /** 预置看板的条目分页；hook 以 itemCount 变化为信号增量拉取。 */
  conversationWorkflowRunArtifactDataV4(
    params: CodezAgentConversationWorkflowRunArtifactDataParams,
  ): Promise<V4ConversationWorkflowRunArtifactDataResult>;
  /** 内容产物的字节，一次一块；授权在 CLI 侧（journal 行才是取字节的依据）。 */
  conversationWorkflowRunArtifactReadV4(
    params: CodezAgentConversationWorkflowRunArtifactReadParams,
  ): Promise<V4ConversationWorkflowRunArtifactReadResult>;
  /** dwf 工作区 transcript 的清单。 */
  conversationWorkflowRunWorkspaceV4(
    params: CodezAgentConversationWorkflowRunWorkspaceParams,
  ): Promise<V4ConversationWorkflowRunWorkspaceResult>;
  /** 一个工作区节点的有界正文。 */
  conversationWorkflowRunNodeResultV4(
    params: CodezAgentConversationWorkflowRunNodeResultParams,
  ): Promise<V4ConversationWorkflowRunNodeResultResult>;
  backgroundBashOutputV4(
    params: CodezAgentBackgroundBashOutputParams,
  ): Promise<BackgroundBashOutputResult>;
  conversationFileChangesV4(
    params: CodezAgentConversationFileChangesParams,
  ): Promise<V4ConversationFileChangesResult>;
  conversationFileRewindPreviewV4(
    params: CodezAgentConversationFileRewindPreviewParams,
  ): Promise<V4ConversationFileRewindPreviewResult>;
  conversationFileRewindProjectionOverlayV4(
    params: CodezAgentConversationFileRewindProjectionOverlayParams,
  ): Promise<void>;
  sendConversationCommandV4(params: CodezAgentConversationCommandParams): Promise<CommandAck>;
  queryConversationCommandsV4(params: CodezAgentCommandsQueryParams): Promise<CommandsQueryResult>;
  attachmentBeginV4(params: CodezAgentAttachmentBeginParams): Promise<V4AttachmentBeginResult>;
  attachmentChunkV4(params: CodezAgentAttachmentChunkParams): Promise<V4AttachmentChunkResult>;
  attachmentCommitV4(params: CodezAgentAttachmentTerminalParams): Promise<V4AttachmentCommitResult>;
  attachmentAbortV4(params: CodezAgentAttachmentTerminalParams): Promise<void>;
  /** Desktop local 已发送视频 source query；远端与 Web 返回 chunked。 */
  attachmentPreviewSourceV4(
    params: CodezAgentAttachmentPreviewSourceParams,
  ): Promise<V4AttachmentPreviewSourceResult>;
  /** 已发送 image/video 只读分块查询；connection scope 注入可信 workspace 连接。 */
  attachmentReadV4(params: CodezAgentAttachmentReadParams): Promise<V4AttachmentReadResult>;
  /** Share 读取 userInput 附件，允许 text/plain 等非媒体类型。 */
  conversationAttachmentReadV4(
    params: CodezAgentConversationAttachmentReadParams,
  ): Promise<V4ConversationAttachmentReadResult>;
  /** Share 选择阶段只读 userInput 附件元数据，不读取完整内容。 */
  conversationAttachmentStatV4(
    params: CodezAgentConversationAttachmentStatParams,
  ): Promise<V4ConversationAttachmentStatResult>;
  getSessionLifecycle(
    params: CodezAgentSessionTarget,
  ): Promise<import("@codez/shared").SessionLifecycleSnapshot | null>;
  ensureSessionReady(params: CodezAgentSessionTarget): Promise<void>;
  stopSessionRuntime(params: CodezAgentSessionTarget): Promise<void>;
  restartSessionRuntime(params: CodezAgentSessionTarget): Promise<void>;
  /** 独立于可被释放的 conversation publisher 的生命周期事实。 */
  onDynamicSessionLifecycle(
    params: CodezAgentWorkspaceTarget,
  ): Event<import("@codez/shared").SessionLifecycleSnapshot>;
  /** workspace 级下行帧流（v4/conversation/frame），renderer 侧按 topic 自行路由。 */
  onDynamicConversationFrame(
    params: CodezAgentWorkspaceTarget,
  ): Event<ConversationTopicWireCandidate>;
  /** workspace 级 live telemetry 事实；connection facade 仅向可信 desktop-continuous 下游暴露。 */
  onDynamicLocalTtftFacts(
    params: CodezAgentWorkspaceTarget,
  ): Event<import("@codez/shared").LocalTtftFacts>;
  onDynamicConversationTelemetryFact(
    params: CodezAgentWorkspaceTarget,
  ): Event<ConversationTelemetryInput>;
  /**
   * context 组成（apps/codez-cli/docs/design/v2/model/context-composition.md §3.6）。
   * existing-only：工作区没有运行中的 CLI、会话不在内存、旧 CLI（method-not-found）都返回 null，不启动 CLI。
   */
  getContextComposition?(
    params: CodezAgentContextCompositionParams,
  ): Promise<ContextComposition | null>;
  // 注意：读本插件 user 层设置（含敏感值）的 readPluginUserOptions 故意不在本接口上。本服务整个
  // CodezAgent 频道经 RPC 暴露（桌面 Renderer；手机远控 allowlist 也含它），挂在这里就会被任意客户端调到。
  // Window Host 经 node.ts 的 getPluginUserOptionsReader(services) 在进程内取得（见 pluginHostQueriesClient.ts）。
  /**
   * 输入框 `@` 面板 `tool` target 的候选项（docs/plugins/extension-host.md §16.6）。existing-only：
   * 没有运行中的 CLI 抛 runtime-unavailable；会话不在 CLI 内存抛 -32004；其他失败的 `data.code` 是
   * `plugin_mention_*`。工具调用走会话的 MCP App 授权链，首次可能在会话里等待用户审批。
   * 旧 CLI（method-not-found）→ `{ supported: false }`。不设计取消，调用方只采用最新一次结果。
   */
  getPluginMentionItems?(
    params: CodezAgentPluginMentionItemsParams,
  ): Promise<CodezAgentPluginMentionItemsResult>;
  /** context 组成变更：只带修订号，live-only；收到后按需调 getContextComposition。 */
  onDynamicContextCompositionChanged?(
    target: CodezAgentWorkspaceTarget,
  ): Event<ContextCompositionChangedEvent>;
  /**
   * 模型请求指标（docs/monitoring/conversation-telemetry-v4.md「模型请求指标」）：每个完成的请求一条，
   * 带 usage 与首内容时间；按 querySource 区分主轮与旁路。旧 CLI 不发。
   */
  onDynamicModelRequestMetrics?(target: CodezAgentWorkspaceTarget): Event<ModelRequestMetricsFact>;
  /** Host 消费驻留 CLI 的闲时生命周期；不参与聊天快照恢复。 */
  onDynamicOffPeakLifecycle(
    params: CodezAgentWorkspaceTarget,
  ): Event<import("@codez/shared").OffPeakLifecycleNotification>;
  controlOffPeakExecutionV4(
    params: CodezAgentWorkspaceTarget & { control: import("@codez/shared").OffPeakControlParams },
  ): Promise<import("@codez/shared").OffPeakControlResult>;
  /** 当前窗口全部本地 live task 的 CUA 权限观察；历史、远程与 replayable 不在此事件面。 */
  onDynamicCuaPermissionObservation(): Event<CodezAgentCuaPermissionObservation>;
  /** 本地桌面窗口创建插件页面，不依赖 conversation 订阅。 */
  onDynamicPluginUiToolResult(): Event<
    PluginUiToolResultNotification & { workspacePath: string; workspaceIdentity?: string }
  >;
  /** 只读 CLI 持久事实；不恢复会话运行实例。旧远端可以不提供此能力。 */
  reconcileSessionsIndexV4?(
    params: CodezAgentWorkspaceTarget & { sessionIds: string[] },
  ): Promise<SessionsIndexReconcileResult>;
  // ── M5 sessions-index 通道（列表活性）──
  subscribeSessionsIndexV4(
    params: CodezAgentSessionsIndexSubscribeParams,
  ): Promise<V4SessionsIndexSubscribeResult>;
  resyncSessionsIndexV4(
    params: CodezAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeSessionsIndexV4(params: CodezAgentConversationUnsubscribeParams): Promise<void>;
  /** workspace 级 sessions-index 下行帧流（与 conversation 同一通知，按 topic 前缀分流）。 */
  onDynamicSessionsIndexFrame(
    params: CodezAgentWorkspaceTarget,
  ): Event<SessionsIndexTopicWireCandidate>;
  // ── workspace-config 通道（配置目录活性；task-index syncer 消费）──
  subscribeWorkspaceConfigV4(
    params: CodezAgentWorkspaceConfigSubscribeParams,
  ): Promise<V4WorkspaceConfigSubscribeResult>;
  resyncWorkspaceConfigV4(
    params: CodezAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeWorkspaceConfigV4(params: CodezAgentConversationUnsubscribeParams): Promise<void>;
  /** workspace 级 workspace-config 下行帧流（与 conversation 同一通知，按 topic 前缀分流）。 */
  onDynamicWorkspaceConfigFrame(
    params: CodezAgentWorkspaceTarget,
  ): Event<WorkspaceConfigTopicWireCandidate>;
  /**
   * （CLI 重连重订）：agent 进程换代通知（超时回收/崩溃后重新拉起）。
   * v4 订阅活在 CLI 进程内存，进程换代即失效；订阅方（task-index syncer 等）
   * 收到后必须对该 workspaceKey 重发 subscribe，否则帧流静默中断。
   */
  onAgentRuntimeRestarted(listener: (event: { workspaceKey: string }) => void): IDisposable;
  /**
   * Agent client 在 service 内完成登记后发布 available，当前 client 关闭后发布 unavailable。
   * 这是被动 observer attach/detach 的唯一生命周期信号，不表达用户使用租约。
   */
  onAgentRuntimeLifecycle?: (
    listener: (event: CodezAgentRuntimeLifecycleEvent) => void,
  ) => IDisposable;
  /** 当前 runtime 进程意外退出；界面据此提示原因并提供重新连接。 */
  onAgentRuntimeExited?: (listener: (event: CodezAgentRuntimeExitedEvent) => void) => IDisposable;
  /** 当前 desktop-local CUA turn 是否仍在执行，用于 Helper recovery 避免中途回收 Agent。 */
  hasActiveCuaOperationTurn(): boolean;
  disposeWorkspace(
    params: CodezAgentWorkspaceTarget & { releasePreparation?: boolean },
  ): Promise<void>;
  /**
   * 工作树删除隔离（specs/git-worktree-removal.md W5a）：隔离期间该 workspace 的
   * 新 agent spawn 一律被拒绝，闭合释放→物理删除之间的 respawn 竞态。
   * 与 releaseWorkspaceRemovalHold 必须成对调用；Host 内存态，Host 重启自愈。
   */
  quarantineWorkspaceForRemoval(params: CodezAgentWorkspaceTarget): void;
  releaseWorkspaceRemovalHold(params: CodezAgentWorkspaceTarget): void;
  /**
   * 设置变更要求重造本进程全部活动 workspace runtime（当前唯一消费者是 codex bridge 的
   * update_plan 开关：工具注册发生在 app-server 配置加载期，只能随进程重启生效，
   * 见 specs/codex-desktop-update-plan.md）。非 codex bridge runtime 时为空操作。
   * best-effort：单个 workspace 释放失败不阻断其它 workspace，调用方不据此判失败。
   */
  disposeActiveWorkspaceRuntimes(params: {
    reason: string;
    includeLegacy?: boolean;
  }): Promise<void>;
  disposeAll(): void;
}

export const ICodezAgentService = createServiceDescriptor<ICodezAgentService>(
  ServiceChannels.CodezAgent,
);
