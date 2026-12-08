import { createCanonicalCuaHelperInstaller } from "../cuaHelperInstaller.js";
import type { CuaHelperInstallerFactory } from "./contract.js";

export const cuaHelperInstallationExample: CuaHelperInstallerFactory =
  createCanonicalCuaHelperInstaller;
