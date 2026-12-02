// 辅助对话创建反馈与所有权（SSC44 / SSC48 / SSC49）— manual review 候选。
//
// canonical target（fixture `spec` 字段，转正后的物理路径）：
//   ./test/e2e/conversation-session/branching/conversation-session-side-chat-creation-performance.test.ts
//
// 规格：specs/codex-selection-side-chat.md「创建反馈与诊断」；交互：
// docs/ui/conversation-selection-side-chat.md；用例：SSC44/SSC48/SSC49（accepted）。
//
// 本候选先于实现锁定 UI 契约（实现若换属性名，只需改 PENDING_ATTRIBUTES 一处）：
// 1. 创建请求开始即在当前父作用域暴露 pending 标记：
//    [data-side-chat-creation-pending="<parentSessionId>"]，同一父作用域最多一个。
// 2. pending 期间不出现 selection-side-chat tab、child pane 或可编辑 child composer；
//    既有标签与主 composer 草稿不变。
// 3. 成功 ACK 后才登记真实 child tab，并沿既有订阅就绪门禁开放输入。
// 4. 失败：pending 收口，既有 toast（前缀「创建辅助对话失败：」）携带原因，不留假标签。
// 5. 迟到结果只登记原父作用域与原身份：不改 active task / active tab / 面板显隐，不抢焦点；
//    显示意图被主动导航接管后，切回原任务或重新展开面板都不恢复该次请求的自动激活权。
//
// 确定性：createSelectionSideSession 命令帧在真实 Host<->CLI stdio 边界被 hold/fail
// （helpers/side-chat-creation-host-faults.cjs）。不 mock Renderer、不替换命令 ledger：
// 命令条数、ACK 结果、workspace identity / remoteSessionId 都取自真实边界日志。
// native 分段性能与原生持久正文由 native lane 提供，本用例不声称覆盖。
//
// 归属裁决口径（spec 已澄清）：pending creation registry 只是「在途事实」的所有者；
// child 归属哪一父作用域由点击时固定的 owner/workspace 身份决定，ACK 到达时不得受
// React passive effect 时机影响（路由仍用 live、可能滞后的 memoryKey）。因此 SSC49 的
// 断言落在真实 UI 结果上：迟到 ACK 只登记原父作用域，不改 active task/active tab/面板显隐、
// 不抢焦点；稳态的任务切换路径保留，不用源码推演替代 actualUI 复现。
//
// 运行前置：本机 /dev/shm 仅 64MB，WDIO appArgs 必须带 `--disable-dev-shm-usage`，
// 否则 renderer 的 file:// 资产全部 net::ERR_FAILED、store bridge 不注册，
// 预检会以 session-bridge-missing 失败，业务 body 一条都跑不到
// （见 docs/testing/conversation-session-e2e-development-workflow.md「共享初始化合同」）。
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_SIDE_PANE_TOGGLE,
  TID_TASK_ITEM,
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
  TID_V4_SESSION_PANE,
  testId,
} from "@codez/shared/test-ids";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  pinE2ELocale,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import { openWorkspaceDraftFromSidebar } from "#e2e/helpers/workspace-agent-warmup";
import { readProjectTaskRowState } from "#e2e/helpers/project-sidebar";
import { getToastMessages, waitForToastContaining } from "#e2e/helpers/conversation-session-toast";
import {
  clickSidePaneOpenTabItem,
  clickSidePaneOpenTabItemAndMeasureVisibleFeedback,
  SIDE_PANE_SELECTION_SIDE_ITEM,
} from "#e2e/helpers/side-pane-open-tab-item";
import {
  openSideChatCreationHostWindow,
  readSideChatCreationEventsForParents,
  releaseSideChatCreation,
  setSideChatCreationFault,
  waitForSideChatCreationCommand,
  waitForSideChatCreationEventCount,
  waitForSideChatCreationResult,
  type SideChatCreationBoundaryEvent,
} from "#e2e/helpers/side-chat-creation-fault";

const PARENT_SEED = "E2E_SSC_CREATE_PARENT";
const PARENT_READY = "ssc-create-parent-ready";
const CHILD_PROBE = "E2E_SSC_CREATE_CHILD";
const CHILD_READY = "ssc-create-child-ready";
const LATE_BTW_TEXT = "E2E_SSC_CREATE_LATE_TEXT";
const MAIN_DRAFT = "E2E_SSC_CREATE_MAIN_DRAFT";
const FAULT_MESSAGE = "E2E_SSC_CREATE_FAULT_MESSAGE";
const FAILURE_TOAST_PREFIX = "创建辅助对话失败：";
/**
 * UI 契约：pending creation registry 的两份作用域载体，属性值都是 parentSessionId。
 * - `data-side-chat-creation-pending`：父会话 composer 作用域，是 DOM 里唯一的 pending marker；
 * - `data-side-chat-creation-pane-notice`：面板状态条，只在面板 surface 真正可见时渲染。
 *
 * 两者互斥不是 CSS `:has()` 猜测，而是 `useSelectionSideChatPaneSurfaceActive(scopeKey)` 按
 * scopeKey 精确声明：面板可见时 composer 那一份加 `hidden`（仍在 DOM，但不可见）。
 * 因此「可见反馈」必须用 checkVisibility + 非零绘制尺寸判定：DOM 里挂着标记不等于用户看见了。
 */
