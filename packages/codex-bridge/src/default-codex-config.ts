import { readFileSync } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { createCodexDefaultCatalogModel } from "@codez/shared";

/**
 * 首次启动默认 Codex 配置与模型目录文件初始化（spec: specs/codex-model-provider-management.md）。
 *
 * 原因与依据：
 * 1. 新安装环境下 `$CODEX_HOME/config.toml` 与 `model_catalog_json` 模型目录文件不存在；
 *    若不配置 `model_catalog_json`，GUI「模型供应商」面板的 `catalog.path` 为 null，
 *    用户无法通过界面新增或管理目录模型。
 * 2. Codex 原生自定义供应商禁止使用保留 ID `openai`（`RESERVED_MODEL_PROVIDER_IDS`），
 *    因此默认推荐供应商 ID 使用 `openai-custom`。
 * 3. Codex 原生 `load_catalog_json` 要求目录文件至少包含一条合法的 `ModelInfo`（含完整能力字段与
 *    `base_instructions`），且 GUI 新增模型时依赖首条模型作为 `codexCatalogModelTemplate` 能力模板。
 */

export const DEFAULT_CODEX_PROVIDER_ID = "openai-custom";
export const DEFAULT_CODEX_MODEL_SLUG = "gpt-5.4";
export const DEFAULT_CODEX_CATALOG_FILENAME = "models.json";


export function resolveCodexHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CODEX_HOME?.trim();
  return override ? override : join(homedir(), ".codex");
}

/**
 * 参考模板模型条目（specs/codex-model-provider-management.md）。
 * 能力字段与完整 base_instructions/model_messages 来自共享资源，bridge 首启播种与
 * GUI 新增模型共用同一份定义；这里只参数化身份字段与上下文窗口（默认 300000）。
 */
export function createRecommendedCatalogModelEntry(options?: {
  slug?: string;
  provider?: string;
  displayName?: string;
  description?: string;
  contextWindow?: number;
}): Record<string, unknown> {
  return createCodexDefaultCatalogModel({
    slug: options?.slug?.trim() || DEFAULT_CODEX_MODEL_SLUG,
    provider: options?.provider?.trim() || DEFAULT_CODEX_PROVIDER_ID,
    displayName: options?.displayName?.trim(),
    description: options?.description?.trim(),
    contextWindow: options?.contextWindow,
  });
}

export function createRecommendedCodexConfigToml(options?: {
  providerId?: string;
  modelSlug?: string;
  catalogFilename?: string;
}): string {
  const providerId = options?.providerId?.trim() || DEFAULT_CODEX_PROVIDER_ID;
  const modelSlug = options?.modelSlug?.trim() || DEFAULT_CODEX_MODEL_SLUG;
  const catalogFilename = options?.catalogFilename?.trim() || DEFAULT_CODEX_CATALOG_FILENAME;
  return [
    `model_provider = ${JSON.stringify(providerId)}`,
    `model = ${JSON.stringify(modelSlug)}`,
    `model_catalog_json = ${JSON.stringify(catalogFilename)}`,
    'model_reasoning_effort = "high"',
    'approval_policy = "on-request"',
    'sandbox_mode = "workspace-write"',
    "",
    `[model_providers.${providerId}]`,
    'name = "OpenAI Compatible"',
    'base_url = "https://api.openai.com/v1"',
    'wire_api = "responses"',
    "requires_openai_auth = false",
    "",
  ].join("\n");
}

export function createRecommendedCatalogContent(options?: {
  slug?: string;
  provider?: string;
}): string {
  return `${JSON.stringify({ models: [createRecommendedCatalogModelEntry(options)] }, null, 2)}\n`;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function writeIfMissing(path: string, content: string): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, content, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST") return false;
    throw error;
  }
}

export { writeIfMissing as writeFileIfMissing };

export function resolveCodexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveCodexHomeDir(env), "config.toml");
}

export interface CodexConfigFileFacts {
  exists: boolean;
  parseable: boolean;
  catalogKey: string | null;
  provider: string | null;
  model: string | null;
}

/**
 * 同步读取 config.toml 顶层事实。aftercare 快照必须在原生写入落盘前完成，
 * 异步读取会和写入竞态，把「本次写入创建的文件」误判为「写入前已存在」。
 * 解析失败不猜测：parseable=false 时所有键事实为 null，aftercare 跳过动作。
 */
