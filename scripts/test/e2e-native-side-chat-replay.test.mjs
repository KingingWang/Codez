import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

// 修复原因：本文件原先写成 node:test，且既不在 scripts/engineering-test-files.json，也不在
// package.json 的任何 `node --test` 清单里，因此任何门禁都不会执行它——只有开发者手动跑
// `node --test` 才通过，等于没有回归。现登记进 engineering manifest，并按 manifest 家族要求
// 改为 vitest（node:test 文件被 vitest 收录会报 "No test suite found" 并把整轮 pre-push 判红）。
// 归属规则见 docs/testing/conversation-session-e2e-development-workflow.md「工程门禁归属」。
// 全部断言逐条保留，只换断言载体：assert.equal→toBe、assert.match→toMatch、
// doesNotMatch→not.toMatch、deepEqual→toEqual、ok→带消息的数值/布尔断言、
// rejects(p, re)→rejects.toThrow(re)、rejects(p, {code})→rejects.toMatchObject({code})。
// 测试内仍用 EventEmitter/PassThrough 假 Native 子进程，不启动真实 Native 或 provider。
import { expect, test } from "vitest";
import {
  prepareNativeSideChatReplay,
  warmNativeSideChatReplay,
} from "../../packages/desktop/test/e2e/helpers/native-side-chat-replay.ts";

const spec =
  "./test/e2e/conversation-session/branching/manual-review/pending/conversation-session-side-chat-creation-performance.test.ts";
const options = (homeDir, extra = {}) => ({
  specs: [spec],
  homeDir,
  baseUrl: "http://127.0.0.1:43123",
  environment: { CODEZ_DESKTOP_RUNTIME: "codex" },
  ...extra,
});

