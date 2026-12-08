import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import appPackage from "../package.json" with { type: "json" };
import { resolveCodexUpdaterAssetPlan } from "./codex-runtime-artifacts.mjs";
import {
  createCodexRemoteIndex,
  remoteComponentAssetName,
  remoteManifestAssetName,
  verifyCodexRemoteIndex,
} from "./codex-runtime-remote-index.mjs";
import {
  collectReleaseAssets,
  publishCodexRelease,
  releaseIdentity,
} from "./codex-runtime-release.mjs";

const sha = "a".repeat(40);
const { version } = appPackage;
const env = {
  GITHUB_REPOSITORY: "KingingWang/Codez",
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "12345",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "push",
};
const platforms = { darwin: "mac", linux: "linux", win32: "win" };
// 每个目标的完整 release 资产集：安装包 + 差分 blockmap + per-arch channel yml，
// 与 scripts/codex-runtime-artifacts.mjs 写出的校验清单一一对应。
const targetAssetNames = (os, arch) => {
  const plan = resolveCodexUpdaterAssetPlan(os, arch);
  return [
    ...plan.installers.map((ext) => `Codez-${version}-${platforms[os]}-${arch}-unsigned${ext}`),
    ...plan.blockmapped.map(
      (ext) => `Codez-${version}-${platforms[os]}-${arch}-unsigned${ext}.blockmap`,
    ),
    plan.channelYml,
  ];
};
const allAssetNames = Object.keys(platforms).flatMap((os) =>
  ["x64", "arm64"].flatMap((arch) => targetAssetNames(os, arch)),
);
const remoteTargets = ["darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"];
const sourceServerTargets = remoteTargets;
const remoteMounts = (target) => ({
  "server-bundle": "server",
  "node-runtime": `node/${target}`,
  "node-pty": `node-pty/${target}`,
  "codex-native": "codex",
  "codex-bridge": "codex-bridge",
  ...(target.startsWith("darwin-")
    ? { ripgrep: `tools/${target}/ripgrep` }
    : Object.fromEntries(["bfs", "ripgrep", "ugrep"].map((id) => [id, `tools/${target}/${id}`]))),
});
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isCreate = (args) =>
  args[0] === "api" && args[2] === "POST" && String(args[3]).endsWith("/releases");
const isList = (args) => args[0] === "api" && String(args[1]).endsWith("/releases?per_page=100");

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "codex-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const os of Object.keys(platforms))
    for (const arch of ["x64", "arm64"]) {
      const dir = join(root, `codez-${os}-${arch}-unsigned`);
      await mkdir(dir);
      const lines = [];
      for (const name of targetAssetNames(os, arch)) {
        await writeFile(join(dir, name), name);
        lines.push(`${digest(name)}  ${name}`);
      }
      await writeFile(join(dir, `SHA256SUMS-${os}-${arch}.txt`), `${lines.join("\n")}\n`);
    }
  const remoteRoot = join(root, "codex-remote-assets");
  await mkdir(join(remoteRoot, "releases", version), { recursive: true });
  for (const target of remoteTargets) {
    const components = [];
    for (const [id, mount] of Object.entries(remoteMounts(target))) {
      const bytes = `component ${target}/${id}`;
      const checksum = digest(bytes);
      const artifactPath = `components/${target}/${id}/${checksum}.tar.gz`;
      await mkdir(join(remoteRoot, "components", target, id), { recursive: true });
      await writeFile(join(remoteRoot, artifactPath), bytes);
      components.push({ id, version: "fixture", sha256: checksum, artifactPath, mount });
    }
    await writeFile(
      join(remoteRoot, "releases", version, `manifest-${target}.json`),
      JSON.stringify({
        schemaVersion: 1,
        appVersion: version,
        platformArch: target,
        components,
      }),
    );
    await writeFile(
      join(remoteRoot, "releases", version, `runtime-${target}.json`),
      JSON.stringify({
        files: Object.fromEntries(
          [
            "bin/codex",
            "bin/codex-code-mode-host",
            "codex-package.json",
            "codex-path/rg",
            "bridge.cjs",
            "distribution.json",
          ].map((file) => [`codex/${file}`, digest(file)]),
        ),
      }),
    );
  }
  await createCodexRemoteIndex({ root: remoteRoot, version, env });
  const sourceServerReleaseDir = join(root, "source-server-release");
  await mkdir(sourceServerReleaseDir, { recursive: true });
  const sourceServerArchives = sourceServerTargets.map((target) => {
    const bytes = `source server ${target}`;
    const fileName = `codez-server-${target}.tar.gz`;
    return {
      target,
      version,
      fileName,
      sha256: digest(bytes),
      sizeBytes: bytes.length,
      urls: [fileName],
      bytes,
    };
  });
  for (const archive of sourceServerArchives) {
    await writeFile(join(sourceServerReleaseDir, archive.fileName), archive.bytes);
  }
  await writeFile(
    join(sourceServerReleaseDir, "source-server-release.json"),
    `${JSON.stringify({ schemaVersion: 1, version, archives: sourceServerArchives }, null, 2)}\n`,
  );
  for (const os of Object.keys(platforms))
    for (const arch of ["x64", "arm64"])
      await copyFile(
        join(remoteRoot, "index.json"),
        join(root, `codez-${os}-${arch}-unsigned`, `codex-remote-index-${os}-${arch}.json`),
      );
  return root;
}

