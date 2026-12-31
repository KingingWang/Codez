// 浏览器验收：接纳清理不依赖 pending-task-draft 记录
// （docs/ui/composer-text-draft-persistence.md 2026-12-31）。
// 用真实 PendingCommandRegistry 与真实 localStorage 复现用户事故：项目作用域草稿
// 没有 pending-task-draft 记录，旧实现接纳后不清 __draft__，新建又把已发送正文灌回。
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry =
  "/packages/ui/test/browser/manual-review/pending/composer-draft-acceptance-cleanup.fixture.tsx";
let server, browser, origin;
before(async () => {
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "composer-draft-acceptance-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                `<!doctype html><html><head></head><body><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : { channel: "chrome" },
  );
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// 在真实 localStorage 上登记一条 createSession 首发并接纳，返回接纳后的 __draft__ 正文。
async function runAcceptance(params) {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}fixture?case=${encodeURIComponent(params.name)}`);
    await page.waitForFunction(() => Boolean(window.__composerDraftAcceptance));
    return await page.evaluate((p) => {
      const A = window.__composerDraftAcceptance;
      localStorage.clear();
      const scope = A.resolveComposerScope(p.projectId, undefined, "desktop");
      A.persistV4ComposerDraft(
        p.workspacePath,
        undefined,
        A.V4_DRAFT_SCOPE_ROOT,
        { text: p.text, projectId: p.projectId },
        scope,
      );
      const draftId = p.usePending ? A.ensurePendingTaskDraft(scope).draftId : undefined;
      const registry = new A.PendingCommandRegistry({ storage: localStorage });
      registry.record(
        {
          type: "createSession",
          commandId: "cmd-1",
          clientId: "client-1",
          sessionId: null,
          issuedAt: Date.now(),
          payload: { firstInput: { text: p.text } },
        },
        {
          workspace: { workspacePath: p.workspacePath },
          ...(p.projectId ? { projectId: p.projectId } : {}),
          composer: {
            scope,
            selection: {
              modelSelection: { providerId: "ollama1", modelId: "qwen4-max" },
              mode: "build",
            },
            order: Date.now() * 1000,
            submittedText: p.text,
            ...(draftId ? { draftId } : {}),
          },
        },
      );
      // 发送期间用户又输入了新正文（迟到 ACK 不得偷走新草稿）。
      if (p.newText !== undefined) {
        A.persistV4ComposerDraft(
          p.workspacePath,
          undefined,
          A.V4_DRAFT_SCOPE_ROOT,
          { text: p.newText, projectId: p.projectId },
          scope,
        );
      }
      registry.applyAck(
        { sessionId: null, commandId: "cmd-1" },
        { status: "accepted", result: { type: "createSession", sessionId: "session-1" } },
      );
      const after = A.readV4ComposerDraft(p.workspacePath, undefined, A.V4_DRAFT_SCOPE_ROOT, scope);
      return { afterText: after?.text ?? null, pending: A.readPendingTaskDraft(scope) };
    }, params);
  } finally {
    await page.close();
  }
}

test("CD-AC01 项目作用域残留：无 pending 记录，接纳后清除 __draft__", async () => {
  const result = await runAcceptance({
    name: "project-residual",
    workspacePath: "/Users/demo/robots",
    projectId: "proj-1",
    text: "请到/tmp目录下，把属于我的",
    usePending: false,
  });
  assert.equal(result.afterText, null);
});

test("CD-AC02 迟到 ACK 不偷走用户新正文：正文已改写则保留", async () => {
  const result = await runAcceptance({
    name: "newer-draft-protected",
    workspacePath: "/Users/demo/robots",
    projectId: "proj-1",
    text: "请到/tmp目录下，把属于我的",
    newText: "用户接着输入的新内容",
    usePending: false,
  });
  assert.equal(result.afterText, "用户接着输入的新内容");
});

test("CD-AC03 全局未归类本地新建仍走 pending 记录原路径并清理", async () => {
  const result = await runAcceptance({
    name: "global-local-pending",
    workspacePath: "/Users/demo/robots",
    projectId: null,
    text: "请到/tmp目录下，把属于我的",
    usePending: true,
  });
  assert.equal(result.afterText, null);
  assert.equal(result.pending, null);
});
