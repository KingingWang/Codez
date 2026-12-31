import {
  V4_METHODS,
  V4_NOTIFICATIONS,
  commandsQueryParamsSchema,
  codexConversationHistoryRunsParamsSchema,
  localTtftNow,
  v4ConversationFileChangesParamsSchema,
  v4ConversationFileRewindProjectionOverlayParamsSchema,
} from "@codez/shared/codez-protocol-v4";
import type { BridgeControlContext, CodexProcess } from "./contract.js";
import { DeletedThreadError, ThreadStateStore } from "./thread-state.js";
import { InteractionBroker } from "./interactions.js";
import {
  resolveQuestionAutoResolutionOptionsFromEnv,
  type QuestionAutoResolutionOptions,
} from "./interaction-auto-resolution.js";
import { CommandLedger } from "./command-ledger.js";
import { CommandRouter } from "./commands.js";
import { RewindNoticeStore, relativizeRewindNoticePath } from "./rewind-notice.js";
import { BridgeSnapshots } from "./bridge-snapshots.js";
import { BridgeSubscriptions, type ConversationStateVersion } from "./subscriptions.js";
import { AttachmentStore } from "./attachments.js";
import { isRowBudgetExceeded, type RowBudgetExceededError } from "./projection-bounds.js";
import { supportsControlMethod, handleControlRequest } from "./control-plane.js";
import { ensureOfficialRegistered } from "./control-official-plugins.js";
import { OfficialPluginMarketplace } from "./official-plugin-marketplace.js";
import { handleLegacySession, isLegacyThreadSettingsMethod } from "./legacy-sessions.js";
import { array, object, string, unsupported } from "./json.js";
import { projectTurnFileChanges } from "./file-changes.js";
import { projectCodexHistoryRuns } from "./history-runs.js";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { AuxiliaryText } from "./auxiliary-text.js";
import { SessionTitleCoordinator } from "./session-title.js";
import {
  queryBridgePlans,
  queryBridgeRowPayload,
  queryBridgeRowsRange,
  reconcileBridgeSessions,
} from "./thread-queries.js";
import { queryCodexAppUsageStats } from "./codex-app-usage.js";
import { scopeWorkspaceParams, handleCodexNativeRequest } from "./request-scope.js";
import type { BridgeFailureOrigin, BridgeStateDiagnostic } from "./diagnostics.js";
import {
  isRuntimeNoticeMethod,
  readRuntimeNotice,
  type CodexRuntimeNoticeLog,
} from "./runtime-notices.js";
import { BridgeConversationObservations } from "./conversation-observations.js";
import { measureSessionData, purgeSessionData } from "./session-data.js";
import {
  previewSessionDeletion,
  previewSessionDeletions,
  executeSessionDeletion,
} from "./session-deletion.js";
import { observeConversationSafely } from "./conversation-observation-types.js";

export interface BridgeResponse {
  result: unknown;
  afterResponse?: () => Promise<void>;
}
export interface BridgeRuntimeOptions {
  rpc: CodexProcess;
  cwd: string;
  workspaceId: string;
  stateRoot: string;
  officialMarketplaceRoot?: string;
  notify(method: string, params: unknown): Promise<void>;
  logRuntimeNotice(notice: CodexRuntimeNoticeLog): void;
  logStateDiagnostic?: (diagnostic: BridgeStateDiagnostic) => void;
  fatal(error: Error, origin?: BridgeFailureOrigin): void;
  nativeBrowserCua?: BridgeControlContext["nativeBrowserCua"];
  questionAutoResolution?: QuestionAutoResolutionOptions;
  providerKeyGate?: import("./provider-key-gate.js").CodexProviderKeyGate;
}