function fakeGithub({
  existing,
  failUpload = false,
  mainSha = sha,
  hideCreated = false,
  flakyUploads = 0,
} = {}) {
  const state = {
    release: existing ? { id: 123, tag_name: releaseIdentity(env).tag, ...existing } : undefined,
    calls: [],
    created: false,
    uploadAttempts: 0,
  };
  const run = async (args) => {
    state.calls.push(args);
    if (args[0] === "api" && args[1].includes("/releases/tags/")) {
      if (!state.release || state.release.draft) throw new Error("HTTP 404: Not Found");
      return JSON.stringify(state.release);
    }
    if (isList(args)) {
      assert.ok(args.includes("--paginate") && args.includes("--slurp"));
      // 复现真实故障：刚创建的草稿在分页列表里短暂不可见。
      const hidden = hideCreated && state.created;
      return JSON.stringify([
        [{ id: 99, tag_name: "unrelated", draft: true }],
        state.release && !hidden ? [state.release] : [],
      ]);
    }
    if (args[0] === "api" && args[1].endsWith("/releases/123"))
      return JSON.stringify(state.release);
    if (args[0] === "api" && args[1].endsWith("/commits/main"))
      return JSON.stringify({ sha: mainSha });
    if (isCreate(args)) {
      const fields = {};
      for (let index = 4; index < args.length; index += 2) {
        const separator = args[index + 1].indexOf("=");
        fields[args[index + 1].slice(0, separator)] = args[index + 1].slice(separator + 1);
      }
      assert.equal(fields.tag_name, releaseIdentity(env).tag);
      state.release = {
        id: 123,
        tag_name: fields.tag_name,
        draft: fields.draft === "true",
        prerelease: fields.prerelease === "true",
        target_commitish: fields.target_commitish,
        assets: [],
      };
      state.created = true;
      return JSON.stringify(state.release);
    }
    if (args[1] === "upload") {
      state.uploadAttempts += 1;
      if (failUpload) throw new Error("upload failed");
      // 模拟 CDN 连接重置：前若干次上传失败，之后 --clobber 重传必须成功。
      if (state.uploadAttempts <= flakyUploads) throw new Error("unexpected EOF");
      const file = args[3];
      const bytes = await readFile(file);
      const name = file.split(/[\\/]/).at(-1);
      state.release.assets = state.release.assets.filter((asset) => asset.name !== name);
      state.release.assets.push({
        name,
        size: bytes.length,
        digest: `sha256:${digest(bytes)}`,
        state: "uploaded",
      });
      return "uploaded";
    }
    if (args[1] === "edit") {
      state.release.draft = false;
      return "published";
    }
    throw new Error(`Unexpected gh args: ${JSON.stringify(args)}`);
  };
  return { state, run };
}

