import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// 修复原因：缺键补齐会按 CODEX_HOME 读/写 config.toml；单测进程若未显式隔离，
// 缺键用例会把测试条目写进开发者真实 ~/.codex（曾污染 model_catalog_json 指向的目录）。
// 每个测试文件独立进程，这里把默认 CODEX_HOME 固定到本轮临时目录，绝不触碰真实 home。
const isolatedCodexHome = await mkdtemp(join(tmpdir(), "codez-catalog-test-home-"));
process.env["CODEX_HOME"] = isolatedCodexHome;
test.after(() => rm(isolatedCodexHome, { recursive: true, force: true }));
import * as s from "@codez/shared";
import type { CodexRpcPort } from "../src/contract.js";
import { handleCatalogRequest } from "../src/control-catalog.js";
import { supportsControlMethod } from "../src/control-plane.js";
import { DEFAULT_CODEX_CATALOG_FILENAME } from "../src/default-codex-config.js";

function rpcWithConfig(config: Record<string, unknown>): CodexRpcPort {
  return {
    request<T = unknown>(method: string): Promise<T> {
      assert.equal(method, "config/read", "catalog/read 只允许经 config/read 解析目录路径");
      return Promise.resolve({ config, origins: {}, layers: null } as T);
    },
    async respond() {},
    async respondError() {},
  };
}

/**
 * 缺键补齐会经 config/batchWrite 写入临时 CODEX_HOME 的 config.toml：测试替身必须
 * 记录该写入、不落真实 home，且在写后让 config/read 能读到新键。
 */
function isolatedHomeContext(
  root: string,
  initialConfig: Record<string, unknown>,
): { context: { rpc: CodexRpcPort; cwd: string; env: NodeJS.ProcessEnv }; writes: unknown[] } {
  const config = { ...initialConfig };
  const writes: unknown[] = [];
  const env = { CODEX_HOME: join(root, ".codex") };
  const rpc: CodexRpcPort = {
    request<T = unknown>(method: string, params?: unknown): Promise<T> {
      if (method === "config/batchWrite") {
        writes.push(params);
        return Promise.resolve({} as T);
      }
      assert.equal(method, "config/read", "catalog/read 只允许经 config/read 解析目录路径");
      return Promise.resolve({ config, origins: {}, layers: null } as T);
    },
    async respond() {},
    async respondError() {},
  };
  return { context: { rpc, cwd: join(root, "workspace"), env }, writes };
}

async function fixture(catalogContent?: string) {
  const root = await mkdtemp(join(tmpdir(), "codez-catalog-"));
  const cwd = join(root, "workspace");
  const catalogPath = join(root, "catalog.json");
  if (catalogContent !== undefined) await writeFile(catalogPath, catalogContent, "utf8");
  return { root, cwd, catalogPath };
}

test("catalog/read registers on the control plane without touching the native allowlist", () => {
  assert.equal(supportsControlMethod("catalog/read"), true);
  // 原生白名单不得包含 catalog/*：codex app-server 没有目录文件 RPC。
  assert.equal(s.codexRequestMethodSchema.safeParse("catalog/read").success, false);
});

test("catalog/read returns the slug→provider mapping from the resolved catalog file", async () => {
  const f = await fixture(
    JSON.stringify({
      models: [
        { slug: "kimi-k3", provider: "ollama1", display_name: "Kimi" },
        { slug: "gpt-6-sol", provider: "openai-my" },
        { slug: "no-provider-entry" },
      ],
    }),
  );
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  const result = s.codezCatalogReadResultSchema.parse(
    await handleCatalogRequest(
      "catalog/read",
      { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } },
      context,
    ),
  );
  assert.equal(result.path, f.catalogPath);
  // 只收录显式声明 provider 的条目；catalog 其他字段被剥离。
  assert.deepEqual(result.models, [
    { slug: "kimi-k3", provider: "ollama1" },
    { slug: "gpt-6-sol", provider: "openai-my" },
  ]);
});

test("catalog/read without model_catalog_json returns an empty mapping", async () => {
  const f = await fixture();
  const context = { rpc: rpcWithConfig({ model_provider: "openai" }), cwd: f.cwd };
  const result = s.codezCatalogReadResultSchema.parse(
    await handleCatalogRequest(
      "catalog/read",
      { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } },
      context,
    ),
  );
  assert.deepEqual(result, { path: null, models: [] });
});

