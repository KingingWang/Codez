import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { withPinnedNodePath } from "./mise-toolchain-env.mjs";
import { quoteArgsForWindowsShell } from "./spawn-command.mjs";
import { resolveDesktopRuntime } from "../packages/desktop/scripts/desktop-product-identity.mjs";
import { prepareCodexRuntime } from "../packages/desktop/scripts/prepare-codex-runtime.mjs";

process.env.CODEZ_DESKTOP_RUNTIME = resolveDesktopRuntime();

const requestedEnv = process.argv[2]?.trim().toLowerCase();
const agentBytecode = process.argv.slice(3).includes("--agent-bytecode");
if (requestedEnv !== "test" && requestedEnv !== "production") {
  console.error("Usage: node scripts/dev-desktop-env.mjs <test|production> [--agent-bytecode]");
  process.exit(1);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 修复原因：Windows 上写死 `pnpm.cmd` 时，只装了独立 pnpm.exe（没有 .cmd shim，如部分 nvm 发行版）
// 的机器会报“pnpm.cmd 不是内部或外部命令”，dev:desktop 直接退出码 1。run() 在 Windows 上
// 已经 shell:true，cmd.exe 会按 PATHEXT 解析裸 `pnpm`，.exe 和 .cmd 两种安装都能找到。
const pnpmCommand = "pnpm";

function run(command, args) {
  return new Promise((resolveRun, rejectRun) => {
    // Windows 下 shell:true 只按空格拼接参数；仓库路径含空格（如 E:\Z Code\...）时
    // node <script> 的脚本路径会被 cmd 截断成 E:\Z 并报 Cannot find module，因此先补引号。
    const spawnArgs = process.platform === "win32" ? quoteArgsForWindowsShell(args) : args;
    const child = spawn(command, spawnArgs, {
      cwd: repoRoot,
      env: withPinnedNodePath(
        {
          ...process.env,
          CODEZ_ENV: requestedEnv,
          CODEZ_DESKTOP_AGENT_BYTECODE: agentBytecode ? "1" : "0",
        },
        process.execPath,
      ),
      stdio: "inherit",
      // Windows 上由 cmd.exe 按 PATHEXT 解析 pnpm（.cmd shim 或独立 .exe）；Node 不经 shell 起不了 .cmd
      shell: process.platform === "win32",
    });

    child.on("error", rejectRun);
    child.on("exit", (code, signal) => {
      if (code === 0) {
        resolveRun();
        return;
      }
      rejectRun(
        new Error(
          signal
            ? `${command} exited with signal ${signal}`
            : `${command} exited with code ${code ?? "unknown"}`,
        ),
      );
    });
  });
}

try {
  // The public dev scripts delegate here instead of invoking the package's
  // `dev` lifecycle directly, so pnpm will not run `pre-dev` automatically.
  // Preserve its runtime-asset preparation and stale `out` cleanup explicitly
  // before rebuilding bundles or starting Electron.
  await run(pnpmCommand, ["--filter", "@codez/desktop", "pre-dev"]);
  // On Windows, use "node" (resolved via PATHEXT) to avoid "C:\Program Files\..." space issues
  if (process.env.CODEZ_DESKTOP_RUNTIME === "codex") {
    if (agentBytecode)
      throw new Error("--agent-bytecode is only supported with CODEZ_DESKTOP_RUNTIME=legacy");
    const directory = await prepareCodexRuntime();
    process.env.CODEZ_CODEX_COMMAND = resolve(
      directory,
      "bin",
      process.platform === "win32" ? "codex.exe" : "codex",
    );
    process.env.CODEZ_CODEX_BRIDGE_PATH = resolve(
      repoRoot,
      "packages/codex-bridge/dist/bridge.cjs",
    );
  } else {
    await run(process.platform === "win32" ? "node" : process.execPath, [
      resolve(repoRoot, "scripts/build-desktop-agent-cli.mjs"),
    ]);
  }
  if (agentBytecode && process.env.CODEZ_DESKTOP_RUNTIME === "legacy") {
    await run(process.platform === "win32" ? "node" : process.execPath, [
      resolve(repoRoot, "scripts/build-desktop-agent-bytecode.mjs"),
    ]);
  }
  await run(pnpmCommand, ["--filter", "@codez/desktop", "dev:runtime"]);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
