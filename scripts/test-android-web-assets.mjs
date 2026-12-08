import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { stageAndroidWebAssetsFromDist } from "./stage-android-web-assets.mjs";

test("Android 安装仅在已知 pnpm 临时路径 rename 错误时重试一次", async () => {
  const workflow = parse(
    await readFile(new URL("../.github/workflows/android-app.yml", import.meta.url), "utf8"),
  );
  const install = workflow.jobs.build.steps.find((step) =>
    step.run?.includes("pnpm install --frozen-lockfile"),
  );
  assert.ok(install);
  const workDir = await mkdtemp(join(tmpdir(), "codez-android-pnpm-test-"));
  try {
    const fakePnpm = `
pnpm() {
  test "$*" = "install --frozen-lockfile" || return 99
  echo "__pnpm_install__"
  if test -f "$CODEZ_TEST_INSTALL_MARKER"; then
    return "$CODEZ_TEST_INSTALL_SECOND"
  fi
  touch "$CODEZ_TEST_INSTALL_MARKER"
  case "$CODEZ_TEST_INSTALL_FIRST" in
    ok) return 0 ;;
    rename) echo "ERR_PNPM_ENOENT rename 'node_modules/_tmp_1' -> 'node_modules/esbuild'" >&2; return 1 ;;
    lockfile) echo "ERR_PNPM_OUTDATED_LOCKFILE" >&2; return 7 ;;
  esac
}
`;
    for (const [first, second, calls, exitCode] of [
      ["ok", 42, 1, 0],
      ["rename", 0, 2, 0],
      ["rename", 42, 2, 42],
      ["lockfile", 0, 1, 7],
    ]) {
      const result = spawnSync("bash", ["-c", `${fakePnpm}\n${install.run}`], {
        encoding: "utf8",
        env: {
          ...process.env,
          CODEZ_TEST_INSTALL_FIRST: first,
          CODEZ_TEST_INSTALL_SECOND: String(second),
          CODEZ_TEST_INSTALL_MARKER: join(workDir, `${first}-${second}`),
        },
      });
      assert.ifError(result.error);
      assert.equal(result.status, exitCode, `${first}: ${result.stdout} ${result.stderr}`);
      assert.equal(result.stdout.match(/^__pnpm_install__$/gm)?.length, calls);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("stageAndroidWebAssetsFromDist 拷贝 Web 远控构建产物到 Android assets 并排除 .map 文件", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "codez-android-assets-test-"));
  try {
    const distDir = join(workDir, "dist");
    const assetsDir = join(workDir, "android-assets/remote/v4");
    await mkdir(join(distDir, "assets"), { recursive: true });
    await writeFile(
      join(distDir, "index.html"),
      '<!doctype html><script type="module" src="/Codez/remote/v4/assets/index.js"></script>',
      "utf8",
    );
    await writeFile(join(distDir, "assets/index.js"), "console.log('android');", "utf8");
    await writeFile(join(distDir, "assets/index.js.map"), "{}", "utf8");

    await stageAndroidWebAssetsFromDist({ distDir, assetsDir });

    const stagedHtml = await readFile(join(assetsDir, "index.html"), "utf8");
    assert.ok(stagedHtml.includes("/Codez/remote/v4/assets/index.js"));
    assert.ok((await stat(join(assetsDir, "assets/index.js"))).isFile());
    await assert.rejects(stat(join(assetsDir, "assets/index.js.map")));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