test("catalog/read fails honestly when the configured catalog file is unreadable", async () => {
  const f = await fixture();
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: join(f.root, "missing.json") }),
    cwd: f.cwd,
  };
  await assert.rejects(
    handleCatalogRequest(
      "catalog/read",
      { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } },
      context,
    ),
    /failed to read model catalog/,
  );
  const bad = await fixture("{ not json");
  const badContext = {
    rpc: rpcWithConfig({ model_catalog_json: bad.catalogPath }),
    cwd: bad.cwd,
  };
  await assert.rejects(
    handleCatalogRequest(
      "catalog/read",
      { workspace: { workspacePath: bad.cwd, workspaceKey: bad.cwd } },
      badContext,
    ),
    /failed to parse model catalog/,
  );
});

test("catalog/read rejects foreign workspaces", async () => {
  const f = await fixture(JSON.stringify({ models: [] }));
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  await assert.rejects(
    handleCatalogRequest(
      "catalog/read",
      { workspace: { workspacePath: join(f.root, "elsewhere"), workspaceKey: "elsewhere" } },
      context,
    ),
    /Workspace does not match/,
  );
});

test("catalog read/write/delete methods register on the control plane only", () => {
  for (const method of ["catalog/readModels", "catalog/writeModel", "catalog/deleteModel"]) {
    assert.equal(supportsControlMethod(method), true);
    assert.equal(s.codexRequestMethodSchema.safeParse(method).success, false);
  }
});

test("catalog/readModels returns full raw entries and tolerates a missing file", async () => {
  const f = await fixture(
    JSON.stringify({
      models: [
        { slug: "kimi-k3", provider: "ollama1", context_window: 500000, extra: { a: 1 } },
        { slug: "gpt-6-sol", provider: "openai-my" },
      ],
    }),
  );
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  const result = s.codezCatalogReadModelsResultSchema.parse(
    await handleCatalogRequest(
      "catalog/readModels",
      { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } },
      context,
    ),
  );
  assert.equal(result.path, f.catalogPath);
  // 管理面需要完整条目：能力字段原样保留（passthrough）。
  assert.deepEqual(result.models, [
    { slug: "kimi-k3", provider: "ollama1", context_window: 500000, extra: { a: 1 } },
    { slug: "gpt-6-sol", provider: "openai-my" },
  ]);

  // 已配置路径但文件尚未创建：按空目录处理，不报错。
  const missing = await fixture();
  const missingContext = {
    rpc: rpcWithConfig({ model_catalog_json: missing.catalogPath }),
    cwd: missing.cwd,
  };
  const empty = s.codezCatalogReadModelsResultSchema.parse(
    await handleCatalogRequest(
      "catalog/readModels",
      { workspace: { workspacePath: missing.cwd, workspaceKey: missing.cwd } },
      missingContext,
    ),
  );
  assert.deepEqual(empty, { path: missing.catalogPath, models: [] });
});

test("catalog/writeModel upserts by slug and persists the full entry atomically", async () => {
  const f = await fixture(
    JSON.stringify({
      models: [{ slug: "kimi-k3", provider: "ollama1", display_name: "Kimi" }],
    }),
  );
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  const workspace = { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } };

  // 追加新条目。
  const appended = s.codezCatalogReadResultSchema.parse(
    await handleCatalogRequest(
      "catalog/writeModel",
      { ...workspace, model: { slug: "gpt-6-sol", provider: "openai-my", context_window: 400000 } },
      context,
    ),
  );
  assert.deepEqual(appended.models, [
    { slug: "kimi-k3", provider: "ollama1" },
    { slug: "gpt-6-sol", provider: "openai-my" },
  ]);

  // 同 slug 整条替换。
  await handleCatalogRequest(
    "catalog/writeModel",
    { ...workspace, model: { slug: "kimi-k3", provider: "ollama1", display_name: "Kimi K3" } },
    context,
  );
  const file = JSON.parse(await readFile(f.catalogPath, "utf8")) as {
    models: Record<string, unknown>[];
  };
  assert.deepEqual(file.models, [
    { slug: "kimi-k3", provider: "ollama1", display_name: "Kimi K3", description: "Kimi K3" },
    {
      slug: "gpt-6-sol",
      provider: "openai-my",
      display_name: "gpt-6-sol",
      description: "gpt-6-sol",
      context_window: 400000,
    },
  ]);
});

