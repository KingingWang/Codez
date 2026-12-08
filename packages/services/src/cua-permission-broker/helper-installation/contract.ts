import type { CuaHelperInstaller, CuaHelperInstallerOptions } from "@codez/codez-cua/broker/server";

export type CuaHelperInstallerFactory = (options: CuaHelperInstallerOptions) => CuaHelperInstaller;
export type CuaPermissionUnavailableErrorKind =
  | "helper_launch_blocked"
  | "helper_quarantine_present";