export function readCodexConfigFileFactsSync(configPath: string): CodexConfigFileFacts {
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { exists: false, parseable: false, catalogKey: null, provider: null, model: null };
    }
    return { exists: true, parseable: false, catalogKey: null, provider: null, model: null };
  }
  let parsed: Record<string, unknown>;
  try {
    const table = parseToml(raw);
    if (!table || typeof table !== "object" || Array.isArray(table)) {
      return { exists: true, parseable: false, catalogKey: null, provider: null, model: null };
    }
    parsed = table as Record<string, unknown>;
  } catch {
    return { exists: true, parseable: false, catalogKey: null, provider: null, model: null };
  }
  const readKey = (key: string): string | null =>
    typeof parsed[key] === "string" && (parsed[key] as string).trim()
      ? (parsed[key] as string).trim()
      : null;
  return {
    exists: true,
    parseable: true,
    catalogKey: readKey("model_catalog_json"),
    provider: readKey("model_provider"),
    model: readKey("model"),
  };
}

function resolveCatalogPathFromConfig(codexHome: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homedir(), trimmed.slice(2));
  }
  return isAbsolute(trimmed) ? trimmed : resolve(codexHome, trimmed);
}

/**
 * 在拉起 `codex app-server` 前幂等补齐缺失的 `config.toml` 与模型目录文件。
 * 已有文件绝不覆盖。
 */
export async function ensureDefaultCodexConfigFiles(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  codexHome: string;
  configPath: string;
  catalogPath: string | null;
  createdConfig: boolean;
  createdCatalog: boolean;
}> {
  const codexHome = resolveCodexHomeDir(env);
  await mkdir(codexHome, { recursive: true });
  const configPath = join(codexHome, "config.toml");

  if (!(await fileExists(configPath))) {
    const catalogPath = join(codexHome, DEFAULT_CODEX_CATALOG_FILENAME);
    const catalogContent = createRecommendedCatalogContent();
    // 先落盘模型目录，再创建引用它的 config.toml，避免并发启动的 codex 读到悬空引用。
    const createdCatalog = await writeIfMissing(catalogPath, catalogContent);
    const createdConfig = await writeIfMissing(
      configPath,
      createRecommendedCodexConfigToml(),
    );
    return {
      codexHome,
      configPath,
      catalogPath,
      createdConfig,
      createdCatalog,
    };
  }

  // config.toml 已存在：不修改用户配置；若显式配置了 model_catalog_json 但目录文件缺失，则自动补齐。
  let rawConfig: string;
  try {
    rawConfig = await readFile(configPath, "utf8");
  } catch {
    return {
      codexHome,
      configPath,
      catalogPath: null,
      createdConfig: false,
      createdCatalog: false,
    };
  }

  let parsed: Record<string, unknown>;
  try {
    const table = parseToml(rawConfig);
    if (!table || typeof table !== "object" || Array.isArray(table)) {
      return {
        codexHome,
        configPath,
        catalogPath: null,
        createdConfig: false,
        createdCatalog: false,
      };
    }
    parsed = table as Record<string, unknown>;
  } catch {
    // 用户手编了语法错误的 TOML 时不静默吞掉或覆写，交由后续 codex 原生报错诊断。
    return {
      codexHome,
      configPath,
      catalogPath: null,
      createdConfig: false,
      createdCatalog: false,
    };
  }

  const rawCatalogPath =
    typeof parsed["model_catalog_json"] === "string" && parsed["model_catalog_json"].trim()
      ? parsed["model_catalog_json"].trim()
      : null;
  const provider =
    typeof parsed["model_provider"] === "string" && parsed["model_provider"].trim()
      ? parsed["model_provider"].trim()
      : DEFAULT_CODEX_PROVIDER_ID;
  const slug =
    typeof parsed["model"] === "string" && parsed["model"].trim()
      ? parsed["model"].trim()
      : DEFAULT_CODEX_MODEL_SLUG;
  if (!rawCatalogPath) {
    // 修复原因：缺 model_catalog_json 时过去直接返回 null，GUI 进入「未配置」死胡同。
    // 这里按参考模板以 wx 播种目录文件；配置键由 ensureDefaultCatalogKey 经原生
    // config/batchWrite 补齐（此处不手写 TOML，也不覆盖用户已有内容）。
    const catalogPath = join(codexHome, DEFAULT_CODEX_CATALOG_FILENAME);
    const createdCatalog = await writeIfMissing(
      catalogPath,
      createRecommendedCatalogContent({ slug, provider }),
    );
    return {
      codexHome,
      configPath,
      catalogPath,
      createdConfig: false,
      createdCatalog,
    };
  }

  const catalogPath = resolveCatalogPathFromConfig(codexHome, rawCatalogPath);
  if (await fileExists(catalogPath)) {
    return {
      codexHome,
      configPath,
      catalogPath,
      createdConfig: false,
      createdCatalog: false,
    };
  }

  const catalogContent = createRecommendedCatalogContent({ slug, provider });
  const createdCatalog = await writeIfMissing(catalogPath, catalogContent);
  return {
    codexHome,
    configPath,
    catalogPath,
    createdConfig: false,
    createdCatalog,
  };
}
