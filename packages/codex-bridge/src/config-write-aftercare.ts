import { unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  DEFAULT_CODEX_CATALOG_FILENAME,
  DEFAULT_CODEX_MODEL_SLUG,
  DEFAULT_CODEX_PROVIDER_ID,
  createRecommendedCatalogContent,
  readCodexConfigFileFactsSync,
  resolveCodexConfigPath,
  writeFileIfMissing,
} from "./default-codex-config.js";

/**
 * 配置写入 aftercare（spec: specs/codex-model-provider-management.md
 * 「配置重建后的目录播种与缓存失效」）。
 *
 * 根因与修复依据（2026-12-02 用户案例）：
 * 1. 用户删除 config.toml 后经 GUI「添加供应商」（config/batchWrite）重建文件；
 *    codex 原生 edit 对缺失文件按空文档新建、只含提交键，model_catalog_json 永久缺失，
 *    首启播种（bridge 启动期）不再触发，目录模型不可管理。
 * 2. 目录 key 被删除后，codex models-manager 的磁盘缓存（原生 MODEL_CACHE_FILE）
 *    仍会经 model/list 回退链暴露旧目录，形成「可用但错误」的模型列表。
 *
 * 边界：aftercare 只观测与补齐 Codez 控制面自己创建的配置、清理原生缓存文件；
 * 绝不改写用户已有配置；任何异常只输出闭合诊断，不改变原写入响应、不重试原写入。
 */

/** 与 codex models-manager `MODEL_CACHE_FILE` 同名的磁盘缓存文件。 */
export const CODEX_MODELS_CACHE_FILENAME = "models_cache.json";

export interface ConfigWriteAftercarePorts {
  env: NodeJS.ProcessEnv;
  requestNative(method: string, params: unknown): Promise<unknown>;
  warn(message: string): void;
}

export interface ConfigWriteSnapshot {
  readonly configExistedBefore: boolean;
  readonly catalogKeyBefore: string | null;
}

export function isConfigWriteMethod(method: string): boolean {
  return method === "config/batchWrite" || method === "config/value/write";
}

export function createConfigWriteAftercare(ports: ConfigWriteAftercarePorts) {
  // 多个配置写入并发时 aftercare 单链串行：快照-落盘观测-补齐不能交叉。
  let chain: Promise<void> = Promise.resolve();

  function snapshot(): ConfigWriteSnapshot {
    // 同步读取：必须在原生写入落盘前完成，否则「本次创建」会被误判为「早已存在」。
    const facts = readCodexConfigFileFactsSync(resolveCodexConfigPath(ports.env));
    return { configExistedBefore: facts.exists, catalogKeyBefore: facts.catalogKey };
  }

  function afterWriteSuccess(writeSnapshot: ConfigWriteSnapshot): Promise<void> {
    chain = chain.then(async () => {
      try {
        await run(writeSnapshot);
      } catch (error) {
        ports.warn(
          `Codex desktop bridge warn: config write aftercare failed; kind=${error instanceof Error ? error.constructor.name : "unknown"}\n`,
        );
      }
    });
    return chain;
  }

  async function run(writeSnapshot: ConfigWriteSnapshot): Promise<void> {
    const configPath = resolveCodexConfigPath(ports.env);
    const after = readCodexConfigFileFactsSync(configPath);
    if (!writeSnapshot.configExistedBefore && after.exists && after.parseable) {
      await seedCatalogForRecreatedConfig(configPath, after);
      return;
    }
    if (writeSnapshot.catalogKeyBefore && !after.catalogKey && after.exists) {
      await unlink(join(dirname(configPath), CODEX_MODELS_CACHE_FILENAME)).catch((error) => {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
        throw error;
      });
    }
  }

  async function seedCatalogForRecreatedConfig(
    configPath: string,
    after: ReturnType<typeof readCodexConfigFileFactsSync>,
  ): Promise<void> {
    const provider = after.provider || DEFAULT_CODEX_PROVIDER_ID;
    const slug = after.model || DEFAULT_CODEX_MODEL_SLUG;
    const catalogPath = join(dirname(configPath), DEFAULT_CODEX_CATALOG_FILENAME);
    // 与首启播种同口径：不覆盖已有目录文件；先落盘目录再写引用键，避免悬空引用。
    await writeFileIfMissing(catalogPath, createRecommendedCatalogContent({ slug, provider }));
    // 修复原因：原生 config/batchWrite 的线格式是 camelCase（keyPath/mergeStrategy/
    // reloadUserConfig），且 model_catalog_json 必须为绝对路径；旧 snake_case/相对
    // 文件名调用会被原生拒绝（AbsolutePathBuf deserialized without a base path），
    // 导致重建配置后目录键永远补不上。
    await ports.requestNative("config/batchWrite", {
      edits: [
        {
          keyPath: "model_catalog_json",
          value: catalogPath,
          mergeStrategy: "replace",
        },
      ],
      reloadUserConfig: true,
    });
  }

  return { snapshot, afterWriteSuccess };
}