const PENDING_ATTRIBUTES = [
  "data-side-chat-creation-pending",
  "data-side-chat-creation-pane-notice",
] as const;
const PENDING_FEEDBACK_BUDGET_MS = 200;
const REPEAT_CLICKS = 3;
/** SSC44 首次反馈采样次数：批准计划要求 P50/P95，单次样本不足以支撑分位结论。 */
const FEEDBACK_SAMPLE_COUNT = 10;
const MAIN_PANE = "workspace-main";
const MAIN_PANE_TEST_ID = testId(TID_V4_SESSION_PANE, MAIN_PANE);
const pendingScopedSelectors = (parentSessionId: string): string[] =>
  PENDING_ATTRIBUTES.map((attribute) => `[${attribute}="${parentSessionId}"]`);

interface SideChatTab {
  tabId: string;
  paneTestId: string;
  childSessionId: string | null;
  title: string;
  active: boolean;
}

/**
 * wdio expect 的类型签名不接受自定义 message；契约类断言需要把「为什么失败」带回报告，
 * 因此统一用显式抛错，而不是把原因写进注释。
 */
function expectTrue(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function expectEqualJson(actual: unknown, expected: unknown, message: string): void {
  const actualText = JSON.stringify(actual);
  const expectedText = JSON.stringify(expected);
  if (actualText !== expectedText)
    throw new Error(`${message}; expected=${expectedText}; actual=${actualText}`);
}

function requireCommand(
  commands: SideChatCreationBoundaryEvent[],
  index: number,
): SideChatCreationBoundaryEvent {
  const command = commands[index];
  if (!command) throw new Error(`缺少第 ${index} 条 createSelectionSideSession 边界命令`);
  return command;
}

function requireTab(tabs: SideChatTab[], index: number): SideChatTab {
  const tab = tabs[index];
  if (!tab) throw new Error(`缺少第 ${index} 个 selection-side-chat tab`);
  return tab;
}

async function writeEvidence(caseId: string, payload: unknown): Promise<void> {
  const dir = process.env.CODEZ_E2E_ARTIFACT_DIR;
  if (!dir) return;
  await writeFile(
    join(dir, `${caseId}-creation-evidence.json`),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
}

interface FeedbackSample {
  index: number;
  latencyMs: number;
  commandId: string;
  childSessionId: string | null;
  ackStatus: string | null;
}

/**
 * 最近秩法（nearest-rank，不插值）：n=10 时 P50 取第 5 小、P95 取第 10 小。
 * 不插值是为了不把未观测到的耗时当成样本，因此 P95 等于本轮最差样本，
 * 对 ≤200ms 门禁更保守，也不会用平滑掩盖单次抖动。
 */
function percentileNearestRank(sortedAsc: number[], ratio: number): number {
  if (sortedAsc.length === 0) throw new Error("没有采样，无法计算分位数");
  const rank = Math.min(sortedAsc.length, Math.max(1, Math.ceil(ratio * sortedAsc.length)));
  const value = sortedAsc[rank - 1];
  if (value === undefined) throw new Error(`分位数秩 ${rank} 超出采样范围`);
  return value;
}

/** 采样证据单独成文件，绝不覆盖三个正式用例各自的 *-creation-evidence.json。 */
async function writeFeedbackSamplesEvidence(payload: unknown): Promise<void> {
  const dir = process.env.CODEZ_E2E_ARTIFACT_DIR;
  if (!dir) return;
  await writeFile(
    join(dir, "ssc44-feedback-samples-evidence.json"),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
}

async function readSideChatTabs(): Promise<SideChatTab[]> {
  return browser.execute(
    (panePrefix) =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="selection-side-chat:"]'),
      ).map((tab) => {
        const tabId = tab.dataset.sidePaneTabId ?? "";
        const paneTestId = `${panePrefix}-${tabId}`;
        const pane = document.querySelector<HTMLElement>(`[data-testid="${paneTestId}"]`);
        return {
          tabId,
          paneTestId,
          childSessionId: pane?.dataset.sessionId ?? null,
          title: (tab.innerText ?? "").trim(),
          active: tab.dataset.state === "active",
        };
      }),
    TID_V4_SESSION_PANE,
  );
}

async function waitForSideChatTabs(expectedCount: number, timeout = 30000): Promise<SideChatTab[]> {
  let tabs: SideChatTab[] = [];
  await browser.waitUntil(
    async () => {
      tabs = await readSideChatTabs();
      return tabs.length === expectedCount && tabs.every((tab) => Boolean(tab.childSessionId));
    },
    {
      timeout,
      timeoutMsg: `selection-side-chat tab 数量不是 ${expectedCount}: ${JSON.stringify(tabs)}`,
    },
  );
  return tabs;
}

/**
 * 只等本轮 ACK 的 child 登记成真实 tab，不依赖其余 tab 的挂载时机：10 轮累积后逐个等全部 pane
 * 挂载既慢又容易把「别人还没挂好」当成本轮失败。
 *
 * 抽成模块级函数并让 waitUntil 直接返回命中值，而不是在 it 内闭包赋值 + 事后判空：
 * 后者会被 TS 从声明处收窄成 never，调用方的 `child.childSessionId` / `child.paneTestId`
 * 断言就退化成类型空转（写错字段名也不会报错）。
 */
async function waitForChildTabRegistered(
  childSessionId: string,
  timeoutMsg: string,
): Promise<SideChatTab> {
  const tab = await browser.waitUntil(
    async () => (await readSideChatTabs()).find((item) => item.childSessionId === childSessionId),
    { timeout: 45000, timeoutMsg },
  );
  // waitUntil 通过即已命中；保留判空只为防御 wdio 返回假值，不改变语义。
  if (!tab) throw new Error(timeoutMsg);
  return tab;
}

interface PendingIndicator {
  attribute: string;
  scope: string;
  visible: boolean;
}

/** 读取全部创建反馈标记，并记录每个标记当前是否真的可见（用于区分「挂载」与「用户看见」）。 */
async function readPendingIndicators(): Promise<PendingIndicator[]> {
  return browser.execute(
    (attributes) => {
      const indicators: Array<{ attribute: string; scope: string; visible: boolean }> = [];
      for (const attribute of attributes) {
        for (const element of Array.from(
          document.querySelectorAll<HTMLElement>(`[${attribute}]`),
        )) {
          const rect = element.getBoundingClientRect();
          indicators.push({
            attribute,
            scope: element.getAttribute(attribute) ?? "",
            visible:
              element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
              rect.width > 0 &&
              rect.height > 0,
          });
        }
      }
      return indicators;
    },
    [...PENDING_ATTRIBUTES],
  );
}

/** 用户实际看得见的创建反馈作用域（按 parentSessionId 去重排序）。 */
async function readVisiblePendingScopes(): Promise<string[]> {
  const indicators = await readPendingIndicators();
  return [
    ...new Set(
      indicators
        .filter((indicator) => indicator.visible && indicator.scope !== "")
        .map((indicator) => indicator.scope),
    ),
  ].sort();
}

/** pending 收口是异步的（registry 发布后下一帧才卸载标记），用轮询而不是单次快照断言。 */
async function waitForNoPendingIndicators(timeoutMsg: string): Promise<void> {
  let indicators: PendingIndicator[] = [];
  await browser.waitUntil(
    async () => {
      indicators = await readPendingIndicators();
      return indicators.length === 0;
    },
    { timeout: 15000, timeoutMsg: `${timeoutMsg}; indicators=${JSON.stringify(indicators)}` },
  );
}

/**
 * 等待指定父作用域的 pending 标记卸载。原父 pane 可能仍挂载但不可见（用户已切走），
 * 因此这里按「标记是否存在」判定渲染层是否消费完结果，不用固定 sleep 猜测时机。
 */
async function waitForPendingScopeCleared(
  parentSessionId: string,
  timeoutMsg: string,
): Promise<void> {
  let indicators: PendingIndicator[] = [];
  await browser.waitUntil(
    async () => {
      indicators = await readPendingIndicators();
      return !indicators.some((indicator) => indicator.scope === parentSessionId);
    },
    { timeout: 20000, timeoutMsg: `${timeoutMsg}; indicators=${JSON.stringify(indicators)}` },
  );
}

async function isSidePaneAddEntryVisible(): Promise<boolean> {
  return browser.execute(() => {
    const trigger = document.querySelector<HTMLElement>("[data-side-pane-add-trigger]");
    // 面板收起仍保留 tab/Browser Guest，DOM 存在不能当作用户仍看得见。
    return Boolean(
      trigger &&
      !trigger.closest('[aria-hidden="true"]') &&
      trigger.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      trigger.getBoundingClientRect().width > 0 &&
      trigger.getBoundingClientRect().height > 0,
    );
  });
}

async function ensureSidePaneExpanded(): Promise<void> {
  if (await isSidePaneAddEntryVisible()) return;
  await $(`[data-testid="${TID_SIDE_PANE_TOGGLE}"]`).click();
  await browser.waitUntil(isSidePaneAddEntryVisible, {
    timeout: 15000,
    timeoutMsg: "Side Pane 没有展开（缺少新增标签入口）",
  });
}

async function collapseSidePane(): Promise<void> {
  await $(`[data-testid="${TID_SIDE_PANE_TOGGLE}"]`).click();
  await browser.waitUntil(async () => !(await isSidePaneAddEntryVisible()), {
    timeout: 15000,
    timeoutMsg: "Side Pane 没有收起",
  });
}

/**
 * 写入 composer 草稿：先等真实可编辑门禁（contenteditable=true），再用 Lexical bridge 驱动
 * 真实 editor state，最后以 DOM 真值复核。只等 bridge 会越过只读/未就绪窗口，
 * 得到与用户实际输入路径不一致的结论。
 */
async function setPaneComposerText(paneTestId: string, text: string): Promise<void> {
  await waitForComposerEditable(paneTestId);
  await browser.waitUntil(
    async () =>
      browser.execute(
        (nextPaneTestId, inputTestId, nextText) => {
          const input = document
            .querySelector<HTMLElement>(`[data-testid="${nextPaneTestId}"]`)
            ?.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
          const bridge = (
            input as
              | (HTMLElement & {
                  __codezLexicalInputE2E?: {
                    getText: () => string;
                    setText: (value: string) => void;
                  };
                })
              | undefined
          )?.__codezLexicalInputE2E;
          if (!bridge) return false;
          bridge.setText(nextText);
          return bridge.getText() === nextText;
        },
        paneTestId,
        TID_V4_COMPOSER_INPUT,
        text,
      ),
    { timeout: 20000, timeoutMsg: `composer 不可输入: ${paneTestId}` },
  );
  await browser.waitUntil(async () => (await readComposerText(paneTestId)) === text, {
    timeout: 15000,
    timeoutMsg: `composer 文本没有落到真实 DOM: ${paneTestId}`,
  });
}

async function readComposerText(paneTestId: string): Promise<string> {
  return browser.execute(
    (nextPaneTestId, inputTestId) => {
      const input = document
        .querySelector<HTMLElement>(`[data-testid="${nextPaneTestId}"]`)
        ?.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
      return (input?.textContent ?? "").trim();
    },
    paneTestId,
    TID_V4_COMPOSER_INPUT,
  );
}

async function clickPaneComposerSend(paneTestId: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (nextPaneTestId, sendTestId) => {
          const button = document
            .querySelector<HTMLElement>(`[data-testid="${nextPaneTestId}"]`)
            ?.querySelector<HTMLButtonElement>(`[data-testid="${sendTestId}"]`);
          if (!button || button.disabled) return false;
          button.click();
          return true;
        },
        paneTestId,
        TID_V4_COMPOSER_SEND,
      ),
    { timeout: 30000, timeoutMsg: `发送按钮不可用: ${paneTestId}` },
  );
}