test("release identity rejects PRs, foreign repositories and non-main pushes", () => {
  assert.equal(releaseIdentity(env).tag, `codez-build-12345-${sha.slice(0, 12)}`);
  assert.equal(
    releaseIdentity({ ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }).prerelease,
    false,
  );
  // 非 main 只能由手动 dispatch 发布，且必须继续标成 prerelease。
  assert.equal(
    releaseIdentity({
      ...env,
      GITHUB_REF: "refs/heads/feature",
      GITHUB_EVENT_NAME: "workflow_dispatch",
    }).prerelease,
    true,
  );
  for (const override of [
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REPOSITORY: "zai-org/ZCode" },
    { GITHUB_SHA: "main" },
    { GITHUB_RUN_ID: "../bad" },
    // 侧分支/tag 的 push 不再自动发布：它们会占据 release 列表最新一条，手动下载
    // 安装包时极易装错构建（曾因此误判会话内容丢失的修复没有生效）。
    { GITHUB_REF: "refs/heads/feature" },
    { GITHUB_REF: "refs/tags/codez-build-1-aaaaaaaaaaaa" },
  ])
    assert.throws(() => releaseIdentity({ ...env, ...override }));
});
test("all six installers and four remote targets yield one exact release asset set", async (t) => {
  const assets = await collectReleaseAssets(await fixture(t));
  // mac: dmg+zip+2 blockmap+yml(5) ×2 arch；win: exe+blockmap+yml(3) ×2；linux: AppImage+deb+yml(3) ×2（AppImage 无 blockmap）。
  assert.equal(assets.length, 59);
  assert.deepEqual(
    assets.map((asset) => asset.name).sort(),
    [
      ...allAssetNames,
      ...remoteTargets.flatMap((target) => [
        remoteManifestAssetName(target),
        ...Object.keys(remoteMounts(target)).map((id) =>
          remoteComponentAssetName(target, id, digest(`component ${target}/${id}`)),
        ),
      ]),
      "source-server-release.json",
      ...sourceServerTargets.map((target) => `codez-server-${target}.tar.gz`),
    ].sort(),
  );
  // per-arch channel yml 的精确命名契约（含 linux arm64 的 -linux-arm64 双后缀）。
  for (const yml of [
    "x64-latest-mac.yml",
    "arm64-latest-mac.yml",
    "x64-latest.yml",
    "arm64-latest.yml",
    "x64-latest-linux.yml",
    "arm64-latest-linux-arm64.yml",
  ])
    assert.ok(
      assets.some((asset) => asset.name === yml),
      yml,
    );
  assert.ok(assets.every((asset) => !asset.name.includes(" ")));
  // SHA256 清单仅用于发布前校验，不作为 Release 资产上传。
  assert.ok(!assets.some((item) => item.name.startsWith("SHA256SUMS")));
});

test("missing or foreign updater metadata is rejected before publication", async (t) => {
  for (const fault of ["missing-yml", "missing-blockmap", "foreign-yml", "duplicate-blockmap"]) {
    const root = await fixture(t);
    const dir = join(root, "codez-darwin-x64-unsigned");
    const manifest = join(dir, "SHA256SUMS-darwin-x64.txt");
    const lines = (await readFile(manifest, "utf8")).trim().split("\n");
    if (fault === "missing-yml") {
      await writeFile(manifest, `${lines.filter((line) => !line.endsWith(".yml")).join("\n")}\n`);
    } else if (fault === "missing-blockmap") {
      await writeFile(
        manifest,
        `${lines.filter((line) => !line.endsWith(".zip.blockmap")).join("\n")}\n`,
      );
    } else if (fault === "foreign-yml") {
      // electron-updater 只认 per-arch channel 名；latest-mac.yml 这类外来元数据必须 fail closed。
      const entry = lines.find((line) => line.endsWith(".yml"));
      lines[lines.indexOf(entry)] = `${digest("latest-mac.yml")}  latest-mac.yml`;
      await writeFile(join(dir, "latest-mac.yml"), "latest-mac.yml");
      await writeFile(manifest, `${lines.join("\n")}\n`);
    } else {
      const entry = lines.find((line) => line.endsWith(".dmg.blockmap"));
      lines[lines.indexOf(lines.find((line) => line.endsWith(".zip.blockmap")))] = entry;
      await writeFile(manifest, `${lines.join("\n")}\n`);
    }
    await assert.rejects(collectReleaseAssets(root), undefined, fault);
  }
});