async function withHome(run) {
  const root = await mkdtemp(join(tmpdir(), "native-side-chat-replay-"));
  const homeDir = join(root, ".e2e-home-test");
  try {
    await run(homeDir, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("Native side-chat replay writes only the isolated loopback Responses provider", async () => {
  await withHome(async (homeDir) => {
    const configPath = await prepareNativeSideChatReplay(options(homeDir));
    expect(configPath).toBe(join(homeDir, ".codex", "config.toml"));
    const config = await readFile(configPath, "utf8");
    expect(config).toMatch(/model_provider = "side_chat_e2e"/);
    expect(config).toMatch(/base_url = "http:\/\/127\.0\.0\.1:43123\/v1"/);
    expect(config).toMatch(/wire_api = "responses"/);
    expect(config).toMatch(/requires_openai_auth = false/);
    expect(config).not.toMatch(/api\.openai\.com|api_key|http_headers/);
  });
});

test("the fixture is inactive for legacy runtime or unrelated cases", async () => {
  await withHome(async (homeDir) => {
    expect(await prepareNativeSideChatReplay(options(homeDir, { environment: {} }))).toBe(null);
    expect(await prepareNativeSideChatReplay(options(homeDir, { specs: ["other.test.ts"] }))).toBe(
      null,
    );
    await expect(readFile(join(homeDir, ".codex", "config.toml"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

test("Native replay rejects production endpoints and non-isolated homes before writing", async () => {
  await withHome(async (homeDir, root) => {
    await expect(
      prepareNativeSideChatReplay(options(homeDir, { baseUrl: "https://api.openai.com/v1" })),
    ).rejects.toThrow(/loopback/);
    await expect(prepareNativeSideChatReplay(options(root))).rejects.toThrow(/isolated/);
    await expect(readFile(join(homeDir, ".codex", "config.toml"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

test("an inherited CODEX_HOME cannot override the isolated fixture", async () => {
  await withHome(async (homeDir, root) => {
    await expect(
      prepareNativeSideChatReplay(
        options(homeDir, {
          environment: { CODEZ_DESKTOP_RUNTIME: "codex", CODEX_HOME: join(root, "personal") },
        }),
      ),
    ).rejects.toThrow(/CODEX_HOME/);
  });
});

test("Native replay refuses a .codex directory linked outside the test home", async () => {
  await withHome(async (homeDir, root) => {
    const outside = join(root, "outside");
    await Promise.all([mkdir(homeDir), mkdir(outside)]);
    await writeFile(join(outside, "config.toml"), "untouched");
    await symlink(outside, join(homeDir, ".codex"), "junction");
    await expect(prepareNativeSideChatReplay(options(homeDir))).rejects.toThrow(/outside|symlink/);
    expect(await readFile(join(outside, "config.toml"), "utf8")).toBe("untouched");
  });
});

test("Native replay refuses a config file linked outside the test home", async () => {
  await withHome(async (homeDir, root) => {
    await mkdir(join(homeDir, ".codex"), { recursive: true });
    const outside = join(root, "personal-config.toml");
    await writeFile(outside, "untouched");
    await symlink(outside, join(homeDir, ".codex", "config.toml"));
    await expect(prepareNativeSideChatReplay(options(homeDir))).rejects.toThrow(/symlink/);
    expect(await readFile(outside, "utf8")).toBe("untouched");
  });
});

test("Native replay rejects a linked home before creating anything outside it", async () => {
  await withHome(async (homeDir, root) => {
    const outside = join(root, "personal-home");
    await mkdir(outside);
    await symlink(outside, homeDir, "junction");
    await expect(prepareNativeSideChatReplay(options(homeDir))).rejects.toThrow(/symlink/);
    await expect(readFile(join(outside, ".codex", "config.toml"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(join(outside, ".codex"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

test("WDIO seeds the Native provider after replay and home setup, before app launch", async () => {
  const config = await readFile(
    new URL("../../packages/desktop/wdio.conf.ts", import.meta.url),
    "utf8",
  );
  const setup = config.indexOf("await runE2EBeforeSessionSetup({");
  const seed = config.indexOf("await prepareNativeSideChatReplay({");
  expect(setup, "wdio.conf.ts 缺少 await runE2EBeforeSessionSetup({").toBeGreaterThan(0);
  expect(seed, "prepareNativeSideChatReplay 必须排在 beforeSession setup 之后").toBeGreaterThan(
    setup,
  );
  expect(
    config.indexOf("await warmNativeSideChatReplay({"),
    "warmNativeSideChatReplay 必须排在 seed 之后",
  ).toBeGreaterThan(seed);
  expect(config.slice(seed, seed + 240)).toMatch(/baseUrl: upstreamE2EBaseUrl/);
  const candidate = await readFile(
    new URL(`../../packages/desktop/${spec.slice(2)}`, import.meta.url),
    "utf8",
  );
  // 修复原因：原断言把 skipProvider 出现次数写死为 3；候选新增第 4 个用例（SSC44 ≥10 次受控
  // 采样）后实际为 4，于是 `actual: 4, expected: 3` 误报失败。真正的不变量是「每个
  // prepareV4ConversationE2E 调用都在 codex 运行时跳过旧 Provider 准备」，因此改为逐调用块核验，
  // 并保留 3 作为用例数下限：新增用例自动纳入检查，删掉既有用例仍会被下限拦住。
  const skipProvider = 'skipProvider: process.env.CODEZ_DESKTOP_RUNTIME === "codex"';
  const prepareCall = "prepareV4ConversationE2E({";
  const prepareBlocks = [];
  for (
    let index = candidate.indexOf(prepareCall);
    index !== -1;
    index = candidate.indexOf(prepareCall, index + prepareCall.length)
  ) {
    const end = candidate.indexOf("});", index);
    prepareBlocks.push(candidate.slice(index, end === -1 ? undefined : end));
  }
  expect(
    prepareBlocks.length,
    "候选至少要保留 SSC44/SSC48/SSC49 三个 prepareV4ConversationE2E 调用",
  ).toBeGreaterThanOrEqual(3);
  for (const block of prepareBlocks) expect(block).toContain(skipProvider);
  // 不允许出现游离在 prepare 块之外的 skipProvider，否则计数与块数会脱钩。
  expect(candidate.split(skipProvider).length - 1).toBe(prepareBlocks.length);
});

function nativeStub(errorMethod) {
  const frames = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => {
    queueMicrotask(() => child.emit("exit", null, "SIGTERM"));
    return true;
  };
  child.stdin.on("data", (chunk) => {
    const frame = JSON.parse(chunk.toString());
    frames.push(frame);
    if (frame.id) {
      if (errorMethod === "stdin") {
        queueMicrotask(() => child.stdin.emit("error", new Error("fixture EPIPE")));
        return;
      }
      const response =
        frame.method === errorMethod
          ? { id: frame.id, error: { code: -1, message: "fixture failure" } }
          : { id: frame.id, result: {} };
      queueMicrotask(() => child.stdout.write(`${JSON.stringify(response)}\n`));
    }
  });
  return { frames, child };
}

test("Native warmup completes initialize and skills/list before terminating; no model request", async () => {
  await withHome(async (homeDir) => {
    const configPath = await prepareNativeSideChatReplay(options(homeDir));
    const { frames, child } = nativeStub();
    await warmNativeSideChatReplay(
      { configPath, executable: "/isolated/bin/codex", environment: { PATH: "/usr/bin" } },
      (_command, _args, launch) => {
        expect(launch.env.CODEX_HOME).toBe(join(homeDir, ".codex"));
        expect(Object.keys(launch.env).sort()).toEqual(["CODEX_HOME", "HOME", "PATH"]);
        return child;
      },
    );
    expect(frames.map((frame) => frame.method)).toEqual([
      "initialize",
      "initialized",
      "skills/list",
    ]);
  });
});

test("Native warmup fails closed on initialization errors and still terminates", async () => {
  await withHome(async (homeDir) => {
    const configPath = await prepareNativeSideChatReplay(options(homeDir));
    const { frames, child } = nativeStub("initialize");
    await expect(
      warmNativeSideChatReplay(
        { configPath, executable: "/isolated/bin/codex", environment: {} },
        () => child,
      ),
    ).rejects.toThrow(/initialize/);
    expect(frames.map((frame) => frame.method)).toEqual(["initialize"]);
  });
});

test("Native warmup rejects stdin errors without an unhandled stream crash", async () => {
  await withHome(async (homeDir) => {
    const configPath = await prepareNativeSideChatReplay(options(homeDir));
    const { frames, child } = nativeStub("stdin");
    await expect(
      warmNativeSideChatReplay(
        { configPath, executable: "/isolated/bin/codex", environment: {} },
        () => child,
      ),
    ).rejects.toThrow(/initialize/);
    expect(frames.map((frame) => frame.method)).toEqual(["initialize"]);
  });
});

test("Native replay fixture completes Responses with full assistant items and strict usage", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL(
        "../../packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-side-chat-creation-performance.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const streams = fixture.fixtures.filter(
    (entry) => entry.match.pathIncludes === "/responses" && entry.response.body.startsWith("data:"),
  );
  expect(streams.length).toBe(3);
  for (const entry of streams) {
    const events = entry.response.body
      .split("\n")
      .filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
      .map((line) => JSON.parse(line.slice(6)));
    const completed = events.find((event) => event.type === "response.completed").response;
    expect(completed.usage.total_tokens).toBe(
      completed.usage.input_tokens + completed.usage.output_tokens,
    );
    const item = events.find((event) => event.type === "response.output_item.done").item;
    expect(item.role).toBe("assistant");
    expect(item.status).toBe("completed");
    expect(item.content[0].text.startsWith("ssc-create-")).toBe(true);
    expect(completed.output).toEqual([item]);
  }
});