async function waitForComposerEditable(paneTestId: string, timeout = 30000): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (nextPaneTestId, inputTestId) => {
          const input = document
            .querySelector<HTMLElement>(`[data-testid="${nextPaneTestId}"]`)
            ?.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
          return input?.getAttribute("contenteditable") === "true";
        },
        paneTestId,
        TID_V4_COMPOSER_INPUT,
      ),
    { timeout, timeoutMsg: `composer 没有开放输入: ${paneTestId}` },
  );
}

async function createParentSession(): Promise<string> {
  await openWorkspaceDraftFromSidebar(DEFAULT_WORKSPACE);
  await sendV4Prompt(PARENT_SEED);
  const pane = await waitForV4Pane(
    (snapshot) =>
      !snapshot.canStop &&
      snapshot.timelineText.includes(PARENT_READY) &&
      Boolean(snapshot.sessionId) &&
      snapshot.sessionId !== "draft",
    `父会话没有完成 ${PARENT_SEED}`,
    120000,
  );
  return String(pane.sessionId);
}

async function switchToTask(sessionId: string): Promise<void> {
  await $(`[data-testid="${testId(TID_TASK_ITEM, sessionId)}"]`).click();
  await waitForV4Pane((pane) => pane.sessionId === sessionId, `没有切到任务 ${sessionId}`, 30000);
}