export class BridgeRuntime {
  private readonly store: ThreadStateStore;
  private readonly interactions: InteractionBroker;
  private readonly observations: BridgeConversationObservations;
  private readonly ledger: CommandLedger;
  private readonly commands: CommandRouter;
  private readonly rewindNotices = new RewindNoticeStore();
  private readonly snapshots: BridgeSnapshots;
  private readonly subscriptions: BridgeSubscriptions;
  private readonly attachments: AttachmentStore;
  private readonly auxiliary: AuxiliaryText;
  private readonly title: SessionTitleCoordinator;
  private readonly officialPlugins: OfficialPluginMarketplace | undefined;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly pendingChangedIds = new Set<string>();
  /**
   * 本地 TTFT 跨进程时钟校准的 runtime 侧实例标识。
   * 与 apps/codez-cli 的 local-ttft recorder 同口径：每个进程一个 randomUUID，
   * renderer 用它判定校准样本属于哪一次 runtime 生命周期，避免拿旧进程的偏移量算新区间。
   */
  private readonly ttftInstanceId = randomUUID();
  private changeFlushScheduled = false;
  private eventTail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: BridgeRuntimeOptions) {
    const { rpc, cwd, workspaceId, stateRoot, notify } = options;
    this.store = new ThreadStateStore(rpc, cwd);
    this.observations = new BridgeConversationObservations({
      instanceId: this.ttftInstanceId,
      state: (id) => this.store.get(id),
      notify: (fact) => notify(V4_NOTIFICATIONS.conversationTelemetryFact, fact),
      diagnostic: options.logStateDiagnostic,
    });
    this.auxiliary = new AuxiliaryText({ rpc, cwd, providerKeyGate: options.providerKeyGate });
    const titleDeps = { rpc, store: this.store, auxiliary: this.auxiliary, cwd, workspaceId };
    this.title = new SessionTitleCoordinator(titleDeps);
    this.officialPlugins = options.officialMarketplaceRoot
      ? new OfficialPluginMarketplace(options.officialMarketplaceRoot)
      : undefined;
    this.interactions = new InteractionBroker(
      rpc,
      (id) => {
        this.store.touch(id);
        this.refreshSidebar("sessions-index");
      },
      (request, phase, decision) => this.observations.permission(request, phase, decision),
      {
        ...resolveQuestionAutoResolutionOptionsFromEnv(process.env),
        ...options.questionAutoResolution,
        onQuestion: (request, response) => {
          // 历史只读观察等待既有 turn 锚点，不能反向阻塞 broker 的注册、清理或单次写回。
          this.eventTail = this.eventTail
            .then(() => {
              if (this.closed) return;
              const params = object(request.params);
              this.store.observeQuestion(string(params.threadId), params, response);
            })
            .catch((error: Error) => {
              if (!this.closed) options.fatal(error, "native-interaction");
            });
        },
        onError: (error) => {
          if (!this.closed)
            options.fatal(
              error instanceof Error ? error : new Error("Native question resolution failed"),
              "native-interaction",
            );
        },
      },
    );
    this.ledger = new CommandLedger(join(stateRoot, "commands"));
    this.attachments = new AttachmentStore({
      cwd,
      root: join(stateRoot, "attachments"),
      authorizeRead: (query) => this.snapshots.authorizeAttachment(query),
    });
    this.commands = new CommandRouter({
      rpc,
      store: this.store,
      interactions: this.interactions,
      ledger: this.ledger,
      workspaceId,
      attachments: (refs, sessionId) => this.attachments.toNativeInput(refs, sessionId),
      rewindNotices: this.rewindNotices,
      title: this.title,
      providerKeyGate: options.providerKeyGate,
      onContinueRejected: options.logStateDiagnostic,
      onSubagentStopFallback: options.logStateDiagnostic,
      onSideChatCreation: options.logStateDiagnostic,
      observations: this.observations,
    });
    this.snapshots = new BridgeSnapshots(
      { rpc, cwd, auxiliary: this.auxiliary },
      this.store,
      this.interactions,
      workspaceId,
      this.attachments,
    );
    this.subscriptions = new BridgeSubscriptions({
      workspaceId,
      snapshot: (topic, additionalDirectories) =>
        this.snapshots.topic(topic, additionalDirectories),
      notify,
      onSnapshotPrepared: options.logStateDiagnostic,
      // 只有确定性、只读、可安全 resync 的行预算故障允许按 state 版本粘住重试；
      // 其余错误保持原有 dirty 重投与 fatal 判定（依据见 subscriptions.ts changed()）。
      recoverableProjectionFault: isRowBudgetExceeded,
    });
    this.unsubscribe.push(
      this.store.onChange((id) => {
        this.pendingChangedIds.add(id);
        if (this.changeFlushScheduled) return;
        this.changeFlushScheduled = true;
        queueMicrotask(() => {
          this.changeFlushScheduled = false;
          if (this.closed) {
            this.pendingChangedIds.clear();
            return;
          }
          const ids = [...this.pendingChangedIds];
          this.pendingChangedIds.clear();
          for (const changedId of ids) {
            const state = this.store.get(changedId);
            const stateVersion: ConversationStateVersion | undefined = state
              ? { epoch: state.epoch, revision: state.revision, seq: state.seq }
              : undefined;
            void this.subscriptions
              .changed(`conversation/${changedId}`, stateVersion)
              .catch((error: Error) => {
                if (this.closed || error instanceof DeletedThreadError) return;
                // 修复原因：单条投影行超出组装预算过去走同一条 fatal 分支，于是 bridge 进程退出
                // （main.ts stop(true) → process.exitCode = 1）。超限 item 已持久化在原生 rollout，
                // 该会话因此永久打不开，且每次尝试都连带杀死同一窗口内其他会话。
                // 修复依据：specs/codex-desktop-adapter.md:364-367 —— fatal 只保留给 invalid JSON、
                // invalid UTF-8、畸形信封等「resync 不可证明安全」的协议违规；行预算超限是只读投影
                // 的确定性结果，没有 mutation，resync 显然安全。:392-393 同时要求它仍然显式失败、
                // 不得静默截断，所以这里只把故障限定在本订阅路由内：不 fatal、不截断，输出一条
                // 闭合诊断，显式拒绝留给请求路径（subscribe/resync/rows/range 仍会带同一 typed
                // error 失败）。只教这一个 fatal 站点：assertRowBudget 仅经 projectRows 可达，其
                // 调用方是 bridge-snapshots.ts:333（本推送/请求路径）与三个 command 路径；
                // native-event(:189)、native-interaction(:204)、refreshSidebar(:237) 都不构建
                // ConversationRow，放宽它们会让原生事件协议损坏与侧栏索引失败变成非 fatal，
                // 与 spec:824-826 冲突。
                if (isRowBudgetExceeded(error)) {
                  this.reportRowBudgetFault(error);
                  return;
                }
                options.fatal(error, "conversation-projection");
              });
          }
        });
      }),
    );
    this.unsubscribe.push(
      rpc.onNotification((event) => {
        if (this.closed) return;
        const receivedAt = localTtftNow();
        // 原生 resolved 到达时 transport 已撤销回复权；若等待其他 thread 的历史 I/O，
        // deadline 会误回已失效请求。注册与终结按消息到达顺序进入同一个 broker。
        try {
          let cleanup: Promise<void> | undefined;
          if (event.method === "serverRequest/resolved") {
            const params = object(event.params);
            cleanup = this.interactions.resolved(string(params.threadId), params.requestId);
          } else if (event.method === "turn/completed") {
            const params = object(event.params);
            cleanup = this.interactions.expireTurn(
              string(params.threadId),
              string(object(params.turn).id),
            );
          }
          void cleanup?.catch((error: Error) => {
            if (!this.closed) options.fatal(error, "native-event");
          });
        } catch (error) {
          options.fatal(error as Error, "native-event");
          return;
        }
        this.eventTail = this.eventTail
          .then(async () => {
            if (this.closed) return;
            const noticeMethod = isRuntimeNoticeMethod(event.method);
            const notice = readRuntimeNotice(event);
            if (notice) options.logRuntimeNotice(notice);
            const params: Record<string, unknown> = noticeMethod ? {} : object(event.params ?? {});
            // 事件已在 eventTail 上串行；await 保证归属解析不会让后到的事件插队。
            // 运行期通知只写日志，不经过 thread 状态门禁或快照广播；malformed 通知
            // 也不能被通用 params 强校验升级为 native-event fatal。
            if (!noticeMethod) await this.store.apply(event);
            if (!noticeMethod)
              observeConversationSafely(() => this.observations.observe(event, receivedAt));
            void this.title.onNotification(event).catch(() => {});
            if (event.method === "thread/queue/changed" && typeof params.threadId === "string") {
              await this.store.refreshQueue(params.threadId);
            }
            if (
              [
                "thread/started",
                "thread/archived",
                "thread/deleted",
                "thread/name/updated",
                "turn/started",
                "turn/completed",
              ].includes(event.method) ||
              // 原因：原生预热线程首轮前无 rollout，command ACK 后的首次 thread/list
              // 可能早于首条用户消息落盘；在此补刷 sessions-index，避免界面等待改名或整轮完成。
              (event.method === "item/completed" && object(params.item).type === "userMessage")
            ) {
              this.refreshSidebar("sessions-index");
            }
            if (
              ["account/updated", "account/login/completed", "skills/changed"].includes(
                event.method,
              )
            ) {
              this.refreshSidebar("workspace-config");
            }
          })
          .catch((error: Error) => {
            if (!this.closed) options.fatal(error, "native-event");
          });
      }),
    );
    this.unsubscribe.push(
      rpc.onRequest((request) => {
        if (this.closed) return;
        void this.interactions
          .accept(request)
          .catch(async () => {
            if (!this.closed)
              await rpc.respondError(request.id, {
                code: -32602,
                message: "Invalid native interaction",
              });
          })
          .catch((error: Error) => {
            if (!this.closed) options.fatal(error, "native-interaction");
          });
      }),
    );
    // 设置 → Codex「插件与市场」走原生 plugin/list，不经商店控制面；启动即用
    // 已物化的快照预热官方市场注册（cachedOnly，不触网），首次打开面板即可见。
    void ensureOfficialRegistered(this.control(), { cachedOnly: true });
  }

  private control(): BridgeControlContext {
    return {
      rpc: this.options.rpc,
      cwd: this.options.cwd,
      env: process.env,
      officialPlugins: this.officialPlugins,
      auxiliary: this.auxiliary,
      nativeBrowserCua: this.options.nativeBrowserCua,
      interactionPreferences: this.interactions,
    };
  }

  /** writer-conflict 只读投影在 subscribe/resync 时失效，下一次快照读取重新 load 并重试 resume。 */
  private invalidateReadOnlyProjection(params: unknown): void {
    // params 的形状校验归 subscriptions；这里仅 best-effort 提取 topic，健康线程不受影响。
    const topic = (params as { topic?: unknown } | null)?.topic;
    if (typeof topic === "string" && topic.startsWith("conversation/"))
      this.store.invalidate(topic.slice("conversation/".length));
  }

  private refreshSidebar(topic: "sessions-index" | "workspace-config"): void {
    // 列表/配置读取不能卡住下一轮原生事件；复用 publisher 的 dirty 合并与代际校验。
    // 关闭时在途读取的拒绝属于旧连接，不应再触发运行时崩溃。
    void this.subscriptions
      .changed(`${topic}/${this.options.workspaceId}`)
      .catch((error: Error) => {
        if (!this.closed) this.options.fatal(error, topic);
      });
  }

  /**
   * 只输出闭合字段：origin、故障码、行类别、字节数与预算，绝不输出行正文、entityId 或路径。
   * 依据：specs/codex-desktop-adapter.md:394-396（超限诊断不得含 JSON 前缀、正文、参数或路径）
   * 与 :824-826（生产诊断只暴露白名单分类与安全代码位置）。粘性故障保证同一 state 版本只写一行。
   * 行类别同样按闭合形状复核，避免未来新增 kind 时把非白名单文本带进 stderr。
   */
  private reportRowBudgetFault(error: RowBudgetExceededError): void {
    const kind = /^[A-Za-z]{1,32}$/.test(error.kind) ? error.kind : "unknown";
    const bytes = Number.isSafeInteger(error.bytes) && error.bytes >= 0 ? error.bytes : -1;
    const budget = Number.isSafeInteger(error.budget) && error.budget >= 0 ? error.budget : -1;
    process.stderr.write(
      `Codex desktop bridge warn: conversation row over budget; origin=conversation-projection; code=${error.code}; kind=${kind}; bytes=${bytes}; budget=${budget}\n`,
    );
  }

  async request(method: string, params: unknown): Promise<BridgeResponse> {
    const { rpc, cwd, workspaceId } = this.options;
    // 保留调用方原始 workspacePath 拼写（如软链接路径 /home/user/...），供 session/* 回包对齐 Host
    // 项目 root；scopeWorkspaceParams 校验物理路径一致后会把内部执行路径规范化为物理 cwd。
    const rawWorkspacePath =
      params && typeof params === "object" && "workspace" in params && params.workspace
        ? object(params.workspace).workspacePath
        : undefined;
    const requestedWorkspacePath =
      typeof rawWorkspacePath === "string" && rawWorkspacePath.trim().length > 0
        ? rawWorkspacePath
        : undefined;
    // 修复 #38：归档删除可由管理面载体接收；校验目标自己的 cwd，不能拿载体 cwd 拒绝冷项目。
    const sessionDeletion =
      method === V4_METHODS.sessionDeletionPreview ||
      method === V4_METHODS.sessionDeletionPreviewBatch ||
      method === V4_METHODS.sessionDeletionExecute;
    if (!sessionDeletion) params = await scopeWorkspaceParams(params, cwd, workspaceId);
    if (this.auxiliary.supports(method))
      return { result: await this.auxiliary.handle(method, params) };
    if (method === "codex/request")
      return handleCodexNativeRequest(params, this.control(), () =>
        this.subscriptions.changed(`workspace-config/${workspaceId}`),
      );
    if (supportsControlMethod(method))
      return { result: await handleControlRequest(method, params, this.control()) };
    if (method.startsWith("session/")) {
      const handle = () =>
        handleLegacySession(method, params, rpc, this.store, workspaceId, requestedWorkspacePath);
      const result = await (isLegacyThreadSettingsMethod(method)
        ? this.commands.runForThread(string(object(params ?? {}).sessionId, "sessionId"), handle)
        : handle());
      return {
        result,
        // 外部 CLI 不会向此连接发 thread 事件；显式打开项目后的列表扫描必须让
        // 既有 task-index/侧栏订阅重新读取事实。定向修复读取不能触发刷新回环。
        ...(method === "session/list" && object(params ?? {}).sessionIds === undefined
          ? { afterResponse: async () => this.refreshSidebar("sessions-index") }
          : {}),
      };
    }
    switch (method) {
      case V4_METHODS.conversationSubscribe:
        this.invalidateReadOnlyProjection(params);
        return this.subscriptions.subscribe(params);
      case V4_METHODS.sessionsIndexReconcile:
        return {
          result: await reconcileBridgeSessions(params, {
            rpc,
            cwd,
            workspaceId,
            store: this.store,
          }),
        };
      case V4_METHODS.conversationResync:
        this.invalidateReadOnlyProjection(params);
        return this.subscriptions.resync(params);
      case V4_METHODS.conversationUnsubscribe:
        return { result: await this.subscriptions.unsubscribe(params) };
      case V4_METHODS.connectionFlow:
        return { result: await this.subscriptions.flow(params) };
      case V4_METHODS.command:
        return {
          result: await this.commands.execute(params),
          afterResponse: async () => {
            await this.subscriptions.changed(`sessions-index/${workspaceId}`);
          },
        };
      case V4_METHODS.commandsQuery: {
        // receivedAt 必须在 parse 之前取：校准探针要测的是「请求到达 runtime 的最早时刻」，
        // 与 apps/codez-cli 的 v4-gateway.queryCommands 同一口径。
        const clockReceivedAt = localTtftNow();
        const parsed = commandsQueryParamsSchema.parse(params);
        // 修复原因：renderer 会发 `clock: true` 的纯时钟探针做跨进程校准
        // （packages/ui/src/v4/agentConversationTransport.ts 的 calibrate()），而 bridge 之前只返回
        // `{ results }`、不带 `clock`，renderer 侧 `.catch(() => {})` 把失败静默吞掉；于是 Codex
        // 会话的本地 TTFT 永远拿不到时钟校准，只能产出 clock_invalid / unclosed 残记录。
        // service 层已正确透传 clock 并按 commandsQueryResultSchema 校验返回值
        // （codezAgentService.ts 的 queryConversationCommandsV4），bridge 是链路上唯一缺的一环。
        // 修复依据：与 CLI 的 queryCommands 完全同语义——校准是纯时钟探测，必须短路，
        // 不触发命令账本查询、恢复或 admission gate，所有 key 一律按 unknown 应答。
        if (parsed.clock) {
          return {
            result: {
              results: parsed.commands.map((key) => ({ key, result: "unknown" as const })),
              clock: {
                instanceId: this.ttftInstanceId,
                receivedAt: clockReceivedAt,
                sentAt: localTtftNow(),
              },
            },
          };
        }
        const results = await Promise.all(
          parsed.commands.map(async (key) => ({
            key,
            result: (await this.ledger.lookup(key.sessionId, key.commandId)) ?? "unknown",
          })),
        );
        return { result: { results } };
      }
      case V4_METHODS.conversationRowsRange: {
        return {
          result: await queryBridgeRowsRange(params, (id) => this.snapshots.conversation(id)),
        };
      }
      case V4_METHODS.conversationRowPayload: {
        return {
          result: await queryBridgeRowPayload(params, (id) => this.snapshots.conversation(id)),
        };
      }
      case V4_METHODS.conversationPlans: {
        return {
          result: await queryBridgePlans(params, (id) => this.snapshots.conversation(id)),
        };
      }
      case V4_METHODS.usageStats: {
        return {
          result: await queryCodexAppUsageStats(params),
        };
      }
      case V4_METHODS.sessionDataMeasure:
        return {
          result: await measureSessionData(params, {
            rpc,
            store: this.store,
            carrier: { cwd, workspaceId, stateRoot: this.options.stateRoot },
          }),
        };
      case V4_METHODS.sessionDeletionPreview:
      case V4_METHODS.sessionDeletionPreviewBatch: {
        const deps = {
          rpc,
          store: this.store,
          carrier: { cwd, workspaceId, stateRoot: this.options.stateRoot },
        };
        return {
          result: await (method === V4_METHODS.sessionDeletionPreview
            ? previewSessionDeletion(params, deps)
            : previewSessionDeletions(params, deps)),
        };
      }
      case V4_METHODS.sessionDeletionExecute: {
        const result = await this.commands.exclusiveMaintenance(async () => {
          await this.eventTail;
          return executeSessionDeletion(params, {
            rpc,
            store: this.store,
            carrier: { cwd, workspaceId, stateRoot: this.options.stateRoot },
          });
        });
        if (result.status === "deleted") for (const id of result.sessionIds) this.title.cancel(id);
        this.refreshSidebar("sessions-index");
        return { result };
      }
      case V4_METHODS.sessionDataPurge: {
        const result = await this.commands.exclusiveMaintenance(async () => {
          // 屏障只挡命令 admission；先消费已到达原生事实，预检期间的 native events 仍持续推进。
          await this.eventTail;
          return purgeSessionData(params, {
            rpc,
            store: this.store,
            carrier: { cwd, workspaceId, stateRoot: this.options.stateRoot },
          });
        });
        for (const entry of result.deleted) this.title.cancel(entry.sessionId);
        this.refreshSidebar("sessions-index");
        return { result };
      }
      case V4_METHODS.codexConversationHistoryRuns: {
        const parsed = codexConversationHistoryRunsParamsSchema.parse(params);
        // historyRuns 显式消费原生工具/结果正文；不能把隐藏轮元数据误投影为空 run。
        const state = await this.store.ensureFullHistory(parsed.sessionId);
        return {
          result: projectCodexHistoryRuns({
            thread: state.thread,
            params: parsed,
            seq: state.seq,
            revision: state.revision,
            logEpoch: state.epoch,
          }),
        };
      }
      case V4_METHODS.attachmentBegin:
        return { result: await this.attachments.handle(method, params) };
      case V4_METHODS.attachmentRead:
      case V4_METHODS.conversationAttachmentRead:
      case V4_METHODS.conversationAttachmentStat: {
        await this.snapshots.conversation(string(object(params).sessionId));
        return { result: await this.attachments.handle(method, params) };
      }
      case V4_METHODS.conversationFileChanges: {
        const parsed = v4ConversationFileChangesParamsSchema.parse(params);
        const snapshot = await this.snapshots.conversation(parsed.sessionId);
        if (snapshot.revision !== parsed.baseRevision || snapshot.logEpoch !== parsed.baseLogEpoch)
          throw new Error("Conversation changed; refresh file changes");
        const row = snapshot.rows.window.find(
          (candidate) =>
            candidate.rowId === parsed.target.rowId &&
            candidate.entityId === parsed.target.entityId,
        );
        if (!row) throw new Error("File change target no longer exists");
        const state = await this.store.ensure(parsed.sessionId);
        const turn = array(state.thread.turns)
          .map(object)
          .find((candidate) => candidate.id === row.turnId);
        if (!turn) throw new Error("File change turn no longer exists");
        return {
          result: projectTurnFileChanges(
            turn,
            this.snapshots.isFileChangesReverted(parsed.sessionId, row.turnId)
              ? "reverted"
              : "active",
          ),
        };
      }
      case V4_METHODS.attachmentChunk:
      case V4_METHODS.attachmentCommit:
      case V4_METHODS.attachmentAbort:
        return { result: await this.attachments.handle(method, params) };
      case V4_METHODS.conversationFileRewindProjectionOverlay: {
        const parsed = v4ConversationFileRewindProjectionOverlayParamsSchema.parse(params);
        const snapshot = await this.snapshots.conversation(parsed.sessionId);
        const row = snapshot.rows.window.find(
          (candidate) =>
            candidate.rowId === parsed.target.rowId &&
            candidate.entityId === parsed.target.entityId,
        );
        if (!row || row.kind !== "turnHeader" || row.turnId !== parsed.turnId)
          throw new Error("File rewind overlay target does not exist");
        const publishReverted = this.snapshots.markFileChangesReverted(
          parsed.sessionId,
          parsed.turnId,
        );
        if (publishReverted) {
          // 全新撤销（非重放）：登记一次性模型通知。投影层只改 UI 语义，
          // 模型不知道文件已被恢复；下一次 sendText 会把撤销事实 prepend 进用户文本。
          const state = await this.store.ensure(parsed.sessionId);
          const turn = array(state.thread.turns)
            .map(object)
            .find((candidate) => candidate.id === parsed.turnId);
          if (turn) {
            const changes = projectTurnFileChanges(turn);
            this.rewindNotices.record(parsed.sessionId, {
              turnId: parsed.turnId,
              files: changes.items.map((item) => ({
                path: relativizeRewindNoticePath(this.store.cwd, item.path),
                additions: item.additions,
                deletions: item.deletions,
              })),
            });
          }
        }
        return {
          result: {},
          // 先让成功事务收到 overlay ACK，再发布新的 revision，避免旧终端在
          // 得知恢复完成前收到一个无法解释的中间投影。
          afterResponse: async () => {
            if (publishReverted) {
              publishReverted();
              await this.subscriptions.changed(`conversation/${parsed.sessionId}`);
            }
          },
        };
      }
      default:
        unsupported(method);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.interactions.close();
    this.observations.close();
    this.title.close();
    for (const dispose of this.unsubscribe) dispose();
    this.subscriptions.close();
    // 派生资源清理失败不能跳过原生进程关闭，避免 Host 重启后残留上一代运行时。
    try {
      await this.auxiliary.close();
    } finally {
      try {
        await this.attachments.close();
      } finally {
        await this.options.rpc.close();
      }
    }
  }
}
