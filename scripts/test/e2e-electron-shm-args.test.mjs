import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// 修复原因：本文件已登记在 scripts/engineering-test-files.json，由 vitest 的 engineering project
// 收集（pre-push 的 test:engineering:affected 走同一份清单）。原先写成 node:test，vitest 会执行
// 文件但收不到任何用例，报 "No test suite found" 并把整轮 pre-push 判红；node:test 家族在本仓
// 只通过 package.json 里显式列出的 `node --test` 脚本运行（test:architecture / test:engineering-tools），
// 而 WDIO 启动参数回归不属于那两组。因此改用与同目录 audit-conversation-session-json-out.test.mjs
// 一致的 vitest 写法，断言口径与失败信息逐条保持不变。
import { expect, test } from "vitest";

// 回归对象是 WDIO 启动参数（测试基建），不是产品代码：appArgs 会原样传给 E2E Electron，
// 而 containerChromeArgs 只在 CODEZ_E2E_CONTAINER=1 时经 goog:chromeOptions.args 下发。
const WDIO_CONF_PATH = fileURLToPath(
  new URL("../../packages/desktop/wdio.conf.ts", import.meta.url),
);
const SHM_FLAG = "--disable-dev-shm-usage";

/** 取出 `appArgs: [ ... ]` 的数组字面量文本（按括号配平，兼容内部 spread 与三元）。 */
function extractAppArgsLiteral(source) {
  const start = source.indexOf("appArgs: [");
  expect(start, "wdio.conf.ts 没有 appArgs 配置").not.toBe(-1);
  const open = source.indexOf("[", start);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    if (character === "[") depth += 1;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  throw new Error("appArgs 数组没有闭合");
}

test("appArgs 无条件包含 --disable-dev-shm-usage，containerE2E=false 时同样生效", async () => {
  const source = await readFile(WDIO_CONF_PATH, "utf8");
  const appArgs = extractAppArgsLiteral(source);

  // 必须是独立数组元素：写进三元或 spread 就等于按条件生效，隔离容器 64MB /dev/shm 下
  // renderer 的 file:// 资产会全部 net::ERR_FAILED，入口 bundle 不执行、store bridge 不注册，
  // 预检只能报 session-bridge-missing（业务 body 0 条）。
  expect(appArgs, "appArgs 必须把 --disable-dev-shm-usage 作为独立元素无条件传入").toMatch(
    new RegExp(`\\n\\s*"${SHM_FLAG}",`, "u"),
  );
  expect(appArgs, "--disable-dev-shm-usage 不能只在 containerE2E 为真时下发").not.toMatch(
    /containerE2E\s*\?[^:\n]*--disable-dev-shm-usage/u,
  );
});

test("appArgs 不因该修复夹带其他 Chromium 参数", async () => {
  const source = await readFile(WDIO_CONF_PATH, "utf8");
  const appArgs = extractAppArgsLiteral(source);
  const literals = [...appArgs.matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
  // 只允许既有参数 + 本次批准的 shm 开关；新增其他开关必须显式更新本清单并说明理由。
  const allowed = new Set([
    SHM_FLAG,
    "--no-sandbox",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
  ]);
  const unexpected = literals.filter((literal) => !allowed.has(literal));
  expect(unexpected, `appArgs 出现未批准的字符串参数: ${unexpected.join(", ")}`).toEqual([]);
});

test("容器路径仍保留 --disable-dev-shm-usage，且 containerE2E 判定未被改写", async () => {
  const source = await readFile(WDIO_CONF_PATH, "utf8");
  const container = source.slice(
    source.indexOf("const containerChromeArgs = ["),
    source.indexOf("];", source.indexOf("const containerChromeArgs = [")),
  );
  expect(container.includes(`"${SHM_FLAG}"`), "containerChromeArgs 不能丢失该开关").toBe(true);
  expect(source, "containerE2E 判定必须保持不变").toMatch(
    /const containerE2E = process\.env\.CODEZ_E2E_CONTAINER === "1";/u,
  );
});