async function readActiveSidePaneTabId(): Promise<string | null> {
  return browser.execute(
    () =>
      document.querySelector<HTMLElement>('[data-side-pane-tab-id][data-state="active"]')?.dataset
        .sidePaneTabId ?? null,
  );
}

/** 显式激活目标辅助 tab：多 tab 时非激活 pane 仍在 DOM 里，输入前必须先切到它。 */
async function activateSideChatTab(tabId: string): Promise<void> {
  const clicked = await browser.execute((targetTabId) => {
    const tab = document.querySelector<HTMLElement>(
      `[data-side-pane-tab-id="${CSS.escape(targetTabId)}"]`,
    );
    tab?.click();
    return Boolean(tab);
  }, tabId);
  expectTrue(clicked, `找不到辅助对话 tab: ${tabId}`);
  await browser.waitUntil(async () => (await readActiveSidePaneTabId()) === tabId, {
    timeout: 15000,
    timeoutMsg: `辅助对话 tab 没有激活: ${tabId}`,
  });
}

async function readFocusSignature(): Promise<string> {
  return browser.execute(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return "none";
    const pane = active.closest<HTMLElement>('[data-testid^="v4-session-pane-"]');
    const paneId = pane?.getAttribute("data-testid") ?? "outside-pane";
    return `${paneId}|${active.getAttribute("data-testid") ?? active.tagName}`;
  });
}

async function focusPaneComposer(paneTestId: string): Promise<void> {
  const input = $(`[data-testid="${paneTestId}"] [data-testid="${TID_V4_COMPOSER_INPUT}"]`);
  await input.waitForDisplayed({ timeout: 20000 });
  await input.click();
  await browser.waitUntil(
    async () =>
      browser.execute(
        (nextPaneTestId, inputTestId) => {
          const target = document
            .querySelector<HTMLElement>(`[data-testid="${nextPaneTestId}"]`)
            ?.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
          return Boolean(
            target && document.activeElement && target.contains(document.activeElement),
          );
        },
        paneTestId,
        TID_V4_COMPOSER_INPUT,
      ),
    { timeout: 15000, timeoutMsg: `焦点没有落在 composer: ${paneTestId}` },
  );
}

/** 受控 Host 窗口：真实 activate 路径新建窗口 + 边界预加载，用例结束销毁并切回。 */
async function inCreationFaultWindow(run: () => Promise<void>): Promise<void> {
  const firstHandle = await browser.getWindowHandle();
  const faultWindow = await openSideChatCreationHostWindow();
  try {
    // Native 新窗口按启动合同进入 conversation workspace，需从真实项目入口切回夹具 cwd。
    await openWorkspaceDraftFromSidebar(DEFAULT_WORKSPACE);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
    await pinE2ELocale("zh-CN");
    await run();
  } finally {
    await browser.electron.execute(
      (electron, id) => electron.BrowserWindow.fromId(id)?.destroy(),
      faultWindow.windowId,
    );
    await browser.switchToWindow(firstHandle);
  }
}