test("catalog/writeModel with originalSlug renames in place without duplicating the old entry", async () => {
  const original = JSON.stringify(
    {
      models: [
        { slug: "old-model", provider: "ollama1", context_window: 128000 },
        { slug: "other-model", provider: "openai-my" },
      ],
    },
    null,
    2,
  );
  const f = await fixture(`${original}\n`);
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  const workspace = { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } };
  const request = (originalSlug: string, slug: string) =>
    handleCatalogRequest(
      "catalog/writeModel",
      {
        ...workspace,
        originalSlug,
        model: { slug, provider: "ollama1", context_window: 256000 },
      },
      context,
    );
  const result = s.codezCatalogReadResultSchema.parse(await request("old-model", "new-model"));
  assert.deepEqual(result.models, [
    { slug: "new-model", provider: "ollama1" },
    { slug: "other-model", provider: "openai-my" },
  ]);
  const file = JSON.parse(await readFile(f.catalogPath, "utf8")) as {
    models: Record<string, unknown>[];
  };
  assert.deepEqual(file.models, [
    {
      slug: "new-model",
      provider: "ollama1",
      display_name: "new-model",
      description: "new-model",
      context_window: 256000,
    },
    { slug: "other-model", provider: "openai-my" },
  ]);
  const renamed = await readFile(f.catalogPath, "utf8");

  await assert.rejects(request("new-model", "other-model"), /already exists/);
  await assert.rejects(request("missing-model", "another-model"), /not found/);
  assert.equal(await readFile(f.catalogPath, "utf8"), renamed, "rejected renames preserve bytes");
});

test("catalog/writeModel creates a missing catalog file from an empty model list", async () => {
  const f = await fixture();
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  const result = s.codezCatalogReadResultSchema.parse(
    await handleCatalogRequest(
      "catalog/writeModel",
      {
        workspace: { workspacePath: f.cwd, workspaceKey: f.cwd },
        model: { slug: "first", provider: "ollama1" },
      },
      context,
    ),
  );
  assert.deepEqual(result.models, [{ slug: "first", provider: "ollama1" }]);
  const file = JSON.parse(await readFile(f.catalogPath, "utf8")) as { models: unknown[] };
  assert.deepEqual(file.models, [
    { slug: "first", provider: "ollama1", display_name: "first", description: "first" },
  ]);
});

test("catalog/writeModel backfills a missing catalog key instead of dead-ending, and rejects invalid entries", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  // 已存在 config.toml 但缺 model_catalog_json 键：bridge 播种目录并经原生
  // config/batchWrite 补键，本次目录写入继续成功而非以 not configured 终止。
  await mkdir(join(f.root, ".codex"), { recursive: true });
  const configToml = join(f.root, ".codex", "config.toml");
  const originalConfig = 'model_provider = "ollama1"\nmodel = "kimi-k3"\n';
  await writeFile(configToml, originalConfig, "utf8");
  const { context: backfillContext, writes } = isolatedHomeContext(f.root, {
    model_provider: "ollama1",
    model: "kimi-k3",
  });
  const workspace = { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } };
  await handleCatalogRequest(
    "catalog/writeModel",
    { ...workspace, model: { slug: "x", provider: "ollama1" } },
    backfillContext,
  );
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], {
    edits: [
      {
        keyPath: "model_catalog_json",
        value: join(f.root, ".codex", DEFAULT_CODEX_CATALOG_FILENAME),
        mergeStrategy: "replace",
      },
    ],
    reloadUserConfig: true,
  });
  // 补键走原生编辑器，不手写覆盖用户 config.toml。
  assert.equal(await readFile(configToml, "utf8"), originalConfig);
  const seeded = JSON.parse(
    await readFile(join(f.root, ".codex", DEFAULT_CODEX_CATALOG_FILENAME), "utf8"),
  ) as { models: Array<{ slug: string }> };
  assert.deepEqual(
    seeded.models.map((model) => model.slug),
    ["kimi-k3", "x"],
  );

  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  await assert.rejects(
    handleCatalogRequest(
      "catalog/writeModel",
      { ...workspace, model: { provider: "ollama1" } },
      context,
    ),
    /Invalid parameters for catalog\/writeModel/,
  );
});

