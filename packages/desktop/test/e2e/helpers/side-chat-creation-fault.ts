import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openFaultInjectedHostWindow, readHostBoundary } from "#e2e/helpers/subagent-host-window";

/**
 * 辅助对话创建命令的确定性控制（SSC44/SSC48/SSC49）。
 *
 * 边界事实来自真实 Host<->CLI stdio（helpers/side-chat-creation-host-faults.cjs），
 * 因此创建命令条数、ACK 结果来自产品实际链路；原生 fork 次数由 Native/RPC 验收单独证明。
 */
export const SIDE_CHAT_CREATION_FAULT_PRELOAD = fileURLToPath(
  new URL("./side-chat-creation-host-faults.cjs", import.meta.url),
);

export type SideChatCreationFaultMode = "pass" | "hold" | "fail";

export interface SideChatCreationFaultControl {
  mode: SideChatCreationFaultMode;
  /** 已放行的 commandId；hold 模式下只有列在这里的命令才会真正下发 CLI。 */
  released?: string[];
  /** fail 模式下注入的 JSON-RPC error message，用于断言错误文案可见。 */
  failMessage?: string;
}

export interface SideChatCreationBoundaryEvent {
  kind: string;
  id?: string;
  frameId?: number;
  parentId?: string | null;
  childSessionId?: string | null;
  hasFirstInput?: boolean;
  workspaceIdentity?: string | null;
  remoteSessionId?: string | null;
  status?: string | null;
  error?: string | null;
  at?: number;
}

function controlPath(): string {
  return join(process.env.CODEZ_E2E_ARTIFACT_DIR!, "side-chat-creation-control.json");
}

async function readControl(): Promise<SideChatCreationFaultControl> {
  try {
    return JSON.parse(await readFile(controlPath(), "utf8")) as SideChatCreationFaultControl;
  } catch {
    return { mode: "pass" };
  }
}

export async function setSideChatCreationFault(
  control: SideChatCreationFaultControl,
): Promise<void> {
  const path = controlPath();
  // 原子替换：Host 侧 fs.watch 只读到完整 JSON，避免半写控制文件被当成 pass。
  await writeFile(`${path}.tmp`, JSON.stringify(control));
  await rename(`${path}.tmp`, path);
}

export async function releaseSideChatCreation(commandId: string): Promise<void> {
  const control = await readControl();
  const released = Array.from(new Set([...(control.released ?? []), commandId]));
  await setSideChatCreationFault({ ...control, released });
}

/** 打开一个 Host 边界受控的新窗口；沿用 subagent-host-window 的 activate 路径。 */
export async function openSideChatCreationHostWindow() {
  await setSideChatCreationFault({ mode: "pass" });
  return openFaultInjectedHostWindow(SIDE_CHAT_CREATION_FAULT_PRELOAD);
}

export async function readSideChatCreationEvents(): Promise<SideChatCreationBoundaryEvent[]> {
  const records = (await readHostBoundary()) as unknown as SideChatCreationBoundaryEvent[];
  return records.filter(
    (record) => typeof record.kind === "string" && record.kind.startsWith("create-"),
  );
}

/**
 * 边界日志按 artifact 目录累积，多个 it 会共用；按父会话过滤出本用例自己的命令，
 * 再用 commandId 关联 held/released/result 事件，避免跨用例计数污染。
 */
export async function readSideChatCreationEventsForParents(
  parentIds: string[],
): Promise<SideChatCreationBoundaryEvent[]> {
  const events = await readSideChatCreationEvents();
  const scoped = new Set(
    events
      .filter(
        (event) =>
          event.kind === "create-command" && parentIds.includes(String(event.parentId ?? "")),
      )
      .map((event) => String(event.id ?? "")),
  );
  return events.filter((event) => scoped.has(String(event.id ?? "")));
}

export async function waitForSideChatCreationCommand(
  expectedCount: number,
  parentIds: string[],
  timeout = 20000,
): Promise<SideChatCreationBoundaryEvent[]> {
  let commands: SideChatCreationBoundaryEvent[] = [];
  await browser.waitUntil(
    async () => {
      const events = await readSideChatCreationEventsForParents(parentIds);
      commands = events.filter((event) => event.kind === "create-command");
      return commands.length >= expectedCount;
    },
    {
      timeout,
      timeoutMsg: `Host<->CLI 边界没有出现 ${expectedCount} 条 createSelectionSideSession 命令`,
    },
  );
  return commands;
}

export async function waitForSideChatCreationResult(
  commandId: string,
  timeout = 30000,
): Promise<SideChatCreationBoundaryEvent> {
  let found: SideChatCreationBoundaryEvent | undefined;
  await browser.waitUntil(
    async () => {
      found = (await readSideChatCreationEvents()).find(
        (event) => event.kind === "create-result" && event.id === commandId,
      );
      return Boolean(found);
    },
    { timeout, timeoutMsg: `createSelectionSideSession ${commandId} 没有边界结果` },
  );
  // waitUntil 通过即已命中；这里只为满足类型收敛，不改变语义。
  if (!found) throw new Error(`createSelectionSideSession ${commandId} 没有边界结果`);
  return found;
}

/**
 * 等待某类边界事件达到指定条数：用真实 Host<->CLI 记录代替固定 sleep，
 * 让「没有第二次 fork」「失败已注入」这类负向/正向断言都落在确定性信号上。
 */
export async function waitForSideChatCreationEventCount(
  parentIds: string[],
  kind: string,
  expectedCount: number,
  timeout = 20000,
): Promise<SideChatCreationBoundaryEvent[]> {
  let events: SideChatCreationBoundaryEvent[] = [];
  await browser.waitUntil(
    async () => {
      events = await readSideChatCreationEventsForParents(parentIds);
      return events.filter((event) => event.kind === kind).length >= expectedCount;
    },
    {
      timeout,
      timeoutMsg: `边界事件 ${kind} 没有达到 ${expectedCount} 条: ${JSON.stringify(events)}`,
    },
  );
  return events;
}
