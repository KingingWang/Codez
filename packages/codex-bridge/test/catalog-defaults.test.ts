import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import type { CodexRpcPort } from "../src/contract.js";
import { ensureDefaultCatalogKey } from "../src/catalog-defaults.js";
import {
  readCodexConfigFileFactsSync,
  resolveCodexConfigPath,
  resolveCodexHomeDir,
} from "../src/default-codex-config.js";
import { handleCatalogRequest } from "../src/control-catalog.js";
import { DEFAULT_CODEX_CATALOG_FILENAME } from "../src/default-codex-config.js";

/**
 * 原生 RPC 替身：config/batchWrite 只记录线格式并模拟补键后的读回；config/read 从
 * 临时 CODEX_HOME 的 config.toml 读取顶层事实，绝不触碰真实 home。
 */
function createNativeRecorder(env: NodeJS.ProcessEnv) {
  const writes: unknown[] = [];
  let memoryCatalogKey: string | null = null;
  const rpc: CodexRpcPort = {
    async request<T = unknown>(method: string, params?: unknown): Promise<T> {
      if (method === "config/read") {
        const facts = readCodexConfigFileFactsSync(resolveCodexConfigPath(env));
        const raw = facts.catalogKey ?? memoryCatalogKey;
        // 原生 config/read 会把相对 model_catalog_json 解析为绝对路径后返回。
        return {
          config: {
            model_provider: facts.provider,
            model: facts.model,
            model_catalog_json: raw && !isAbsolute(raw) ? join(resolveCodexHomeDir(env), raw) : raw,
          },
          origins: {},
          layers: null,
        } as T;
      }
      assert.equal(method, "config/batchWrite");
      writes.push(params);
      const edits = (params as { edits?: { keyPath: string; value: unknown }[] }).edits ?? [];
      const edit = edits.find((entry) => entry.keyPath === "model_catalog_json");
      // 模拟原生编辑器落盘：只追加被写键，逐字节保留用户既有内容。
      if (edit) {
        memoryCatalogKey = String(edit.value);
        const configPath = resolveCodexConfigPath(env);
        const current = await readFile(configPath, "utf8");
        await writeFile(
          configPath,
          `model_catalog_json = ${JSON.stringify(edit.value)}\n${current}`,
        );
      }
      return {} as T;
    },
    async respond() {},
    async respondError() {},
  };
  return { rpc, writes };
}

test("ensureDefaultCatalogKey backfills a missing key through native config/batchWrite", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codez-catalog-defaults-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, ".codex");
  await mkdir(home, { recursive: true });
  const configPath = join(home, "config.toml");
  const original = [
    'model_provider = "ollama1"',
    'model = "kimi-k3"',
    "[model_providers.ollama1]",
    'name = "Ollama One"',
    'base_url = "http://127.0.0.1:39080/v1"',
    'wire_api = "chat"',
    "",
  ].join("\n");
  await writeFile(configPath, original, "utf8");
  const { rpc, writes } = createNativeRecorder({ CODEX_HOME: home });

  const result = await ensureDefaultCatalogKey({ rpc, env: { CODEX_HOME: home } });
  assert.equal(result.backfilled, true);
  assert.equal(result.configUnparseable, false);
  assert.equal(result.catalogPath, join(home, DEFAULT_CODEX_CATALOG_FILENAME));
  // 原生编辑器是 config.toml 的唯一写者：本函数只提交绝对路径键，不覆盖用户内容。
  assert.deepEqual(writes[0], {
    edits: [
      {
        keyPath: "model_catalog_json",
        value: join(home, DEFAULT_CODEX_CATALOG_FILENAME),
        mergeStrategy: "replace",
      },
    ],
    reloadUserConfig: true,
  });
  // 原生编辑器是 config.toml 的唯一写者：用户既有内容逐字节保留，只在顶层多了补键。
  const configAfter = await readFile(configPath, "utf8");
  assert.equal(configAfter.endsWith(original), true);
  assert.equal(
    configAfter.slice(0, configAfter.length - original.length),
    `model_catalog_json = ${JSON.stringify(join(home, DEFAULT_CODEX_CATALOG_FILENAME))}\n`,
  );
  const catalog = JSON.parse(
    await readFile(join(home, DEFAULT_CODEX_CATALOG_FILENAME), "utf8"),
  ) as { models: Array<Record<string, unknown>> };
  assert.equal(catalog.models.length, 1);
  assert.equal(catalog.models[0]?.slug, "kimi-k3");
  assert.equal(catalog.models[0]?.provider, "ollama1");
  // 与共享参考模板同口径：默认上下文窗口 300000，能力字段完整。
  assert.equal(catalog.models[0]?.context_window, 300000);
  assert.equal(catalog.models[0]?.max_context_window, 300000);
  assert.equal(catalog.models[0]?.tool_mode, "standard");
  assert.equal(typeof catalog.models[0]?.base_instructions, "string");

  // 已有键后再次调用不再补写。
  const second = await ensureDefaultCatalogKey({ rpc, env: { CODEX_HOME: home } });
  assert.equal(second.backfilled, false);
  assert.equal(writes.length, 1);
});