test("catalog visibility is canonical across direct writes, sibling updates and deletion", async () => {
  const f = await fixture(
    JSON.stringify({
      metadata: { visibility: "hidden", revision: 7 },
      models: [
        {
          slug: " legacy ",
          provider: "fixture",
          visibility: "hidden",
          extra: { visibility: "hidden" },
        },
        { slug: "other", provider: "fixture", visibility: "list" },
      ],
    }),
  );
  const context = { rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }), cwd: f.cwd };
  const workspace = { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } };
  const original = await readFile(f.catalogPath, "utf8");
  const read = s.codezCatalogReadModelsResultSchema.parse(
    await handleCatalogRequest("catalog/readModels", workspace, context),
  );
  assert.equal(read.models[0]?.visibility, "hide");
  assert.equal(await readFile(f.catalogPath, "utf8"), original, "reading never migrates on disk");
  for (const visibility of ["list", "hide", "none", "hidden"]) {
    await handleCatalogRequest(
      "catalog/writeModel",
      {
        ...workspace,
        model: { slug: "other", provider: "fixture", visibility },
      },
      context,
    );
    const file = JSON.parse(await readFile(f.catalogPath, "utf8"));
    assert.equal(file.models[1].visibility, visibility === "hidden" ? "hide" : visibility);
    assert.equal(file.models[0].visibility, "hide", "sibling legacy values cannot be re-emitted");
    assert.equal(file.models[0].slug, " legacy ", "sibling identity must not be trimmed on disk");
    assert.deepEqual(file.models[0].extra, { visibility: "hidden" });
    assert.deepEqual(file.metadata, { visibility: "hidden", revision: 7 });
  }
  const valid = await readFile(f.catalogPath, "utf8");
  for (const visibility of ["disabled", "", null, 1]) {
    await assert.rejects(
      handleCatalogRequest(
        "catalog/writeModel",
        {
          ...workspace,
          model: { slug: "other", visibility },
        },
        context,
      ),
    );
    assert.equal(await readFile(f.catalogPath, "utf8"), valid);
  }
  // 删除其他条目也经同一目录归一化，不把历史拼写重新留在文件内。
  await writeFile(f.catalogPath, original, "utf8");
  await handleCatalogRequest("catalog/deleteModel", { ...workspace, slug: "other" }, context);
  const deleted = JSON.parse(await readFile(f.catalogPath, "utf8"));
  assert.equal(deleted.models[0].visibility, "hide");
  assert.deepEqual(deleted.metadata, { visibility: "hidden", revision: 7 });
});

test("catalog/deleteModel removes by slug and reports missing entries honestly", async () => {
  const f = await fixture(
    JSON.stringify({
      models: [
        { slug: "kimi-k3", provider: "ollama1" },
        { slug: "gpt-6-sol", provider: "openai-my" },
      ],
    }),
  );
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  const workspace = { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } };
  const result = s.codezCatalogReadResultSchema.parse(
    await handleCatalogRequest("catalog/deleteModel", { ...workspace, slug: "kimi-k3" }, context),
  );
  assert.deepEqual(result.models, [{ slug: "gpt-6-sol", provider: "openai-my" }]);
  const file = JSON.parse(await readFile(f.catalogPath, "utf8")) as { models: unknown[] };
  assert.deepEqual(file.models, [{ slug: "gpt-6-sol", provider: "openai-my" }]);

  await assert.rejects(
    handleCatalogRequest("catalog/deleteModel", { ...workspace, slug: "kimi-k3" }, context),
    /not found/,
  );
});

test("catalog/deleteModel cannot write a configured empty catalog when deleting the last model", async () => {
  const original = '{\n  "models": [{ "slug": "only-model", "provider": "fixture" }]\n}\n';
  const f = await fixture(original);
  const context = { rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }), cwd: f.cwd };
  const workspace = { workspace: { workspacePath: f.cwd, workspaceKey: f.cwd } };
  await assert.rejects(
    handleCatalogRequest("catalog/deleteModel", { ...workspace, slug: "only-model" }, context),
    /must retain at least one model/,
  );
  assert.equal(await readFile(f.catalogPath, "utf8"), original, "rejected write preserves bytes");
  await assert.rejects(
    handleCatalogRequest("catalog/deleteModel", { ...workspace, slug: "missing" }, context),
    /not found/,
  );
  assert.equal(await readFile(f.catalogPath, "utf8"), original);
});

test("catalog write methods reject foreign workspaces", async () => {
  const f = await fixture(JSON.stringify({ models: [] }));
  const context = {
    rpc: rpcWithConfig({ model_catalog_json: f.catalogPath }),
    cwd: f.cwd,
  };
  const foreign = { workspace: { workspacePath: join(f.root, "elsewhere"), workspaceKey: "x" } };
  await assert.rejects(
    handleCatalogRequest("catalog/writeModel", { ...foreign, model: { slug: "a" } }, context),
    /Workspace does not match/,
  );
  await assert.rejects(
    handleCatalogRequest("catalog/deleteModel", { ...foreign, slug: "a" }, context),
    /Workspace does not match/,
  );
  await assert.rejects(
    handleCatalogRequest("catalog/readModels", foreign, context),
    /Workspace does not match/,
  );
});
