/** Codex is the execution authority; this port never owns a second queue. */
import type { DesktopCodexMcpServer } from "@codez/shared";
import type { OfficialPluginMarketplace } from "./official-plugin-marketplace.js";
export interface CodexRpcPort {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  respond(id: string | number, result: unknown): Promise<void>;
  respondError(id: string | number, error: { code: number; message: string }): Promise<void>;
}

export interface CodexNotification {
  method: string;
  params?: unknown;
  /** 原生通知信封时间；只用于事实诊断，绝不作为 admission/活动时钟的写入来源。 */
  emittedAtMs?: number;
}

export interface CodexServerRequest extends CodexNotification {
  id: string | number;
}

export interface CodexProcessOptions {
  executable: string;
  /** Physical process cwd; `main.ts` is the sole owner of realpath resolution. */
  cwd: string;
  /** Host routing identity; blank or omitted falls back to the physical cwd. */
  workspaceIdentity?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * 开启时给 app-server argv 追加 `-c tools.update_plan.enabled=true`。
   * 工具注册发生在原生配置加载期（server 级覆盖对所有线程生效，包括 resume），
   * 进程启动后不可热切换；开关变更由 Host 负责重启进程。
   */
  updatePlanToolEnabled?: boolean;
  /** 仅桌面 Host 提供的当前 bridge 实例 MCP 配置，不持久化到用户配置。 */
  desktopMcpServers?: DesktopCodexMcpServer[];
  /** Host-authorized desktop context on native create/resume/fork; never writes user config. */
  desktopContextPromptEnabled?: boolean;
  /** Ordinary outbound RPC/write timeout in milliseconds; defaults to 30 seconds. */
  requestTimeoutMs?: number;
  /** Optional positive server-interaction deadline in milliseconds. Omitted means no expiry;
   * human approvals/questions remain pending until reply or connection close, within the cap.
   */
  interactionTimeoutMs?: number;
  /**
   * 超大入站帧被丢弃时的有界回调（同步、禁止抛错）。
   * 只传入关联后的结构化诊断；原生 JSON 前缀和用户内容不越过 transport。
   */
  onFrameDropped?: (frame: {
    observedBytes: number;
    kind: "response" | "request" | "notification" | "unknown";
    method: string;
  }) => void;
  /**
   * 普通原生 RPC 请求超时时的有界诊断回调（同步、禁止抛错）。
   * 仅传递方法名、等待时长与当前其余在途请求数，绝不包含请求参数或用户内容。
   */
  onRequestTimeout?: (info: { method: string; durationMs: number; pendingCount: number }) => void;
  /**
   * 原生 stderr 退出后的有界摘要（同步、禁止抛错）。transport 只保留闭合统计与
   * 分类，不传递原文；回调异常不影响协议状态机。
   */
  onStderrSummary?: (summary: {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    lineCount: number;
    byteCount: number;
    truncated: boolean;
    level: "trace" | "debug" | "info" | "warn" | "error" | "unknown";
    target: string | undefined;
    categories: string[];
  }) => void;
}

export interface CodexProcess extends CodexRpcPort {
  initialize(): Promise<void>;
  onNotification(listener: (event: CodexNotification) => void): () => void;
  onRequest(listener: (event: CodexServerRequest) => void): () => void;
  onClose(listener: (error: Error) => void): () => void;
  close(): Promise<void>;
}

export interface BridgeControlContext {
  rpc: CodexRpcPort;
  cwd: string;
  /** 缺 `model_catalog_json` 时补齐默认目录键的环境；省略时用 bridge 进程环境。 */
  env?: NodeJS.ProcessEnv;
  /** 当前原生连接的唯一 pending/timer owner；独立只读 control context 可不提供。 */
  interactionPreferences?: {
    updatePreferences(enabled: boolean): Promise<{
      askUserQuestionAutoResolutionEnabled: boolean;
      snoozedInteractionCount: number;
    }>;
  };
  officialPlugins?: OfficialPluginMarketplace;
  auxiliary?: { supports(method: string): boolean };
  nativeBrowserCua?: {
    browserAvailable: boolean;
    cuaAvailable: boolean;
  };
}
