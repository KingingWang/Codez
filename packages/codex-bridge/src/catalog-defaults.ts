import {
  ensureDefaultCodexConfigFiles,
  readCodexConfigFileFactsSync,
  resolveCodexConfigPath,
  type CodexConfigFileFacts,
} from "./default-codex-config.js";

/** 只需要 config/batchWrite 的原生请求面；避免把整个 CodexProcess 类型带进控制面。 */
export interface CatalogKeyNativePort {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export interface EnsureDefaultCatalogKeyResult {
  catalogPath: string | null;
  backfilled: boolean;
  configUnparseable: boolean;
}

function configFacts(env: NodeJS.ProcessEnv): CodexConfigFileFacts {
  return readCodexConfigFileFactsSync(resolveCodexConfigPath(env));
}

/**
 * 缺 `model_catalog_json` 时按参考模板补齐（specs/codex-model-provider-management.md）。
 *
 * 修复原因：配置由用户手编、外部工具或旧版 Codez 重建后可能没有该键，过去
 * `catalog/writeModel` 直接以 `model_catalog_json is not configured` 终止，形成无法从
 * GUI 恢复的死胡同。这里复用首启播种（`writeIfMissing`，不覆盖已有目录），再经原生
 * `config/batchWrite` 写入配置键，保持原生编辑器作为 config.toml 唯一写者，也不改写
 * 用户已有内容。原生 `config/batchWrite` 要求绝对路径，不能写相对 `models.json`。
 */
export async function ensureDefaultCatalogKey(
  ports: { rpc: CatalogKeyNativePort; env?: NodeJS.ProcessEnv },
  options?: { write?: boolean },
): Promise<EnsureDefaultCatalogKeyResult> {
  const env = ports.env ?? process.env;
  const before = configFacts(env);
  if (before.exists && !before.parseable) {
    return { catalogPath: null, backfilled: false, configUnparseable: true };
  }
  // 配置已存在且已有键时不重复写；若目标目录文件缺失由 ensureDefaultCodexConfigFiles 补齐。
  const ensured = await ensureDefaultCodexConfigFiles(env);
  if (!ensured.catalogPath) {
    return { catalogPath: null, backfilled: false, configUnparseable: false };
  }
  const after = configFacts(env);
  if (!after.catalogKey && options?.write !== false) {
    await ports.rpc.request("config/batchWrite", {
      edits: [
        {
          keyPath: "model_catalog_json",
          value: ensured.catalogPath,
          mergeStrategy: "replace",
        },
      ],
      reloadUserConfig: true,
    });
    return { catalogPath: ensured.catalogPath, backfilled: true, configUnparseable: false };
  }
  return {
    catalogPath: ensured.catalogPath,
    backfilled: false,
    configUnparseable: false,
  };
}
