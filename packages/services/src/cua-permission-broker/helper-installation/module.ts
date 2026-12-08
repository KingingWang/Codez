export const cuaHelperInstallationModule = {
  id: "cua-helper-installation",
  requires: ["codez-cua"],
  provides: ["cua-helper-installation"],
  publicEntrypoints: ["contract.ts", "../cuaHelperInstaller.ts"],
} as const;
