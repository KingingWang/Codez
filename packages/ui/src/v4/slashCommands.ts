import {
  parseV4VisibleSlashCommand as parseProtocolSlashCommand,
  type V4VisibleSlashCommand as ProtocolSlashCommand,
  type V4VisibleSlashCommandParseOptions,
} from "@codez/shared/codez-protocol-v4";
export {
  parseSelectionSideSlashCommand,
  resolveConversationSubmission,
  type V4VisibleSlashCommandParseOptions,
  type SelectionSideSlashCommand,
  type SelectionSideSlashCommandParseOptions,
} from "@codez/shared/codez-protocol-v4";

const GOAL_COMMAND_RE = /^\/(?:goal|target)(?:\s|$)/i;

export type V4VisibleSlashCommand =
  | ProtocolSlashCommand
  | { kind: "planShortcut" | "unsupportedPlanShortcut"; task: string; displayText: string }
  | { kind: "modeShortcut"; mode: string; displayText: string }
  | { kind: "modelShortcut"; modelArg: string; displayText: string }
  | { kind: "pauseGoal"; displayText: string };

// 本地配置快捷方式不能进入 4.2 的服务端 edit intent；共享解析器继续决定其他线上命令。
export function parseV4VisibleSlashCommand(
  content: string,
  attachments: readonly unknown[] = [],
  options: V4VisibleSlashCommandParseOptions = {},
): V4VisibleSlashCommand | null {
  const displayText = content.trim();
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(displayText);
  const commandName = match?.[1]?.toLowerCase();
  const argument = match?.[2]?.trim() ?? "";
  const hasAttachments = attachments.length > 0 || (options.contextAttachmentCount ?? 0) > 0;
  if (commandName === "plan") {
    return {
      kind: hasAttachments ? "unsupportedPlanShortcut" : "planShortcut",
      task: argument,
      displayText,
    };
  }
  if (!hasAttachments) {
    if (commandName === "mode") return { kind: "modeShortcut", mode: argument, displayText };
    if (commandName === "model") return { kind: "modelShortcut", modelArg: argument, displayText };
  }
  const parsed = parseProtocolSlashCommand(content, attachments, options);
  return parsed?.kind === "unsupportedGoal" && parsed.action === "pause"
    ? { kind: "pauseGoal", displayText }
    : parsed;
}

export function v4QueuedCommandText(kind: "sendText" | "sendGoalCommand", text: string): string {
  if (kind !== "sendGoalCommand") return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  return GOAL_COMMAND_RE.test(trimmed) ? text : `/goal ${trimmed}`;
}

export function extractV4GoalObjective(text: string): string {
  const parsed = parseV4VisibleSlashCommand(v4QueuedCommandText("sendGoalCommand", text));
  return parsed?.kind === "sendGoalCommand" ? parsed.objective : text.trim();
}
