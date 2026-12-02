import { CodexRpcError, CodexTransportError } from "./rpc-errors.js";
import { z } from "zod";
import type { NativeFirstOutputDiagnostic } from "./conversation-observation-types.js";

export type BridgeStateDiagnostic =
  | NativeFirstOutputDiagnostic
  | {
      kind: "conversationTelemetryDropped";
      reason: "capacity" | "invalid" | "transport";
      count: number;
    }
  | {
      kind: "subagentStopFallback";
      sessionId: string;
      childSessionId: string;
    }
  | {
      kind: "snapshotPrepared";
      deliveryKind: "initial" | "recovery";
      sessionId: string;
      subscriptionId: string;
      logEpoch: string;
      seq: number;
      phase: string;
      lastTurnId: string | null;
    }
  | {
      kind: "continueRejected";
      sessionId: string;
      commandId: string;
      nativeStatus: string;
      latestTurnStatus: string;
      selectedRunningTurnId: string;
      runningTurnCount: number;
      logEpoch: string;
      seq: number;
      revision: number;
    }
  /**
   * 辅助对话创建的一次性安全聚合诊断（spec: codex-selection-side-chat「创建反馈与诊断」）。
   * 只承载闭合枚举与有界非负耗时/计数：不含输入正文、附件、路径、命令 ID 或凭据，
   * 因此不随会话内容增长，也不需要 Host 侧再脱敏。
   */
  | {
      kind: "sideChatCreation";
      outcome: "accepted" | "failed";
      forkMs: number;
      metadataMs: number;
      registrationMs: number;
      firstInputMs: number;
      totalMs: number;
      metadataPages: number;
      inheritedTurns: number;
      ownTurns: number;
    };

const diagnosticId = (value: string | null): string =>
  value && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : "none";

/**
 * 闭合度量：只输出有界非负安全整数。非法值（NaN/Infinity/负数/非数）归零，超过位宽上限
 * 截断到上限，stderr 行长度因此固定可解析，原生数值也不会被当作文本透传。
 */
function boundedMetric(value: number, maxDigits: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded)) return 0;
  return Math.min(rounded, 10 ** maxDigits - 1);
}

