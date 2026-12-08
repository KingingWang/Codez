import { join } from "node:path";
import { app } from "electron";
import { HELPER_APP_NAME } from "@codez/codez-cua/broker/helperConstants";
import {
  createCanonicalCuaHelperInstaller,
  type CuaHelperInstaller,
  type CuaHelperInstallerOptions,
} from "@codez/services/node";

type InstallerFactory = (options: CuaHelperInstallerOptions) => CuaHelperInstaller;

export interface DesktopCuaHelperInstallerOptions extends Pick<
  CuaHelperInstallerOptions,
  "env" | "logger"
> {
  bundledHelperAppPath?: string;
  platform?: NodeJS.Platform | string;
  isPackaged?: boolean;
  resourcesPath?: string;
}

export function resolvePackagedCuaHelperAppPath(
  options: Pick<DesktopCuaHelperInstallerOptions, "platform" | "isPackaged" | "resourcesPath"> = {},
): string | undefined {
  const platform = options.platform ?? process.platform;
  const isPackaged = options.isPackaged ?? app.isPackaged;
  const resourcesPath =
    options.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const normalizedResourcesPath = resourcesPath?.trim();
  return platform === "darwin" && isPackaged && normalizedResourcesPath
    ? join(normalizedResourcesPath, "cua-helper", HELPER_APP_NAME)
    : undefined;
}

export function createDesktopCuaHelperInstaller(
  options: DesktopCuaHelperInstallerOptions,
  // 上游拆出的 Main 工厂绕开了随包 ad-hoc Helper 的既有安装规则；保持与 Local Host 同入口。
  createInstaller: InstallerFactory = createCanonicalCuaHelperInstaller,
): CuaHelperInstaller {
  const bundledAppPath = options.bundledHelperAppPath ?? resolvePackagedCuaHelperAppPath(options);
  const env = { ...options.env };
  // The unsigned-local escape hatch belongs only to unpackaged development.
  // A signed app with a bundled Helper must be deterministic even when its
  // LaunchServices environment was polluted by an earlier dev session.
  if (bundledAppPath) {
    delete env.CODEZ_CUA_HELPER_ALLOW_UNSIGNED_LOCAL;
  }
  return createInstaller({
    env,
    logger: options.logger,
    bundledAppPath,
  });
}