test("ensureDefaultCatalogKey never overwrites an existing catalog file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codez-catalog-defaults-existing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, ".codex");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "config.toml"), 'model_provider = "ollama1"\n', "utf8");
  const existingCatalog = '{"models":[{"slug":"mine","provider":"ollama1"}]}';
  await writeFile(join(home, DEFAULT_CODEX_CATALOG_FILENAME), existingCatalog, "utf8");
  const { rpc } = createNativeRecorder({ CODEX_HOME: home });
  await ensureDefaultCatalogKey({ rpc, env: { CODEX_HOME: home } });
  assert.equal(await readFile(join(home, DEFAULT_CODEX_CATALOG_FILENAME), "utf8"), existingCatalog);
});

test("ensureDefaultCatalogKey reports unparseable config without writing anything", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codez-catalog-defaults-broken-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, ".codex");
  await mkdir(home, { recursive: true });
  const broken = 'model_catalog_json = "unterminated\n';
  await writeFile(join(home, "config.toml"), broken, "utf8");
  const { rpc, writes } = createNativeRecorder({ CODEX_HOME: home });
  const result = await ensureDefaultCatalogKey({ rpc, env: { CODEX_HOME: home } });
  assert.equal(result.configUnparseable, true);
  assert.equal(result.backfilled, false);
  assert.deepEqual(writes, []);
  assert.equal(await readFile(join(home, "config.toml"), "utf8"), broken);

  // 目录写入同样不猜测修复：抛出明确错误，交原生诊断。
  const context = { rpc, cwd: join(root, "workspace"), env: { CODEX_HOME: home } };
  await assert.rejects(
    handleCatalogRequest(
      "catalog/writeModel",
      {
        workspace: { workspacePath: context.cwd, workspaceKey: context.cwd },
        model: { slug: "x", provider: "ollama1" },
      },
      context,
    ),
    /config\.toml is not valid TOML/,
  );
});

test("catalog/writeModel on a fresh home creates config, catalog and key in one flow", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codez-catalog-defaults-fresh-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, ".codex");
  const { rpc } = createNativeRecorder({ CODEX_HOME: home });
  // 工作区必须落在临时目录内：checkWorkspace 校验 cwd，误用相对路径会把文件写进仓库。
  const workspaceRoot = join(root, "workspace");
  await mkdir(workspaceRoot, { recursive: true });
  const context = { rpc, cwd: workspaceRoot, env: { CODEX_HOME: home } };
  await handleCatalogRequest(
    "catalog/writeModel",
    {
      workspace: { workspacePath: context.cwd, workspaceKey: context.cwd },
      model: { slug: "fresh", provider: "ollama1" },
    },
    context,
  );
  const catalog = JSON.parse(
    await readFile(join(home, DEFAULT_CODEX_CATALOG_FILENAME), "utf8"),
  ) as { models: Array<{ slug: string }> };
  assert.deepEqual(
    catalog.models.map((model) => model.slug),
    ["gpt-5.4", "fresh"],
  );
  assert.match(await readFile(join(home, "config.toml"), "utf8"), /model_catalog_json/);
});