/** stderr 只接受闭合枚举、计数与短 ID；原生文本不进入生产诊断。 */
export function formatBridgeStateDiagnostic(diagnostic: BridgeStateDiagnostic): string {
  if (diagnostic.kind === "nativeFirstOutput") {
    const duration =
      typeof diagnostic.durationMs === "number" &&
      Number.isFinite(diagnostic.durationMs) &&
      diagnostic.durationMs >= 0
        ? diagnostic.durationMs.toFixed(3)
        : "none";
    return `Codex desktop bridge state: nativeFirstOutput; instanceId=${diagnosticId(diagnostic.instanceId)}; observationId=${diagnosticId(diagnostic.observationId)}; commandId=${diagnosticId(diagnostic.commandId)}; sessionId=${diagnosticId(diagnostic.sessionId ?? null)}; turnId=${diagnosticId(diagnostic.turnId ?? null)}; outcome=${diagnostic.outcome}; reason=${diagnostic.reason ?? "none"}; durationMs=${duration}; outputKind=${diagnostic.outputKind ?? "none"}\n`;
  }
  if (diagnostic.kind === "conversationTelemetryDropped")
    return `Codex desktop bridge state: conversationTelemetryDropped; reason=${diagnostic.reason}; count=${diagnostic.count}\n`;
  if (diagnostic.kind === "subagentStopFallback")
    return `Codex desktop bridge state: subagentStopFallback; sessionId=${diagnosticId(diagnostic.sessionId)}; childSessionId=${diagnosticId(diagnostic.childSessionId)}\n`;
  if (diagnostic.kind === "snapshotPrepared") {
    const phase = new Set([
      "draft",
      "prewarming",
      "running",
      "completedSuccess",
      "completedInterrupted",
      "error",
    ]).has(diagnostic.phase)
      ? diagnostic.phase
      : "error";
    return `Codex desktop bridge state: snapshotPrepared; deliveryKind=${diagnostic.deliveryKind}; sessionId=${diagnosticId(diagnostic.sessionId)}; subscriptionId=${diagnosticId(diagnostic.subscriptionId)}; logEpoch=${diagnosticId(diagnostic.logEpoch)}; seq=${diagnostic.seq}; phase=${phase}; lastTurnId=${diagnosticId(diagnostic.lastTurnId)}\n`;
  }
  if (diagnostic.kind === "sideChatCreation") {
    // 耗时按毫秒整数舍入，上限 10 位；计数上限 16 位且必须是安全整数。
    // outcome fail-closed：只有明确 accepted 才写 accepted，任何非法/缺失值都归 failed，
    // 不可信输入不能把失败的创建伪造成成功（Host 侧按同一闭合枚举解析）。
    const outcome = diagnostic.outcome === "accepted" ? "accepted" : "failed";
    const duration = (value: number): number => boundedMetric(value, 10);
    const count = (value: number): number => boundedMetric(value, 16);
    return `Codex desktop bridge state: sideChatCreation; outcome=${outcome}; forkMs=${duration(diagnostic.forkMs)}; metadataMs=${duration(diagnostic.metadataMs)}; registrationMs=${duration(diagnostic.registrationMs)}; firstInputMs=${duration(diagnostic.firstInputMs)}; totalMs=${duration(diagnostic.totalMs)}; metadataPages=${count(diagnostic.metadataPages)}; inheritedTurns=${count(diagnostic.inheritedTurns)}; ownTurns=${count(diagnostic.ownTurns)}\n`;
  }
  const nativeStatus = new Set(["notLoaded", "idle", "systemError", "active"]).has(
    diagnostic.nativeStatus,
  )
    ? diagnostic.nativeStatus
    : "unknown";
  const latestTurnStatus = new Set(["inProgress", "completed", "interrupted", "failed"]).has(
    diagnostic.latestTurnStatus,
  )
    ? diagnostic.latestTurnStatus
    : "unknown";
  return `Codex desktop bridge state: continueRejected; sessionId=${diagnosticId(diagnostic.sessionId)}; commandId=${diagnosticId(diagnostic.commandId)}; nativeStatus=${nativeStatus}; latestTurnStatus=${latestTurnStatus}; selectedRunningTurnId=${diagnosticId(diagnostic.selectedRunningTurnId)}; runningTurnCount=${diagnostic.runningTurnCount}; logEpoch=${diagnosticId(diagnostic.logEpoch)}; seq=${diagnostic.seq}; revision=${diagnostic.revision}\n`;
}

/** 诊断回调（含 stderr IO）失败不能影响 ACK、路由所有权或原生准入。 */
export function emitBridgeStateDiagnostic(
  emit: ((diagnostic: BridgeStateDiagnostic) => void) | undefined,
  diagnostic: BridgeStateDiagnostic,
): void {
  try {
    emit?.(diagnostic);
  } catch {
    /* 只读诊断不改变运行态 */
  }
}

export type BridgeFailureOrigin =
  | "startup"
  | "shutdown"
  | "host-protocol"
  | "native-transport"
  | "native-event"
  | "native-interaction"
  | "conversation-projection"
  | "sessions-index"
  | "workspace-config";

/** 生产包曾只输出笼统退出信息，无法区分第二轮投影与传输故障。
 * 仅输出固定分类/代码位置，不输出可能携带凭据、用户路径或消息 ID 的异常正文与堆栈。
 */
export function describeBridgeFailure(
  error: unknown,
  origin: BridgeFailureOrigin = "host-protocol",
): { category: string; origin: BridgeFailureOrigin; code?: number | string } {
  if (error instanceof CodexTransportError)
    return { category: "native-transport", origin, code: error.code };
  if (error instanceof CodexRpcError) return { category: "native-rpc", origin, code: error.code };
  if (error instanceof z.ZodError) return { category: "schema-validation", origin };
  const message = error instanceof Error ? error.message : "";
  const category =
    message.startsWith("Duplicate Codex item ID:") ||
    message.startsWith("Duplicate Codex item ID in turn ")
      ? "duplicate-item-id"
      : message === "Duplicate Codex thread ID in sessions index"
        ? "duplicate-thread-id"
        : "adapter-failure";
  return { category, origin };
}
