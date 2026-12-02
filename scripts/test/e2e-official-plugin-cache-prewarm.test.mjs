import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 修复原因：本文件原先写成 node:test，且既不在 scripts/engineering-test-files.json，也不在
// package.json 的任何 `node --test` 清单里，因此任何门禁都不会执行它——只有开发者手动跑
// `node --test` 才通过，等于没有回归。现登记进 engineering manifest，并按 manifest 家族要求
// 改为 vitest（node:test 文件被 vitest 收录会报 "No test suite found" 并把整轮 pre-push 判红）。
// 归属规则见 docs/testing/conversation-session-e2e-development-workflow.md「工程门禁归属」。
// 全部断言逐条保留，只换断言载体：assert.equal→toBe、assert.rejects→rejects.toThrow、
// t.after→t.onTestFinished（vitest TestContext 没有 after）。
import { expect, test } from "vitest";
import {
  installOfficialPluginCacheTemplate,
  prepareOfficialPluginCacheTemplate,
} from "../../packages/desktop/test/e2e/helpers/official-plugin-cache-prewarm.ts";

async function fixture(t, marketplace) {
  const root = await mkdtemp(join(tmpdir(), "codez-e2e-plugin-prewarm-"));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const cliEntryPoint = join(root, "cli.mjs");
  const templateHome = join(root, "template");
  const homeDir = join(root, "worker");
  await mkdir(homeDir);
  await writeFile(
    cliEntryPoint,
    `import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
if (process.argv[2] !== "plugin" || process.argv[3] !== "list") throw new Error("unexpected command");
const cache = join(process.env.CODEZ_DATA_BASE_DIR, ".codez", "cli", "plugins", "cache", ${JSON.stringify(marketplace)});
await mkdir(cache, { recursive: true });
await writeFile(join(cache, "seed-marker"), "synthetic-official-cache");
`,
  );
  return { cliEntryPoint, templateHome, homeDir };
}

test("E2E prewarm copies the current official marketplace cache into the worker HOME", async (t) => {
  const input = await fixture(t, "codez-plugins-official");
  await prepareOfficialPluginCacheTemplate(input);
  expect(await installOfficialPluginCacheTemplate(input)).toBe(true);
  expect(
    await readFile(
      join(
        input.homeDir,
        ".codez",
        "cli",
        "plugins",
        "cache",
        "codez-plugins-official",
        "seed-marker",
      ),
      "utf8",
    ),
  ).toBe("synthetic-official-cache");
});

for (const marketplace of ["zcode-plugins-official", "another-marketplace"]) {
  test(`E2E prewarm rejects ${marketplace} instead of accepting any marketplace directory`, async (t) => {
    const input = await fixture(t, marketplace);
    await expect(prepareOfficialPluginCacheTemplate(input)).rejects.toThrow(
      /官方插件缓存预热没有生成 cache 目录/u,
    );
  });
}

test("E2E cache installation retains the explicit cold-seed fallback when no template exists", async (t) => {
  const input = await fixture(t, "codez-plugins-official");
  expect(await installOfficialPluginCacheTemplate(input)).toBe(false);
});
