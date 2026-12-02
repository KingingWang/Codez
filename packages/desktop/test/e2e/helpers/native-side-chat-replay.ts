import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const CASE_NAME = "conversation-session-side-chat-creation-performance.test.ts";

/** 只为 Native 辅助对话候选播种配置；普通/legacy 用例不受影响。 */
export async function prepareNativeSideChatReplay(options: {
  specs: readonly string[];
  homeDir: string;
  baseUrl: string;
  environment: Readonly<Record<string, string | undefined>>;
}): Promise<string | null> {
  const { specs, homeDir, baseUrl, environment } = options;
  if (
    environment.CODEZ_DESKTOP_RUNTIME !== "codex" ||
    !specs.some((spec) => spec.replaceAll("\\", "/").endsWith(`/${CASE_NAME}`))
  ) {
    return null;
  }
  if (
    !isAbsolute(homeDir) ||
    !(basename(homeDir) === ".e2e-home" || basename(homeDir).startsWith(".e2e-home-"))
  ) {
    throw new Error("Native replay requires an isolated E2E home");
  }
  const endpoint = new URL(baseUrl);
  if (
    endpoint.protocol !== "http:" ||
    endpoint.hostname !== "127.0.0.1" ||
    !endpoint.port ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !["/", "/v1", "/v1/"].includes(endpoint.pathname)
  ) {
    throw new Error("Native replay requires this run's loopback endpoint");
  }
  endpoint.pathname = "/v1";
  const codexHome = join(homeDir, ".codex");
  if (environment.CODEX_HOME?.trim() && resolve(environment.CODEX_HOME) !== codexHome) {
    throw new Error("Inherited CODEX_HOME must not override the isolated Native fixture");
  }
  await mkdir(homeDir, { recursive: true });
  if ((await lstat(homeDir)).isSymbolicLink()) {
    throw new Error("Native replay home must not be a symlink");
  }
  await mkdir(codexHome, { recursive: true });
  const withinHome = relative(await realpath(homeDir), await realpath(codexHome));
  if (isAbsolute(withinHome) || withinHome === ".." || withinHome.startsWith(`..${sep}`)) {
    throw new Error("Native replay .codex directory resolves outside the isolated home");
  }
  if ((await lstat(codexHome)).isSymbolicLink()) {
    throw new Error("Native replay .codex directory must not be a symlink");
  }
  const configPath = join(codexHome, "config.toml");
  const existing = await lstat(configPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing?.isSymbolicLink()) {
    throw new Error("Native replay config must not be a symlink");
  }
  // 修复原因：旧 Provider helper 不写 Native base_url，不能把回放用例送到产品默认 OpenAI。
  // 在 Host 启动前，只向隔离 HOME 写入无真实凭据的本轮 loopback 配置。
  await writeFile(
    configPath,
    [
      'model_provider = "side_chat_e2e"',
      'model = "gpt-5.2"',
      "[model_providers.side_chat_e2e]",
      'name = "Side-chat isolated replay"',
      `base_url = "${endpoint.href}"`,
      'wire_api = "responses"',
      "requires_openai_auth = false",
      "[analytics]",
      "enabled = false",
      "",
    ].join("\n"),
  );
  return configPath;
}

/** 冷 HOME 先串行安装 Native 内置技能，再交给多个真实 workspace Host。 */
export async function warmNativeSideChatReplay(
  options: {
    configPath: string;
    executable: string;
    environment: Readonly<Record<string, string | undefined>>;
  },
  spawnNative: typeof spawn = spawn,
): Promise<void> {
  const { configPath, executable, environment } = options;
  if (!isAbsolute(executable)) throw new Error("Native replay requires an absolute executable");
  const codexHome = resolve(configPath, "..");
  const homeDir = resolve(codexHome, "..");
  const child = spawnNative(executable, ["app-server", "--listen", "stdio://"], {
    cwd: homeDir,
    env: { PATH: environment.PATH, HOME: homeDir, CODEX_HOME: codexHome },
    stdio: "pipe",
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout! });
  let pending: { id: number; accept: () => void; reject: (error: Error) => void } | undefined;
  let stopping = false;
  const exited = new Promise<void>((done) => {
    child.once("exit", () => {
      if (!stopping) pending?.reject(new Error("Native replay warmup exited before readiness"));
      done();
    });
    child.once("error", (error) => {
      pending?.reject(error);
      done();
    });
  });
  child.stdin!.on("error", (error: Error) => pending?.reject(error));
  child.stderr!.resume();
  lines.on("line", (line) => {
    try {
      const frame = JSON.parse(line) as { id?: number; error?: unknown };
      if (frame.id !== pending?.id) return;
      if (frame.error)
        pending?.reject(new Error(`Native replay warmup request ${frame.id} failed`));
      else pending?.accept();
    } catch {
      pending?.reject(new Error("Native replay warmup returned invalid JSON"));
    }
  });
  const request = (id: number, method: string, params: unknown) =>
    new Promise<void>((accept, reject) => {
      const timer = setTimeout(() => reject(new Error(`Native replay ${method} timed out`)), 30000);
      pending = {
        id,
        accept: () => {
          clearTimeout(timer);
          accept();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(new Error(`Native replay ${method} failed`, { cause: error }));
        },
      };
      child.stdin!.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  try {
    // 原因：并发首次启动会互删 .system（Native ENOTEMPTY）；握手与技能读取完成才启动 Host。
    await request(1, "initialize", {
      clientInfo: { name: "side_chat_e2e_warmup", version: "1" },
      capabilities: { experimentalApi: true },
    });
    child.stdin!.write(`${JSON.stringify({ method: "initialized" })}\n`);
    await request(2, "skills/list", { cwds: [homeDir] });
  } finally {
    stopping = true;
    child.stdin!.end();
    child.kill("SIGTERM");
    const forceExit = setTimeout(() => child.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(forceExit);
    lines.close();
  }
}
