import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CODEX_MODELS_CACHE_FILENAME,
  createConfigWriteAftercare,
} from "../src/config-write-aftercare.js";

interface NativeCall {
  method: string;
  params: unknown;
}

function createHarness(codexHome: string) {
  const calls: NativeCall[] = [];
  const warnings: string[] = [];
  let failNextNative = false;
  const aftercare = createConfigWriteAftercare({
    env: { CODEX_HOME: codexHome },
    requestNative: async (method, params) => {
      if (failNextNative) {
        failNextNative = false;
        throw new Error("native write rejected");
      }
      calls.push({ method, params });
      return {};
    },
    warn: (message) => warnings.push(message),
  });
  return {
    aftercare,
    calls,
    warnings,
    failNextNativeWrite: () => {
      failNextNative = true;
    },
  };
}

const configPath = (home: string) => join(home, "config.toml");

test("config created by the write seeds catalog bound to the new provider and model", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codez-aftercare-seed-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const harness = createHarness(home);
  const snapshot = harness.aftercare.snapshot();
  assert.equal(snapshot.configExistedBefore, false);
  await writeFile(
    configPath(home),
    ['model_provider = "tokenswitch"', 'model = "GPT-6.2-Sol"', ""].join("\n"),
    "utf8",
  );
  await harness.aftercare.afterWriteSuccess(snapshot);
  const catalog = JSON.parse(await readFile(join(home, "models.json"), "utf8")) as {
    models: Array<Record<string, unknown>>;
  };
  assert.equal(catalog.models.length, 1);
  assert.equal(catalog.models[0]?.provider, "tokenswitch");
  assert.equal(catalog.models[0]?.slug, "GPT-6.2-Sol");
  // 修复原因：原生 config/batchWrite 线格式是 camelCase（keyPath/mergeStrategy/
  // reloadUserConfig），且 model_catalog_json 必须为绝对路径；旧 snake_case/相对
  // 文件名会被原生以 missing field `keyPath` 或 AbsolutePathBuf 拒绝。
  assert.deepEqual(harness.calls, [
    {
      method: "config/batchWrite",
      params: {
        edits: [
          {
            keyPath: "model_catalog_json",
            value: join(home, "models.json"),
            mergeStrategy: "replace",
          },
        ],
        reloadUserConfig: true,
      },
    },
  ]);
});

test("pre-existing config never receives seeding writes", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codez-aftercare-existing-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(configPath(home), 'model_catalog_json = "models.json"\n', "utf8");
  const harness = createHarness(home);
  const snapshot = harness.aftercare.snapshot();
  assert.equal(snapshot.configExistedBefore, true);
  assert.equal(snapshot.catalogKeyBefore, "models.json");
  await writeFile(
    configPath(home),
    'model_provider = "tokenswitch"\nmodel_catalog_json = "models.json"\n',
    "utf8",
  );
  await harness.aftercare.afterWriteSuccess(snapshot);
  assert.deepEqual(harness.calls, []);
});

test("catalog key removal unlinks the native models cache", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codez-aftercare-cache-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(configPath(home), 'model_catalog_json = "models.json"\n', "utf8");
  await writeFile(join(home, CODEX_MODELS_CACHE_FILENAME), "{}", "utf8");
  const harness = createHarness(home);
  const snapshot = harness.aftercare.snapshot();
  await writeFile(configPath(home), 'model_provider = "tokenswitch"\n', "utf8");
  await harness.aftercare.afterWriteSuccess(snapshot);
  await assert.rejects(() => stat(join(home, CODEX_MODELS_CACHE_FILENAME)));
  assert.deepEqual(harness.calls, []);
});

test("cache stays when the catalog key was absent before and after", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codez-aftercare-cache-keep-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(configPath(home), 'model_provider = "tokenswitch"\n', "utf8");
  await writeFile(join(home, CODEX_MODELS_CACHE_FILENAME), "{}", "utf8");
  const harness = createHarness(home);
  const snapshot = harness.aftercare.snapshot();
  await writeFile(configPath(home), 'model_provider = "other"\n', "utf8");
  await harness.aftercare.afterWriteSuccess(snapshot);
  await stat(join(home, CODEX_MODELS_CACHE_FILENAME));
  assert.deepEqual(harness.calls, []);
});

test("aftercare failure only warns and keeps the chain usable", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codez-aftercare-failure-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const harness = createHarness(home);
  const first = harness.aftercare.snapshot();
  await writeFile(configPath(home), 'model_provider = "tokenswitch"\n', "utf8");
  harness.failNextNativeWrite();
  await harness.aftercare.afterWriteSuccess(first);
  assert.equal(harness.warnings.length, 1);
  // 目录文件已播种；失败的只是原生键写入，后续 aftercare 仍串行可用。
  await stat(join(home, "models.json"));
  await writeFile(join(home, CODEX_MODELS_CACHE_FILENAME), "{}", "utf8");
  const second = harness.aftercare.snapshot();
  await harness.aftercare.afterWriteSuccess(second);
  assert.equal(harness.warnings.length, 1);
  assert.deepEqual(harness.calls, []);
  // 目录 key 前后都缺失：缓存保留，链未因上一次失败中断。
  await stat(join(home, CODEX_MODELS_CACHE_FILENAME));
});
