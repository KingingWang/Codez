#!/usr/bin/env node

import process from "node:process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveNativeSearchReleasePlan } from "../../../scripts/native-search-tools-config.mjs";
import { runCommand } from "../../../scripts/spawn-command.mjs";
import { getTargetPlatform } from "./target-platform.mjs";
import { prepareCodexRuntime } from "./prepare-codex-runtime.mjs";
import { resolveDesktopRuntime } from "./desktop-product-identity.mjs";
import { ensureCodexRemoteAssets } from "../../../scripts/codex-runtime-remote-assets.mjs";
import { publishCodexBuildSelection } from "../../../scripts/codex-runtime.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
// 用裸 `pnpm`：runCommand 在 Windows 上对它开 shell，由 cmd.exe 解析 .cmd shim 或独立 pnpm.exe。
const pnpmCommand = "pnpm";
const target = getTargetPlatform();
const isCodexBuild = resolveDesktopRuntime() === "codex";
const nativeSearchReleasePlan = resolveNativeSearchReleasePlan({
  platform: target.os,
  arch: target.arch,
});
// Windows Chrome 导入入口未启用，默认构建继续编译 helper 会增加 CI 时间和发布签名面。
// 保留显式开关，后续恢复入口时仍可复用既有原生实现和供应链校验。
const shouldPrepareWindowsBrowserImportHelper =
  target.os === "win32" && process.env.CODEZ_ENABLE_WINDOWS_BROWSER_IMPORT === "1";
// CUA 权限浮窗的吸附数据源。仅 macOS；缺 swiftc 时脚本内部自行降级为跳过（浮窗 fail-open
// 到屏幕底部，仍可用），所以无条件挂在 darwin 上不会让构建变脆。
const shouldPrepareMacosWindowBounds = target.os === "darwin";

// 本机桌面包内置 agent 的 JS bundle（prepare:agent-bundle），运行时由 app 的 Electron Node runtime 执行。
// 远端跨平台原生二进制仍由上面的 prepare:remote-assets 提供。
// native-search 由 prepare-native-search-tools.mjs 统一准备：内网依赖源已配置时下载固定摘要的归档，
// 未配置时解包仓库内置的同名归档，两种情况都不需要额外开关。
const localRuntimeScripts = [
  // Codex 发行包不内置 Codez Agent bundle，运行时改由 codex-remote/runtime/codex 提供。
  ...(!isCodexBuild ? ["prepare:agent-bundle"] : []),
  ...(target.os === "win32" ? ["prepare:windows-runtime-host"] : []),
  // fork 不再准备上游的 Windows Computer Use Helper：该 Helper 由上游闭源 producer 提供，
  // 开源树里 isRealComputerUseProducerInstalled 恒为 false；Codez 的计算机控制走自研
  // packages/codez-cua（根 prepare 的 build:cua），因此这条分支在 fork 里是死代码。
  ...(nativeSearchReleasePlan.enabled ? ["prepare:native-search"] : []),
  ...(shouldPrepareWindowsBrowserImportHelper ? ["prepare:browser-import-helper"] : []),
  // 预装工具的 Windows 入口都由这个 shim 提供；缺失时入口无法写入。
  ...(target.os === "win32" ? ["prepare:preinstalled-entry-shim"] : []),
  ...(shouldPrepareMacosWindowBounds ? ["prepare:macos-window-bounds"] : []),
];

function runTimedPnpmScript(scriptName) {
  const startMs = Date.now();
  console.log(`[ci][timer] prepare-runtime-assets:${scriptName} start`);
  try {
    runCommand(pnpmCommand, [scriptName], {
      cwd: desktopRoot,
      env: process.env,
    });
  } finally {
    console.log(
      `[ci][timer] prepare-runtime-assets:${scriptName} end duration_ms=${Date.now() - startMs}`,
    );
  }
}

const shouldSkipRemoteAssets = process.env.CODEZ_SKIP_REMOTE_ASSETS === "1";

if (isCodexBuild) {
  const directory = await prepareCodexRuntime();
  await ensureCodexRemoteAssets({ bridgePath: resolve(directory, "bridge.cjs") });
  await publishCodexBuildSelection({ directory });
  console.log(
    "[prepare:runtime-assets] verified four-target Codex remote components; SSH/WSL end-to-end validation is tracked separately from build readiness",
  );
} else if (!shouldSkipRemoteAssets) {
  runTimedPnpmScript("prepare:remote-assets");
} else {
  // Windows build job 的桌面安装包不依赖 mock-cdn remote 资产。
  // 之前这里无条件执行 prepare:remote-assets，会在同一个 job 里串行下载/打包跨平台资源，
  // 导致 CI 时间被白白拉长并逼近 1 小时上限。增加显式开关，只在需要时才准备 remote 资产。
  console.log("[prepare:runtime-assets] skip prepare:remote-assets (CODEZ_SKIP_REMOTE_ASSETS=1)");
}

for (const scriptName of localRuntimeScripts) {
  runTimedPnpmScript(scriptName);
}