test("missing targets, corrupt content and traversal checksums fail before publication", async (t) => {
  for (const fault of ["missing", "corrupt", "traversal"]) {
    const root = await fixture(t);
    const dir = join(root, "codez-win32-arm64-unsigned");
    if (fault === "missing") await rm(dir, { recursive: true });
    if (fault === "corrupt")
      await writeFile(join(dir, `Codez-${version}-win-arm64-unsigned.exe`), "corrupt");
    if (fault === "traversal")
      await writeFile(
        join(dir, "SHA256SUMS-win32-arm64.txt"),
        `${"a".repeat(64)}  ../escape.exe\n`,
      );
    await assert.rejects(collectReleaseAssets(root));
  }
});

test("publish verifies all uploads before making release public and main Latest", async (t) => {
  const github = fakeGithub();
  await publishCodexRelease({ directory: await fixture(t), env, run: github.run });
  assert.equal(github.state.release.draft, false);
  assert.equal(github.state.release.assets.length, 59);
  assert.ok(github.state.calls.find(isCreate).includes(`target_commitish=${sha}`));
  assert.ok(github.state.calls.at(-1).includes("--latest=true"));
  assert.ok(github.state.calls.some((args) => args[1].endsWith("/releases/123")));
});

test("created draft identity survives release-list read-after-write lag", async (t) => {
  const github = fakeGithub({ hideCreated: true });
  await publishCodexRelease({ directory: await fixture(t), env, run: github.run });
  assert.equal(github.state.release.draft, false);
  assert.equal(github.state.release.assets.length, 59);
  // 身份必须来自创建接口的返回体；创建后不能再依赖一次可能滞后的列表查询。
  assert.equal(github.state.calls.filter(isList).length, 1);
});

test("upload failure stays draft, rerun resumes, published rerun never overwrites", async (t) => {
  const root = await fixture(t);
  const failure = fakeGithub({ failUpload: true });
  await assert.rejects(
    publishCodexRelease({
      directory: root,
      env,
      run: failure.run,
      retryDelay: async () => {},
    }),
    /upload failed/,
  );
  // 有界重试用尽后才失败，且绝不能提前公开草稿。
  assert.equal(failure.state.uploadAttempts, 3);
  assert.equal(failure.state.release.draft, true);
  assert.ok(!failure.state.calls.some((args) => args[1] === "edit"));
  const retry = fakeGithub({ existing: failure.state.release });
  await publishCodexRelease({ directory: root, env, run: retry.run });
  const rerun = fakeGithub({ existing: retry.state.release });
  await publishCodexRelease({ directory: root, env, run: rerun.run });
  assert.ok(
    !rerun.state.calls.some((args) => isCreate(args) || ["upload", "edit"].includes(args[1])),
  );
});

test("transient upload resets are retried and still fully verified", async (t) => {
  const github = fakeGithub({ flakyUploads: 2 });
  await publishCodexRelease({
    directory: await fixture(t),
    env,
    run: github.run,
    retryDelay: async () => {},
  });
  assert.equal(github.state.release.draft, false);
  assert.equal(github.state.release.assets.length, 59);
  assert.equal(github.state.uploadAttempts, 61);
});

test("missing or damaged remote sidecar aborts before opening a public release", async (t) => {
  const root = await fixture(t);
  await rm(join(root, "codex-remote-assets", "index.json"));
  await assert.rejects(collectReleaseAssets(root));
});

test("every desktop target must include its packaged remote-index receipt", async (t) => {
  for (const os of Object.keys(platforms))
    for (const arch of ["x64", "arm64"]) {
      const root = await fixture(t);
      await rm(join(root, `codez-${os}-${arch}-unsigned`, `codex-remote-index-${os}-${arch}.json`));
      const github = fakeGithub();
      await assert.rejects(
        publishCodexRelease({ directory: root, env, run: github.run }),
        /codex-remote-index/,
      );
      assert.equal(github.state.calls.length, 0);
    }
});

