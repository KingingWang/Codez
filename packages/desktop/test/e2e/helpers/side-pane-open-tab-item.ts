export const SIDE_PANE_SELECTION_SIDE_ITEM = "selection-side-conversation";
const ADD_TRIGGER_SELECTOR = "[data-side-pane-add-trigger]";

function sidePaneOpenTabItemSelector(itemId: string): string {
  return `[data-state="active"] [data-side-pane-open-tab-item="${itemId}"]`;
}

/**
 * Radix DropdownMenu trigger 依赖完整 pointerdown/mousedown 手势；element.click()
 * 或单次 WebDriver click 在 Electron 下不稳定（与既有 selection-side-chat 用例同口径）。
 */
const dispatchActivationScript = (selector: string): boolean => {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) return false;
  target.scrollIntoView({ block: "center", inline: "nearest" });
  target.focus();
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const event = type.startsWith("pointer")
      ? new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        })
      : new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
    target.dispatchEvent(event);
  }
  return true;
};

/** 展开 Side Pane 的新增标签菜单，并等待目标入口出现。 */
export async function openSidePaneAddMenu(itemId: string): Promise<void> {
  await browser.waitUntil(
    async () => browser.execute(dispatchActivationScript, ADD_TRIGGER_SELECTOR),
    {
      timeout: 15000,
      timeoutMsg: "Side Pane 新增标签按钮不存在（面板可能已收起）",
    },
  );
  const itemSelector = sidePaneOpenTabItemSelector(itemId);
  await browser.waitUntil(
    async () =>
      browser.execute((selector) => Boolean(document.querySelector(selector)), itemSelector),
    { timeout: 15000, timeoutMsg: `${itemId} 新增菜单没有打开` },
  );
}

/** 点击固定入口（+ -> 辅助对话）。 */
export async function clickSidePaneOpenTabItem(itemId: string): Promise<void> {
  await openSidePaneAddMenu(itemId);
  const clicked = await browser.execute(
    dispatchActivationScript,
    sidePaneOpenTabItemSelector(itemId),
  );
  expect(clicked).toBe(true);
}

/**
 * 在同一个页面脚本里点击入口，返回「点击 -> 用户真正看见创建反馈（已绘制）」的 renderer
 * 侧耗时（毫秒）。WebDriver 往返不参与计时，可直接对齐 ≤200ms 首次反馈目标。
 *
 * 只认「实际可见」的反馈：创建指示有两份作用域载体（composer 与面板状态条），面板可见时
 * composer 那一份会被 CSS 让位，因此 DOM 里存在标记不等于用户看见反馈。这里用
 * checkVisibility + 非零绘制尺寸判定可见，再等两帧 rAF 确认已完成一次绘制才取时间戳。
 * 超时未出现可见反馈时返回 null（由调用方断言，避免把超时当成慢反馈）。
 */
export async function clickSidePaneOpenTabItemAndMeasureVisibleFeedback(
  itemId: string,
  appearSelectors: readonly string[],
  timeoutMs = 3000,
): Promise<number | null> {
  await openSidePaneAddMenu(itemId);
  return browser.execute(
    async (itemSelector, selectors, timeout) => {
      const activate = (selector: string): boolean => {
        const target = document.querySelector<HTMLElement>(selector);
        if (!target) return false;
        target.scrollIntoView({ block: "center", inline: "nearest" });
        target.focus();
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
          const event = type.startsWith("pointer")
            ? new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                button: 0,
                pointerId: 1,
                pointerType: "mouse",
                isPrimary: true,
              })
            : new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
          target.dispatchEvent(event);
        }
        return true;
      };
      const isVisibleFeedback = (element: Element | null): boolean => {
        if (!element) return false;
        if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
          return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const anyVisibleFeedback = (): boolean =>
        selectors.some((selector) => isVisibleFeedback(document.querySelector(selector)));
      return new Promise<number | null>((resolve) => {
        const startedAt = performance.now();
        if (!activate(itemSelector)) {
          resolve(null);
          return;
        }
        const deadline = startedAt + timeout;
        const poll = (): void => {
          if (anyVisibleFeedback()) {
            // 两帧 rAF：第一帧进入绘制流程，第二帧回调时该帧已提交，反馈确实到达屏幕。
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolve(performance.now() - startedAt)),
            );
            return;
          }
          if (performance.now() >= deadline) {
            resolve(null);
            return;
          }
          requestAnimationFrame(poll);
        };
        requestAnimationFrame(poll);
      });
    },
    sidePaneOpenTabItemSelector(itemId),
    [...appearSelectors],
    timeoutMs,
  );
}