describe("辅助对话创建反馈与所有权 manual review", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("SSC44: pending 即时可见、重复点击只创建一次、完成后新点击创建第二个 child", async function () {
    this.timeout(300000);
    await prepareV4ConversationE2E({
      resetDraftBeforeProvider: true,
      skipProvider: process.env.CODEZ_DESKTOP_RUNTIME === "codex",
    });
    const evidence: Record<string, unknown> = { case: "SSC44" };
    await inCreationFaultWindow(async () => {
      const parentSessionId = await createParentSession();
      evidence.parentSessionId = parentSessionId;
      // 既有草稿必须在 pending 期间保持不变（不提前制造输入草稿）。
      await setPaneComposerText(MAIN_PANE_TEST_ID, MAIN_DRAFT);
      await ensureSidePaneExpanded();
      await setSideChatCreationFault({ mode: "hold" });

      const latencyMs = await clickSidePaneOpenTabItemAndMeasureVisibleFeedback(
        SIDE_PANE_SELECTION_SIDE_ITEM,
        pendingScopedSelectors(parentSessionId),
      );
      evidence.pendingFeedbackMs = latencyMs;
      if (latencyMs === null)
        throw new Error(
          `点击固定入口后没有出现可见的创建反馈（${PENDING_ATTRIBUTES.join(" / ")}="${parentSessionId}"）`,
        );
      expectTrue(
        latencyMs <= PENDING_FEEDBACK_BUDGET_MS,
        `创建反馈耗时 ${latencyMs.toFixed(1)}ms 超过 ${PENDING_FEEDBACK_BUDGET_MS}ms 目标`,
      );

      // pending 期间：无假 child tab/pane，pending 只属于当前父作用域，主草稿不变。
      expectEqualJson(await readSideChatTabs(), [], "pending 期间出现了 selection-side-chat tab");
      expectEqualJson(
        await readVisiblePendingScopes(),
        [parentSessionId],
        "可见的创建反馈作用域不是唯一父会话",
      );
      expect(await readComposerText(MAIN_PANE_TEST_ID)).toBe(MAIN_DRAFT);

      // 重复点击固定入口：同一在途创建键合并，合并等待者只作一次显示裁决。
      for (let attempt = 0; attempt < REPEAT_CLICKS; attempt += 1) {
        // 点击本身已等待菜单真正打开（helper 内部），不用固定 sleep 制造点击间隔。
        await clickSidePaneOpenTabItem(SIDE_PANE_SELECTION_SIDE_ITEM);
        expectEqualJson(
          await readVisiblePendingScopes(),
          [parentSessionId],
          "重复点击产生了第二个 pending 显示裁决",
        );
        expectEqualJson(await readSideChatTabs(), [], "重复点击提前创建了 child tab");
      }
      const commands = await waitForSideChatCreationCommand(1, [parentSessionId]);
      expect(await readComposerText(MAIN_PANE_TEST_ID)).toBe(MAIN_DRAFT);

      // 释放：真实 fork 一次，child tab 出现，pending 收口，composer 沿就绪门禁开放输入。
      const commandId = String(requireCommand(commands, 0).id);
      await releaseSideChatCreation(commandId);
      const result = await waitForSideChatCreationResult(commandId);
      expect(result.status).toBe("accepted");
      const firstChild = requireTab(await waitForSideChatTabs(1), 0);
      expect(firstChild.childSessionId).toBe(result.childSessionId);
      expect(firstChild.childSessionId).not.toBe(parentSessionId);
      await waitForComposerEditable(firstChild.paneTestId);
      evidence.pendingIndicatorsAfterAck = await readPendingIndicators();
      await waitForNoPendingIndicators("成功 ACK 后 pending 没有收口");
      // 直到 child 真实建立并收口，边界仍只有一次创建命令：重复点击确实被合并，没有补发 fork。
      const mergedEvents = await readSideChatCreationEventsForParents([parentSessionId]);
      evidence.boundaryWhilePending = mergedEvents;
      expectEqualJson(
        mergedEvents.filter((event) => event.kind === "create-command").length,
        1,
        `${REPEAT_CLICKS + 1} 次点击必须合并为一次 createSelectionSideSession`,
      );
      evidence.firstChildSessionId = firstChild.childSessionId;

      // 完成后的新点击产生第二个 child（固定入口不复用）。
      await setSideChatCreationFault({ mode: "pass" });
      await clickSidePaneOpenTabItem(SIDE_PANE_SELECTION_SIDE_ITEM);
      const tabs = await waitForSideChatTabs(2);
      expect(new Set(tabs.map((tab) => tab.childSessionId)).size).toBe(2);
      const finalEvents = await readSideChatCreationEventsForParents([parentSessionId]);
      evidence.boundaryFinal = finalEvents;
      const accepted = finalEvents.filter(
        (event) => event.kind === "create-result" && event.status === "accepted",
      );
      expect(finalEvents.filter((event) => event.kind === "create-command").length).toBe(2);
      // RPC 与 UI 数量一致：每条 accepted ACK 对应一个真实 child tab。
      expect(tabs.length).toBe(accepted.length);
      expect(new Set(accepted.map((event) => event.childSessionId)).size).toBe(tabs.length);

      // child 真实可用：自有首发拿到真实上游回复；child 不进左侧任务列表。
      await activateSideChatTab(firstChild.tabId);
      await setPaneComposerText(firstChild.paneTestId, CHILD_PROBE);
      await clickPaneComposerSend(firstChild.paneTestId);
      await waitForV4Pane(
        (pane) => pane.timelineText.includes(CHILD_READY),
        "辅助对话自有首发没有完成",
        60000,
        firstChild.tabId,
      );
      const childTaskRow = await readProjectTaskRowState(
        String(firstChild.childSessionId),
        DEFAULT_WORKSPACE,
      );
      expect(childTaskRow.exists).toBe(false);
      evidence.tabs = tabs;
      await writeEvidence("ssc44", evidence);
    });
  });

  it("SSC48: 创建失败时错误可见、pending 收口、无假标签，且不自动重 fork", async function () {
    this.timeout(300000);
    await prepareV4ConversationE2E({
      resetDraftBeforeProvider: true,
      skipProvider: process.env.CODEZ_DESKTOP_RUNTIME === "codex",
    });
    const evidence: Record<string, unknown> = { case: "SSC48" };
    await inCreationFaultWindow(async () => {
      const parentSessionId = await createParentSession();
      evidence.parentSessionId = parentSessionId;
      await setPaneComposerText(MAIN_PANE_TEST_ID, MAIN_DRAFT);
      await ensureSidePaneExpanded();
      await setSideChatCreationFault({ mode: "fail", failMessage: FAULT_MESSAGE });

      await clickSidePaneOpenTabItem(SIDE_PANE_SELECTION_SIDE_ITEM);
      await waitForToastContaining([FAILURE_TOAST_PREFIX], "创建失败没有可见错误提示");
      const messages = await getToastMessages();
      evidence.toasts = messages;
      // ACK/错误原因必须进入提示，而不是只写日志。
      expectTrue(
        messages.some(
          (message) => message.includes(FAILURE_TOAST_PREFIX) && message.includes(FAULT_MESSAGE),
        ),
        `错误提示没有携带失败原因 ${FAULT_MESSAGE}: ${JSON.stringify(messages)}`,
      );
      await waitForNoPendingIndicators("失败后 pending 没有收口");
      expectEqualJson(await readSideChatTabs(), [], "失败后留下了假标签");
      expect(await readComposerText(MAIN_PANE_TEST_ID)).toBe(MAIN_DRAFT);

      // 用户再点一次：命令条数只随点击增加，产品不自动重 fork/重发。
      await clickSidePaneOpenTabItem(SIDE_PANE_SELECTION_SIDE_ITEM);
      await waitForToastContaining([FAILURE_TOAST_PREFIX], "第二次创建失败没有可见错误提示");
      // 等第二次注入的失败真实落到边界记录后再计数，而不是用固定 sleep 猜「已经足够久」。
      const failedEvents = await waitForSideChatCreationEventCount(
        [parentSessionId],
        "create-command-failed",
        2,
      );
      evidence.boundaryFailed = failedEvents;
      expectEqualJson(
        failedEvents.filter((event) => event.kind === "create-command").length,
        2,
        "失败后不得自动重 fork：边界命令条数必须等于用户点击次数",
      );
      expectEqualJson(
        failedEvents.filter((event) => event.kind === "create-result").length,
        0,
        "失败注入下命令没有下发 CLI，不应出现 ACK",
      );
      expectEqualJson(await readSideChatTabs(), [], "重复失败后出现了 child tab");
      await waitForNoPendingIndicators("重复失败后 pending 仍残留");

      // 失败没有污染状态：恢复真实创建后仍能得到真实 child。
      await setSideChatCreationFault({ mode: "pass" });
      await clickSidePaneOpenTabItem(SIDE_PANE_SELECTION_SIDE_ITEM);
      const recovered = requireTab(await waitForSideChatTabs(1), 0);
      expect(recovered.childSessionId).not.toBe(parentSessionId);
      await waitForComposerEditable(recovered.paneTestId);
      evidence.recoveredChildSessionId = recovered.childSessionId;
      await writeEvidence("ssc48", evidence);
    });
  });

  it("SSC49: 迟到创建只登记原父作用域，导航接管后切回/展开也不恢复自动激活权", async function () {
    this.timeout(360000);
    await prepareV4ConversationE2E({
      resetDraftBeforeProvider: true,
      skipProvider: process.env.CODEZ_DESKTOP_RUNTIME === "codex",
    });
    const evidence: Record<string, unknown> = { case: "SSC49" };
    await inCreationFaultWindow(async () => {
      const parentA = await createParentSession();
      const parentB = await createParentSession();
      evidence.parentA = parentA;
      evidence.parentB = parentB;
      await switchToTask(parentA);
      await ensureSidePaneExpanded();
      await setSideChatCreationFault({ mode: "hold" });

      // 意图 1：固定入口（重复点击仍合并为同一在途键）。
      await clickSidePaneOpenTabItem(SIDE_PANE_SELECTION_SIDE_ITEM);
      await clickSidePaneOpenTabItem(SIDE_PANE_SELECTION_SIDE_ITEM);
      // 意图 2：不同文字的参数命令，不与固定入口意图合并，各自保留创建时的显示意图。
      await setPaneComposerText(MAIN_PANE_TEST_ID, `/btw ${LATE_BTW_TEXT}`);
      await clickPaneComposerSend(MAIN_PANE_TEST_ID);
      const commands = await waitForSideChatCreationCommand(2, [parentA]);
      expect(commands.length).toBe(2);
      expect(new Set(commands.map((command) => command.id)).size).toBe(2);
      expectEqualJson(
        await readVisiblePendingScopes(),
        [parentA],
        "两个在途意图应只显示当前父作用域的一个可见反馈",
      );
      // /btw 参数命令会消费并清空主 composer：草稿必须在命令提交、创建受控 pending 之后，
      // 按真实可编辑门禁重新建立；否则测试自身覆盖草稿会被误判成「迟到 ACK 清空了用户草稿」。
      await setPaneComposerText(MAIN_PANE_TEST_ID, MAIN_DRAFT);
      expect(await readComposerText(MAIN_PANE_TEST_ID)).toBe(MAIN_DRAFT);
      evidence.commands = commands;
      const fixedIntent = requireCommand(commands, 0);
      const btwIntent = requireCommand(commands, 1);
      const fixedIntentId = String(fixedIntent.id);
      const btwIntentId = String(btwIntent.id);
      // 点击时固定的身份字段必须出现在真实请求里，且两个意图取同一份点击时身份：
      // 归属裁决以此为准，不随 ACK 到达时的 effect 时机或当前选中任务漂移。
      // （同路径不同 workspace identity / remoteSessionId 的远端变体由 SSH lane 覆盖。）
      expect(fixedIntent.parentId).toBe(parentA);
      expect(btwIntent.parentId).toBe(parentA);
      expectEqualJson(
        btwIntent.workspaceIdentity ?? null,
        fixedIntent.workspaceIdentity ?? null,
        "两个在途意图的 workspace identity 不是同一份点击时身份",
      );
      expectEqualJson(
        btwIntent.remoteSessionId ?? null,
        fixedIntent.remoteSessionId ?? null,
        "两个在途意图的 remoteSessionId 不是同一份点击时身份",
      );
      expect(btwIntent.hasFirstInput).toBe(true);
      expect(fixedIntent.hasFirstInput).toBe(false);

      // 主动导航接管：收起面板 + 切任务 + 焦点放到另一个任务的主 composer。
      await collapseSidePane();
      await switchToTask(parentB);
      await focusPaneComposer(MAIN_PANE_TEST_ID);
      const focusBeforeRelease = await readFocusSignature();
      const activeTaskBeforeRelease = await waitForV4Pane(
        (pane) => pane.sessionId === parentB,
        "任务 B 未就绪",
      );
      expect(activeTaskBeforeRelease.sessionId).toBe(parentB);

      // 阶段一：意图 1 在用户已离开原作用域时到达 —— 不抢焦点、不重新展开、不进当前作用域。
      await releaseSideChatCreation(fixedIntentId);
      const fixedResult = await waitForSideChatCreationResult(fixedIntentId);
      expect(fixedResult.status).toBe("accepted");
      // 确定性等待渲染层消费完迟到 ACK（原父作用域 pending 卸载）后，再断言它没有改写 UI。
      await waitForPendingScopeCleared(parentA, "迟到 ACK 后原父作用域 pending 没有收口");
      expectEqualJson(await isSidePaneAddEntryVisible(), false, "迟到结果重新展开了 Side Pane");
      const activeTaskAfterLate = await waitForV4Pane(
        (pane) => pane.sessionId === parentB,
        "迟到结果改写了 active task",
      );
      expect(activeTaskAfterLate.sessionId).toBe(parentB);
      expectEqualJson(await readFocusSignature(), focusBeforeRelease, "迟到结果抢走了当前焦点");
      expectEqualJson(await readSideChatTabs(), [], "原父的 child 进入了当前任务作用域");
      evidence.phase1 = {
        childSessionId: fixedResult.childSessionId,
        focusBeforeRelease,
        activeTask: parentB,
      };

      // 阶段二：切回原任务并重新展开面板后释放意图 2 —— 旧意图仍失效，不恢复自动激活权。
      await switchToTask(parentA);
      await ensureSidePaneExpanded();
      await focusPaneComposer(MAIN_PANE_TEST_ID);
      const activeTabBeforeRelease = await readActiveSidePaneTabId();
      const focusBeforeSecondRelease = await readFocusSignature();
      await releaseSideChatCreation(btwIntentId);
      const btwResult = await waitForSideChatCreationResult(btwIntentId);
      expect(btwResult.status).toBe("accepted");
      const registered = await waitForSideChatTabs(2, 45000);
      const registeredIds = new Set(registered.map((tab) => tab.childSessionId));
      // 两次创建各自登记为独立 child，都只落在原父作用域。
      expect(registeredIds.has(fixedResult.childSessionId ?? null)).toBe(true);
      expect(registeredIds.has(btwResult.childSessionId ?? null)).toBe(true);
      expect(registeredIds.size).toBe(2);
      const activeTabAfterRelease = await readActiveSidePaneTabId();
      expectEqualJson(activeTabAfterRelease, activeTabBeforeRelease, "迟到结果改写了 active tab");
      // 只断言「迟到 ACK 没有改写 active tab」：面板里只剩这些 tab 时，默认激活其中一个是
      // 既有 tab strip 行为，不属于该次请求恢复自动激活权，不能拿来当失败。
      expectEqualJson(
        await readFocusSignature(),
        focusBeforeSecondRelease,
        "切回/展开后旧意图仍抢焦点",
      );
      expect(await readComposerText(MAIN_PANE_TEST_ID)).toBe(MAIN_DRAFT);
      await waitForNoPendingIndicators("迟到结果后 pending 没有收口");
      evidence.phase2 = {
        childSessionId: btwResult.childSessionId,
        activeTabBeforeRelease,
        activeTabAfterRelease,
        registered,
      };
      evidence.boundaryFinal = await readSideChatCreationEventsForParents([parentA, parentB]);
      await writeEvidence("ssc49", evidence);
    });
  });

  /**
   * SSC44 采样补充：批准计划要求首次反馈的 P50/P95，单次样本（实测 50.3ms）不足以支撑分位结论。
   *
   * 与前三个用例完全独立——不改它们的断言与语义，也不覆盖它们的 *-creation-evidence.json。
   * 每次采样都是一个完整真实闭环：受控 hold → 真实固定入口点击并测「可见 paint」→ release →
   * 真实 ACK accepted → pending 清零 → child composer 可编辑，然后进入下一次，共 10 次。
   * 计时口径与 SSC44 主用例完全一致（renderer performance.now + checkVisibility + 两帧 rAF），
   * 因此两者可互相印证；不新增任何产品 seam。
   */
  it("SSC44 采样: 首次可见反馈 10 次受控采样，P50/P95 均不超过 200ms", async function () {
    // 10 轮「hold → click → release → ACK → 可编辑」串行执行，单轮含一次真实 fork，预算放宽。
    this.timeout(900000);
    await prepareV4ConversationE2E({
      resetDraftBeforeProvider: true,
      skipProvider: process.env.CODEZ_DESKTOP_RUNTIME === "codex",
    });
    await inCreationFaultWindow(async () => {
      const parentSessionId = await createParentSession();
      await ensureSidePaneExpanded();

      const samples: FeedbackSample[] = [];
      for (let index = 1; index <= FEEDBACK_SAMPLE_COUNT; index += 1) {
        const label = `第 ${index}/${FEEDBACK_SAMPLE_COUNT} 次采样`;
        // 每轮重新进入 hold：命令停在真实 Host<->CLI 边界，pending 稳定可测且不提前 fork。
        await setSideChatCreationFault({ mode: "hold" });

        const latencyMs = await clickSidePaneOpenTabItemAndMeasureVisibleFeedback(
          SIDE_PANE_SELECTION_SIDE_ITEM,
          pendingScopedSelectors(parentSessionId),
        );
        if (latencyMs === null)
          throw new Error(
            `${label}：点击固定入口后没有出现可见创建反馈（${PENDING_ATTRIBUTES.join(" / ")}="${parentSessionId}"）`,
          );
        expectTrue(
          latencyMs <= PENDING_FEEDBACK_BUDGET_MS,
          `${label}：首次可见反馈 ${latencyMs.toFixed(1)}ms 超过 ${PENDING_FEEDBACK_BUDGET_MS}ms 目标`,
        );
        // pending 期间不得出现本轮 child：此刻已完成的真实 child 恰好是 index-1 个。
        expectEqualJson(
          (await readSideChatTabs()).length,
          index - 1,
          `${label}：pending 期间提前出现了 child tab`,
        );
        expectEqualJson(
          await readVisiblePendingScopes(),
          [parentSessionId],
          `${label}：可见反馈作用域不是唯一父会话`,
        );

        const commands = await waitForSideChatCreationCommand(index, [parentSessionId]);
        const commandId = String(requireCommand(commands, index - 1).id);
        await releaseSideChatCreation(commandId);
        const result = await waitForSideChatCreationResult(commandId);
        expect(result.status).toBe("accepted");
        // ACK 必须带回真实 child 会话 id：否则按 null 匹配会命中任何「pane 尚未挂载」的 tab，
        // 让本轮采样空转过门禁。
        const childSessionId = result.childSessionId;
        if (typeof childSessionId !== "string" || childSessionId.length === 0)
          throw new Error(
            `${label}：accepted ACK 没有带回 child 会话 id（${String(result.childSessionId)}）`,
          );

        const child = await waitForChildTabRegistered(
          childSessionId,
          `${label}：ACK 返回的 child ${childSessionId} 没有登记为真实 tab`,
        );
        // RPC 与 UI 数量一致：第 index 条 accepted ACK 对应第 index 个真实 child tab。
        expectEqualJson(
          (await readSideChatTabs()).length,
          index,
          `${label}：真实 child tab 数量与 accepted ACK 数不一致`,
        );
        expect(child.childSessionId).not.toBe(parentSessionId);
        await waitForComposerEditable(child.paneTestId);
        await waitForNoPendingIndicators(`${label}：ACK 后 pending 没有收口`);

        samples.push({
          index,
          latencyMs: Number(latencyMs.toFixed(3)),
          commandId,
          childSessionId,
          ackStatus: result.status ?? null,
        });
      }

      const sorted = samples.map((sample) => sample.latencyMs).sort((left, right) => left - right);
      const total = sorted.reduce((sum, value) => sum + value, 0);
      const p50Ms = percentileNearestRank(sorted, 0.5);
      const p95Ms = percentileNearestRank(sorted, 0.95);
      expectTrue(
        p50Ms <= PENDING_FEEDBACK_BUDGET_MS,
        `首次可见反馈 P50 ${p50Ms.toFixed(1)}ms 超过 ${PENDING_FEEDBACK_BUDGET_MS}ms 目标`,
      );
      expectTrue(
        p95Ms <= PENDING_FEEDBACK_BUDGET_MS,
        `首次可见反馈 P95 ${p95Ms.toFixed(1)}ms 超过 ${PENDING_FEEDBACK_BUDGET_MS}ms 目标`,
      );

      const boundary = await readSideChatCreationEventsForParents([parentSessionId]);
      await writeFeedbackSamplesEvidence({
        case: "SSC44-feedback-samples",
        parentSessionId,
        runtime: process.env.CODEZ_DESKTOP_RUNTIME ?? null,
        budgetMs: PENDING_FEEDBACK_BUDGET_MS,
        sampleCount: samples.length,
        percentileMethod: "nearest-rank（升序后取 ceil(p*n) 位，不插值；n=10 时 P95 即最差样本）",
        measurement:
          "renderer performance.now：真实固定入口 click → 首个 checkVisibility+非零绘制尺寸的可见 pending 标记 → 两帧 rAF 后取时戳；WebDriver 往返不计入",
        p50Ms: Number(p50Ms.toFixed(3)),
        p95Ms: Number(p95Ms.toFixed(3)),
        minMs: sorted[0] ?? null,
        maxMs: sorted[sorted.length - 1] ?? null,
        meanMs: Number((total / sorted.length).toFixed(3)),
        sortedLatencyMs: sorted,
        samples,
        boundary: {
          createCommands: boundary.filter((event) => event.kind === "create-command").length,
          acceptedResults: boundary.filter(
            (event) => event.kind === "create-result" && event.status === "accepted",
          ).length,
          events: boundary,
        },
      });
    });
  });
});