test("a valid regenerated Windows index with the same release tag blocks publication", async (t) => {
  const root = await fixture(t);
  const rebuiltRoot = join(root, "windows-regenerated");
  await cp(join(root, "codex-remote-assets"), rebuiltRoot, { recursive: true });
  const manifestPath = join(rebuiltRoot, "releases", version, "manifest-linux-x64.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const component = manifest.components.find(({ id }) => id === "server-bundle");
  const bytes = "different Windows-built remote server";
  component.sha256 = digest(bytes);
  component.artifactPath = `components/linux-x64/server-bundle/${component.sha256}.tar.gz`;
  await writeFile(join(rebuiltRoot, component.artifactPath), bytes);
  await writeFile(manifestPath, JSON.stringify(manifest));
  await createCodexRemoteIndex({ root: rebuiltRoot, version, env });
  await verifyCodexRemoteIndex({ root: rebuiltRoot, version, env });
  await copyFile(
    join(rebuiltRoot, "index.json"),
    join(root, "codez-win32-x64-unsigned", "codex-remote-index-win32-x64.json"),
  );
  const github = fakeGithub();
  await assert.rejects(
    publishCodexRelease({ directory: root, env, run: github.run }),
    /packaged remote index mismatch: win32-x64/i,
  );
  assert.equal(github.state.calls.length, 0);
});

test("older main and dispatched feature results do not become Latest", async (t) => {
  // 侧分支 push 已在 releaseIdentity 层被拒绝，这里用 dispatch 复现非 main 的发布路径。
  for (const [ref, eventName] of [
    ["refs/heads/main", "push"],
    ["refs/heads/feature", "workflow_dispatch"],
  ]) {
    const github = fakeGithub({ mainSha: "b".repeat(40) });
    await publishCodexRelease({
      directory: await fixture(t),
      env: { ...env, GITHUB_REF: ref, GITHUB_EVENT_NAME: eventName },
      run: github.run,
    });
    assert.ok(github.state.calls.at(-1).includes("--latest=false"));
    if (ref.endsWith("feature")) assert.ok(github.state.calls.at(-1).includes("--prerelease=true"));
  }
});
test("foreign target or published incomplete release is never overwritten", async (t) => {
  for (const existing of [
    { draft: true, target_commitish: "wrong", assets: [] },
    { draft: false, target_commitish: sha, assets: [] },
  ]) {
    const github = fakeGithub({ existing });
    await assert.rejects(
      publishCodexRelease({ directory: await fixture(t), env, run: github.run }),
    );
    assert.ok(!github.state.calls.some((args) => ["upload", "edit"].includes(args[1])));
  }
});

test("duplicate installer manifest entries and public-name collisions fail closed", async (t) => {
  for (const kind of ["duplicate", "collision"]) {
    const root = await fixture(t);
    const dir = join(root, "codez-darwin-x64-unsigned");
    const manifest = join(dir, "SHA256SUMS-darwin-x64.txt");
    if (kind === "duplicate") {
      const first = (await readFile(manifest, "utf8")).split("\n")[0];
      await writeFile(manifest, `${first}\n${first}\n`);
    } else {
      // 更名后安装包名不再含空格；构造一个空格规范化后会撞上已存在文件的清单条目，
      // 验证 “Public asset name collision” 仍然 fail closed。
      const lines = (await readFile(manifest, "utf8")).split("\n");
      const original = lines[0].slice(66);
      const spaced = original.replace("-mac-", " -mac-");
      await rm(join(dir, original));
      await writeFile(join(dir, spaced), spaced);
      lines[0] = `${digest(spaced)}  ${spaced}`;
      await writeFile(manifest, `${lines.join("\n")}`);
      await writeFile(join(dir, spaced.replaceAll(" ", ".")), "conflict");
    }
    await assert.rejects(collectReleaseAssets(root));
  }
});

test("API authorization and uploaded-digest errors never publish", async (t) => {
  for (const kind of ["auth", "digest"]) {
    const github = fakeGithub();
    const run = async (args) => {
      if (kind === "auth") throw new Error("HTTP 403: Forbidden");
      const value = await github.run(args);
      if (
        args[0] === "api" &&
        args[1].endsWith("/releases/123") &&
        github.state.release?.assets.length
      ) {
        const data = JSON.parse(value);
        data.assets[0].digest = `sha256:${"0".repeat(64)}`;
        return JSON.stringify(data);
      }
      return value;
    };
    await assert.rejects(publishCodexRelease({ directory: await fixture(t), env, run }));
    assert.ok(!github.state.calls.some((args) => args[1] === "edit"));
  }
});
