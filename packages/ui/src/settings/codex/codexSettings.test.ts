import assert from "node:assert/strict";
import test from "node:test";
import {
  CODEX_DEFAULT_MODEL_CONTEXT_WINDOW,
  codexRequestSchema,
  codexAccountReadResponseSchema,
  codexConfigEditsSchema,
  codexConfigResponseSchema,
  codexLoginResponseSchema,
  codexModelSchema,
  codexPluginsResponseSchema,
  type CodexRequest,
} from "@codez/shared";
import {
  CODEX_MEMORY_NUMBER_FIELDS,
  codexMemoryConfigView,
  codexMemoryEdit,
  codexMemoryNumberEdit,
} from "./codexMemorySettings.js";
import {
  CODEX_PROVIDER_WIRE_APIS,
  codexCatalogModelTemplate,
  codexCatalogModelWriteParams,
  codexCatalogModelView,
  codexModelEntryFromForm,
  codexModelFormFrom,
  codexProviderCreateEdits,
  codexProviderDeleteBlock,
  codexProviderDeleteEdits,
  codexProviderFormError,
  codexProviderFormFrom,
  codexProvidersView,
  codexProviderSetDefaultEdits,
  codexProviderUpdateEdits,
  isCodexManagedEnvKey,
  normalizeCodexProviderWireApi,
} from "./codexProviderSettings.js";
import {
  codexUserApprovalOptions,
  codexAuthorizationUrl,
  codexModelEdits,
  codexPluginInstallRequest,
  codexUserConfigTarget,
  readCodexResource,
  codexReadRequest,
  isCodexSettingsSection,
  isCodexUnsupportedSection,
  classifyCodexNativeBrowserCua,
  codexNativeBrowserCuaLegacyCleanupRequest,
  cleanupCodexNativeBrowserCuaLegacyMcp,
  getCodexNativeBrowserCuaLegacyRegistration,
} from "./codexSettingsData.js";
import { roleFormToWriteInput } from "./CodexAgentsPanel.js";
import { codexPanelToSection, codexSectionToPanel } from "./codexSettingsNav.js";
import {
  buildCodexHooksView,
  codexHookEnabledEdit,
  codexHookFormToCommandEntry,
  codexHookMetadataToForm,
  codexHooksFeatureEdit,
  codexHookTrustEdits,
  createEmptyCodexHookForm,
  isCodexHooksFeatureEnabled,
} from "./codexHooksSettings.js";
import { selectedCodexHistorySessionId } from "./codexHistorySelection.js";
import { getDefaultWorkspaceState } from "@/store/codezSessionStoreTypes.js";
import { useCodezSessionStore } from "@/store/codezSessionStore.js";
import { parseCodexConfigBatchEdits, parseCodexConfigValueEdit } from "./codexConfigValidation.js";

const model = codexModelSchema.parse({
  id: "catalog-id",
  model: "test-model",
  displayName: "Test model",
  description: "Fixture",
  hidden: false,
  isDefault: true,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced" }],
});
const plugin = {
  id: "sample@market",
  name: "sample",
  installed: false,
  enabled: false,
  availability: "AVAILABLE" as const,
  installPolicy: "AVAILABLE" as const,
  mustShowInstallationInterstitial: false,
};

test("native configuration form validates JSON and native edit schema before mutation admission", () => {
  assert.deepEqual(parseCodexConfigValueEdit(" model ", '"fixture-model"'), {
    keyPath: "model",
    value: "fixture-model",
    mergeStrategy: "replace",
  });
  assert.deepEqual(
    parseCodexConfigBatchEdits(
      '[{"keyPath":"approval_policy","value":"on-request","mergeStrategy":"replace"}]',
    ),
    [
      {
        keyPath: "approval_policy",
        value: "on-request",
        mergeStrategy: "replace",
      },
    ],
  );
  assert.throws(() => parseCodexConfigValueEdit("model", "{"));
  assert.throws(() => parseCodexConfigBatchEdits("{"));
  assert.throws(() => parseCodexConfigValueEdit("", '"fixture-model"'));
  assert.throws(() => parseCodexConfigBatchEdits("[]"));
});

test("history selection reads the active task only from the matching workspace identity", () => {
  const state = {
    ...useCodezSessionStore.getState(),
    workspaces: {
      "/same": { ...getDefaultWorkspaceState(), activeTaskId: "local-thread" },
      "remote:A": {
        ...getDefaultWorkspaceState(),
        activeTaskId: "remote-thread",
      },
      "remote:B": { ...getDefaultWorkspaceState(), activeTaskId: null },
    },
  };
  assert.equal(selectedCodexHistorySessionId(state, "/same"), "local-thread");
  assert.equal(selectedCodexHistorySessionId(state, "/same", "remote:A"), "remote-thread");
  assert.equal(selectedCodexHistorySessionId(state, "/same", "remote:B"), undefined);
  assert.equal(selectedCodexHistorySessionId(state, "/same", "remote:C"), undefined);
  assert.equal(selectedCodexHistorySessionId(state, null, "remote:A"), undefined);
});

test("retired untrusted approval is never offered as an explicit user configuration", () => {
  assert.deepEqual(codexUserApprovalOptions(), ["on-request", "never"]);
  assert.deepEqual(codexUserApprovalOptions(["untrusted", "on-request"]), ["on-request"]);
});

test("settings allowlist rejects execution, filesystem and unknown methods", () => {
  for (const method of [
    "command/exec",
    "fs/writeFile",
    "turn/start",
    "initialize",
    "plugin/marketplace/add",
    "unknown",
  ]) {
    assert.equal(codexRequestSchema.safeParse({ method }).success, false, method);
  }
  for (const method of [
    "account/read",
    "account/login/start",
    "account/login/cancel",
    "account/logout",
    "model/list",
    "config/read",
    "config/value/write",
    "config/batchWrite",
    "configRequirements/read",
    "skills/list",
    "skills/config/write",
    "mcpServerStatus/list",
    "mcpServer/oauth/login",
    "config/mcpServer/reload",
    "plugin/list",
    "plugin/install",
    "plugin/uninstall",
    "marketplace/add",
    "marketplace/remove",
    "marketplace/upgrade",
  ]) {
    assert.equal(codexRequestSchema.safeParse({ method }).success, true, method);
  }
  assert.equal(
    codexRequestSchema.safeParse({ method: "account/read", id: "injected" }).success,
    false,
  );
  assert.deepEqual(
    codexRequestSchema.parse({
      method: "config/read",
      params: { cwd: "/fixture" },
    }),
    { method: "config/read", params: { cwd: "/fixture" } },
  );
});

test("account parsing accepts native variants without inventing a logged-in state", () => {
  assert.equal(
    codexAccountReadResponseSchema.parse({
      account: null,
      requiresOpenaiAuth: false,
    }).account,
    null,
  );
  assert.equal(
    codexAccountReadResponseSchema.parse({
      account: { type: "chatgpt", email: null, planType: "unknown" },
      requiresOpenaiAuth: true,
    }).account?.type,
    "chatgpt",
  );
  assert.equal(
    codexAccountReadResponseSchema.safeParse({ account: { email: "fixture" } }).success,
    false,
  );
  assert.equal(
    codexLoginResponseSchema.safeParse({
      type: "chatgpt",
      authUrl: "https://example.com",
    }).success,
    false,
  );
  const login = codexLoginResponseSchema.parse({
    type: "chatgptDeviceCode",
    loginId: "fixture",
    verificationUrl: "https://example.com",
    userCode: "TEST-CODE",
  });
  assert.equal(login.type, "chatgptDeviceCode");
});

test("authorization URLs reject privileged schemes, credentials and insecure remote origins", () => {
  for (const url of [
    "javascript:alert(1)",
    "file:///fixture",
    "data:text/html,test",
    "https://user:secret@example.com",
    "http://example.com",
    "not a URL",
  ]) {
    assert.throws(() => codexAuthorizationUrl(url), url);
  }
  assert.equal(codexAuthorizationUrl("https://example.com/login"), "https://example.com/login");
  assert.equal(codexAuthorizationUrl("http://localhost:1455/auth"), "http://localhost:1455/auth");
});

test("writes use the base native user layer, not a project/profile origin version", () => {
  const config = codexConfigResponseSchema.parse({
    config: {},
    origins: {},
    layers: [
      {
        name: { type: "project" },
        version: "project-v1",
        config: {},
        disabledReason: null,
      },
      {
        name: { type: "user", file: "/fixture/profile.toml", profile: "work" },
        version: "profile-v2",
        config: {},
        disabledReason: null,
      },
      {
        name: { type: "user", file: "/fixture/config.toml", profile: null },
        version: "user-v3",
        config: {},
        disabledReason: null,
      },
    ],
  });
  assert.deepEqual(codexUserConfigTarget(config), {
    filePath: "/fixture/config.toml",
    expectedVersion: "user-v3",
  });
  assert.equal(codexUserConfigTarget({ ...config, layers: null }), null);
  assert.equal(codexUserConfigTarget(undefined), null);
});

test("native config layers may omit disabledReason", () => {
  assert.equal(
    codexConfigResponseSchema.safeParse({
      config: {},
      origins: {},
      layers: [
        {
          name: { type: "user", file: "/fixture/config.toml" },
          version: "v1",
          config: {},
        },
      ],
    }).success,
    true,
  );
});

test("model selection writes the native model name and rejects unsupported effort", () => {
  assert.deepEqual(codexModelEdits(model, "medium"), [
    { keyPath: "model", value: "test-model", mergeStrategy: "replace" },
    {
      keyPath: "model_reasoning_effort",
      value: "medium",
      mergeStrategy: "replace",
    },
  ]);
  assert.throws(() => codexModelEdits(model, "xhigh"));
  assert.equal(
    codexConfigEditsSchema.safeParse([
      { keyPath: "model", value: "fixture", mergeStrategy: "replace" },
    ]).success,
    true,
  );
  assert.equal(
    codexConfigEditsSchema.safeParse([{ keyPath: "", value: "fixture", mergeStrategy: "replace" }])
      .success,
    false,
  );
  assert.equal(
    codexConfigEditsSchema.safeParse([
      { keyPath: "model", value: undefined, mergeStrategy: "replace" },
    ]).success,
    false,
  );
});

test("empty capability table models save only the model without an effort write", () => {
  // 空能力表 = 模型没有档位维度（spec：CodexSettings.spec.md）：写入原生未声明的
  // effort 会被 config.toml 拒绝或静默误导，保存只写模型本身。
  const noEffortModel = { ...model, supportedReasoningEfforts: [] };
  assert.deepEqual(codexModelEdits(noEffortModel, ""), [
    { keyPath: "model", value: "test-model", mergeStrategy: "replace" },
  ]);
  assert.deepEqual(codexModelEdits(noEffortModel, "medium"), [
    { keyPath: "model", value: "test-model", mergeStrategy: "replace" },
  ]);
});

test("native plugin parsing and install selectors distinguish local and remote marketplaces", () => {
  const response = codexPluginsResponseSchema.parse({
    marketplaces: [{ name: "market", path: null, plugins: [plugin] }],
    marketplaceLoadErrors: [],
    featuredPluginIds: [],
  });
  assert.equal(response.marketplaces[0]?.plugins[0]?.id, plugin.id);
  assert.equal(codexPluginsResponseSchema.safeParse({ data: [plugin] }).success, false);
  assert.deepEqual(
    codexPluginInstallRequest({ name: "market", path: null, plugins: [] }, plugin).params,
    { pluginName: "sample", remoteMarketplaceName: "market" },
  );
  assert.deepEqual(
    codexPluginInstallRequest({ name: "market", path: "/fixture/market.json", plugins: [] }, plugin)
      .params,
    { pluginName: "sample", marketplacePath: "/fixture/market.json" },
  );
  assert.throws(() =>
    codexPluginInstallRequest(
      { name: "market", path: null, plugins: [] },
      { ...plugin, mustShowInstallationInterstitial: true },
    ),
  );
  assert.throws(() =>
    codexPluginInstallRequest(
      { name: "market", path: null, plugins: [] },
      { ...plugin, availability: "DISABLED_BY_ADMIN" },
    ),
  );
});

test("model and MCP readers consume all native pages and reject looping cursors", async () => {
  const calls: CodexRequest[] = [];
  const data = await readCodexResource("models", "/fixture", async (request) => {
    calls.push(request);
    return {
      data: [{ ...model, id: String(calls.length) }],
      nextCursor: calls.length === 1 ? "next" : null,
    };
  });
  assert.equal(data.data.length, 2);
  assert.deepEqual(calls[1]?.params, { includeHidden: false, cursor: "next" });
  let page = 0;
  const mcp = await readCodexResource("mcp", "/fixture", async () => ({
    data: [],
    nextCursor: page++ === 0 ? "next" : null,
  }));
  assert.equal(mcp.nextCursor, null);
  await assert.rejects(
    readCodexResource("mcp", "/fixture", async () => ({
      data: [],
      nextCursor: "loop",
    })),
    /cursor/,
  );
});

test("workspace reads carry native cwd and malformed lists fail rather than look empty", async () => {
  assert.deepEqual(codexReadRequest("config", "/fixture").params, {
    cwd: "/fixture",
    includeLayers: true,
  });
  assert.deepEqual(codexReadRequest("skills", "/fixture").params, {
    cwds: ["/fixture"],
    forceReload: true,
  });
  await assert.rejects(
    readCodexResource("skills", "/fixture", async () => ({
      data: [{ skills: [] }],
    })),
  );
  await assert.rejects(
    readCodexResource("mcp", "/fixture", async () => ({
      data: [{ name: "fixture" }],
      nextCursor: null,
    })),
  );
});

test("legacy settings routes resolve to Codex or explicit unsupported capability notices", () => {
  for (const route of [
    "codex",
    "modelProvider",
    "skill",
    "subagents",
    "hooks",
    "mcp",
    "plugin",
    "memory",
  ])
    assert.equal(isCodexSettingsSection(route), true);
  assert.equal(isCodexUnsupportedSection("migration"), true);
  assert.equal(isCodexUnsupportedSection("hooks"), false);
  assert.equal(isCodexUnsupportedSection("commands"), true);
  // 本地电脑控制在 Codex 适配器已支持（spec: codex-desktop-native-browser-cua）。
  assert.equal(isCodexUnsupportedSection("computerUse"), false);
  // 定时任务在 Codex 适配器已支持（spec: codex-desktop-automations UI surfacing），
  // 自动化分区不能再落入“不支持”列表。
  assert.equal(isCodexUnsupportedSection("automations"), false);
  // 浏览器控制在 Codex 适配器已支持（spec: codex-desktop-native-browser-cua
  // 「Settings Browser section surfacing」），不能再落入“不支持”列表。
  assert.equal(isCodexUnsupportedSection("browser"), false);
  // 记忆由 CodexSettingsSection 的 memory 面板承载（原生 [memories] 配置，
  // spec: specs/codez-memory-settings.md），不能再落入“不支持”列表。
  assert.equal(isCodexUnsupportedSection("memory"), false);
  assert.equal(isCodexUnsupportedSection("appearance"), false);
  assert.equal(isCodexSettingsSection("general"), false);
});

test("settings section and internal panel mappings stay inverse and complete", () => {
  // 有侧栏分区的面板必须双向往返一致，否则内部标签切换后标题/高亮与内容脱节。
  const mappedPanels = [
    "account",
    "providers",
    "skills",
    "agents",
    "hooks",
    "mcp",
    "plugins",
    "memory",
  ] as const;
  for (const panel of mappedPanels) {
    const section = codexPanelToSection(panel);
    assert.ok(section, `${panel} should map to a section`);
    assert.equal(isCodexSettingsSection(section), true);
    assert.equal(codexSectionToPanel(section), panel);
  }
  // 内部专属面板必须归属 Codex 顶层分区；否则从 MCP 等子页进入时
  // 会沿用之前的标题与侧栏高亮，误导用户以为正在修改 MCP 配置。
  for (const panel of ["models", "config", "history"] as const)
    assert.equal(codexPanelToSection(panel), "codex");
  assert.equal(codexSectionToPanel("codex"), "account");
  assert.equal(codexSectionToPanel("general"), "account");
});

test("agent role form validates like the bridge and omits blank optional fields", () => {
  const base = {
    scope: "user" as const,
    name: " researcher ",
    description: "  Reads code  ",
    model: " ",
    effort: "high",
    instructions: " You research. ",
    nicknames: "scout, deep-dive",
  };
  assert.deepEqual(roleFormToWriteInput(base), {
    name: "researcher",
    description: "Reads code",
    modelReasoningEffort: "high",
    developerInstructions: "You research.",
    nicknameCandidates: ["scout", "deep-dive"],
  });
  // 可选字段全部留空 = 省略（bridge 语义：清除该 key）。
  assert.deepEqual(
    roleFormToWriteInput({
      ...base,
      description: " ",
      effort: " ",
      nicknames: " , ,",
    }),
    { name: "researcher", developerInstructions: "You research." },
  );
  // 编辑（originalName 存在）时不走新建字符集校验，名称保持锁定值。
  assert.equal(roleFormToWriteInput({ ...base, originalName: "researcher" }).name, "researcher");
  for (const bad of [
    { ...base, name: " " },
    { ...base, name: "has.dot" },
    { ...base, name: "has/slash" },
    { ...base, instructions: " " },
    { ...base, nicknames: "a, a" },
    { ...base, nicknames: "nön-ascii" },
  ]) {
    assert.throws(() => roleFormToWriteInput(bad));
  }
  // 编辑既有非常规字符集角色：bridge 按原名定位，不重新派生文件名。
  assert.equal(
    roleFormToWriteInput({
      ...base,
      name: "weird—name",
      originalName: "weird—name",
    }).name,
    "weird—name",
  );
});

const nativeDescriptor = {
  runtimeInstalled: true,
  serviceRunning: true,
  executable: "/fixture/electron",
  bridgePath: "/fixture/bridge.cjs",
  endpoint: "/tmp/codez-native-browser-cua-test.sock",
  tokenFile: "/user/codez-native-browser-cua-test.token",
  browserAvailable: true,
  cuaAvailable: false,
  cuaReason: "codez-cua.runtime_unavailable",
};

function nativeLegacyConfig(registration: unknown, version = "v1") {
  const mcpServers = {
    "other-mcp": { command: "/fixture/other" },
    ...(registration === undefined ? {} : { "codez-desktop-browser-cua": registration }),
  };
  return codexConfigResponseSchema.parse({
    config: { mcp_servers: mcpServers },
    origins: {},
    layers: [
      {
        name: { type: "user", file: "/fixture/config.toml", profile: null },
        version,
        config: { mcp_servers: mcpServers },
      },
    ],
  });
}

const nativeLegacyValue = {
  command: nativeDescriptor.executable,
  args: [nativeDescriptor.bridgePath, "native-browser-cua-mcp"],
  env: {
    ELECTRON_RUN_AS_NODE: "1",
    CODEZ_NATIVE_BROWSER_CUA_ENDPOINT: nativeDescriptor.endpoint,
    CODEZ_NATIVE_BROWSER_CUA_TOKEN_FILE: nativeDescriptor.tokenFile,
  },
};

test("legacy native Browser/CUA cleanup rereads, deletes only the exact value, then reloads and reads all pages", async () => {
  const target = { filePath: "/fixture/config.toml", expectedVersion: "v2" };
  const request = codexNativeBrowserCuaLegacyCleanupRequest(target);
  assert.equal(request.method, "config/batchWrite");
  assert.deepEqual(request.params, {
    ...target,
    edits: [
      {
        keyPath: "mcp_servers.codez-desktop-browser-cua",
        value: null,
        mergeStrategy: "replace",
      },
    ],
  });
  const calls: CodexRequest[] = [];
  await cleanupCodexNativeBrowserCuaLegacyMcp(
    {
      async request(value) {
        calls.push(value);
        if (value.method === "config/read") return nativeLegacyConfig(nativeLegacyValue, "v2");
        if (value.method === "mcpServerStatus/list")
          return {
            data: [],
            nextCursor:
              calls.filter((entry) => entry.method === "mcpServerStatus/list").length === 1
                ? "next"
                : null,
          };
        return {};
      },
    },
    nativeDescriptor,
  );
  assert.equal(calls.length, 5);
  assert.deepEqual(calls[0], {
    method: "config/read",
    params: { includeLayers: true },
  });
  assert.deepEqual(calls[1], request);
  assert.deepEqual(calls[2], { method: "config/mcpServer/reload" });
  assert.deepEqual(calls[3]?.params, {});
  assert.deepEqual(calls[4]?.params, { cursor: "next" });
});

test("session-only browser override is not mistaken for a user-level legacy registration", () => {
  const config = nativeLegacyConfig(undefined);
  config.config.mcp_servers = {
    "codez-desktop-browser-cua": nativeLegacyValue,
  };
  assert.equal(getCodexNativeBrowserCuaLegacyRegistration(config, nativeDescriptor), "none");
});

test("legacy native Browser/CUA cleanup fails closed on stale version and customized value", async () => {
  const calls: CodexRequest[] = [];
  await assert.rejects(
    cleanupCodexNativeBrowserCuaLegacyMcp(
      {
        async request(value) {
          calls.push(value);
          return nativeLegacyConfig({
            ...nativeLegacyValue,
            args: ["/custom/bridge.cjs"],
          });
        },
      },
      nativeDescriptor,
    ),
    /Customized native browser registration was left unchanged/u,
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    method: "config/read",
    params: { includeLayers: true },
  });
});

test("native Browser/CUA classification fails closed before descriptor and configuration", () => {
  assert.equal(
    classifyCodexNativeBrowserCua({
      capability: undefined,
      remote: false,
    }),
    "unsupported",
  );
  assert.equal(
    classifyCodexNativeBrowserCua({ capability: "degraded", remote: true }),
    "unsupported",
  );
  assert.equal(
    classifyCodexNativeBrowserCua({
      capability: "degraded",
      remote: false,
      descriptorError: "command failed",
    }),
    "descriptor-unavailable",
  );
  assert.equal(
    classifyCodexNativeBrowserCua({
      capability: "degraded",
      remote: false,
    }),
    "descriptor-unavailable",
  );
  assert.equal(
    classifyCodexNativeBrowserCua({
      capability: "degraded",
      remote: false,
      descriptor: {
        runtimeInstalled: false,
        serviceRunning: false,
        executable: "/fixture/electron",
        browserAvailable: false,
        cuaAvailable: false,
        cuaReason: "codez-cua.runtime_unavailable",
      },
    }),
    "runtime-missing",
  );
  assert.equal(
    classifyCodexNativeBrowserCua({
      capability: "degraded",
      remote: false,
      descriptor: { ...nativeDescriptor, browserAvailable: false },
    }),
    "runtime-missing",
  );
  assert.equal(
    classifyCodexNativeBrowserCua({
      capability: "supported",
      remote: false,
      descriptor: nativeDescriptor,
    }),
    "active",
  );
});

test("native Browser/CUA legacy comparison recognizes only exact generated values and pagination detects cursor loops", async () => {
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig(undefined),
      nativeDescriptor as never,
    ),
    "none",
  );
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(nativeLegacyConfig(null), nativeDescriptor as never),
    "none",
  );
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig(nativeLegacyValue),
      nativeDescriptor as never,
    ),
    "codez-generated",
  );
  // 旧全局安装使用共享 token 文件；新 descriptor.tokenFile 带 windowId 后缀。
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig({
        ...nativeLegacyValue,
        env: {
          ...nativeLegacyValue.env,
          CODEZ_NATIVE_BROWSER_CUA_TOKEN_FILE: "/user/codez-native-browser-cua-default.token",
        },
      }),
      {
        ...nativeDescriptor,
        tokenFile: "/user/codez-native-browser-cua-default-7.token",
      } as never,
    ),
    "codez-generated",
  );
  // shared flavor 允许连字符；不能把 flavor/windowId 边界误判为未知路径。
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig({
        ...nativeLegacyValue,
        env: {
          ...nativeLegacyValue.env,
          CODEZ_NATIVE_BROWSER_CUA_TOKEN_FILE: "/user/codez-native-browser-cua-dev-build.token",
        },
      }),
      {
        ...nativeDescriptor,
        tokenFile: "/user/codez-native-browser-cua-dev-build-12.token",
      } as never,
    ),
    "codez-generated",
  );

  // Codex config/read 的规范化回读会补充默认键（GUI 实测：enabled/environment_id/
  // tool_timeout_sec），这些不算漂移。
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig({
        ...nativeLegacyValue,
        enabled: true,
        environment_id: "local",
        tool_timeout_sec: null,
      }),
      nativeDescriptor as never,
    ),
    "codez-generated",
  );
  // 用户停用（enabled: false）与未知额外键都要按未配置处理，保留修复入口。
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig({ ...nativeLegacyValue, enabled: false }),
      nativeDescriptor as never,
    ),
    "customized",
  );
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig({ ...nativeLegacyValue, customKey: "user-edit" }),
      nativeDescriptor as never,
    ),
    "customized",
  );
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig({ ...nativeLegacyValue, command: "/custom/electron" }),
      nativeDescriptor as never,
    ),
    "customized",
  );
  // 受控还原只改变 token 文件的 windowId 后缀；未知 token 路径仍然是用户数据。
  assert.equal(
    getCodexNativeBrowserCuaLegacyRegistration(
      nativeLegacyConfig({
        ...nativeLegacyValue,
        env: {
          ...nativeLegacyValue.env,
          CODEZ_NATIVE_BROWSER_CUA_TOKEN_FILE: "/user/custom.token",
        },
      }),
      {
        ...nativeDescriptor,
        tokenFile: "/user/codez-native-browser-cua-default-7.token",
      } as never,
    ),
    "customized",
  );

  const calls: CodexRequest[] = [];
  const failedCalls: CodexRequest[] = [];
  await assert.rejects(
    cleanupCodexNativeBrowserCuaLegacyMcp(
      {
        async request(value) {
          failedCalls.push(value);
          throw new Error("config read failed");
        },
      },
      nativeDescriptor,
    ),
    /config read failed/u,
  );
  assert.equal(failedCalls.length, 1);
  let configs = 0;
  await assert.rejects(
    cleanupCodexNativeBrowserCuaLegacyMcp(
      {
        async request(value) {
          calls.push(value);
          if (value.method === "config/read")
            return nativeLegacyConfig(nativeLegacyValue, `v${++configs}`);
          if (value.method === "mcpServerStatus/list") return { data: [], nextCursor: "loop" };
          return {};
        },
      },
      nativeDescriptor,
    ),
    /Invalid Codex pagination cursor/u,
  );
  assert.equal(calls.filter((entry) => entry.method === "mcpServerStatus/list").length, 2);
});

test("codexMemoryConfigView reads effective feature flag and raw memories table", () => {
  const empty = codexMemoryConfigView(undefined);
  assert.equal(empty.featureEnabled, false);
  assert.equal(empty.useMemories, undefined);
  assert.equal(empty.extractModel, undefined);

  const view = codexMemoryConfigView(
    codexConfigResponseSchema.parse({
      config: {
        features: { memories: true },
        memories: {
          use_memories: false,
          generate_memories: true,
          dedicated_tools: true,
          disable_on_external_context: true,
          extract_model: "gpt-5.1",
          consolidation_model: "kimi-k3",
          max_rollouts_per_startup: 4,
          max_rollout_age_days: 7,
          min_rollout_idle_hours: 12,
          max_raw_memories_for_consolidation: 512,
          max_unused_days: 15,
          min_rate_limit_remaining_percent: 40,
        },
      },
      origins: {},
    }),
  );
  assert.equal(view.featureEnabled, true);
  assert.equal(view.useMemories, false);
  assert.equal(view.generateMemories, true);
  assert.equal(view.dedicatedTools, true);
  assert.equal(view.disableOnExternalContext, true);
  assert.equal(view.extractModel, "gpt-5.1");
  assert.equal(view.consolidationModel, "kimi-k3");
  assert.equal(view.maxRolloutsPerStartup, 4);
  assert.equal(view.maxRolloutAgeDays, 7);
  assert.equal(view.minRolloutIdleHours, 12);
  assert.equal(view.maxRawMemoriesForConsolidation, 512);
  assert.equal(view.maxUnusedDays, 15);
  assert.equal(view.minRateLimitRemainingPercent, 40);
});

test("codexMemoryEdit builds replace edits and null removes a key", () => {
  assert.deepEqual(codexMemoryEdit("features.memories", true), {
    keyPath: "features.memories",
    value: true,
    mergeStrategy: "replace",
  });
  // 模型切回「默认」时删除键，恢复原生供应商偏好模型。
  assert.deepEqual(codexMemoryEdit("memories.extract_model", null), {
    keyPath: "memories.extract_model",
    value: null,
    mergeStrategy: "replace",
  });
});

test("codexMemoryNumberEdit validates range and resets on empty input", () => {
  const field = CODEX_MEMORY_NUMBER_FIELDS.find((entry) => entry.key === "maxRolloutsPerStartup");
  assert.ok(field);
  assert.deepEqual(codexMemoryNumberEdit(field, "4"), {
    keyPath: "memories.max_rollouts_per_startup",
    value: 4,
    mergeStrategy: "replace",
  });
  // 空输入 = 清除该键，恢复原生默认。
  assert.deepEqual(codexMemoryNumberEdit(field, "  "), {
    keyPath: "memories.max_rollouts_per_startup",
    value: null,
    mergeStrategy: "replace",
  });
  // 越界与非整数拒绝提交。
  assert.equal(codexMemoryNumberEdit(field, "0"), null);
  assert.equal(codexMemoryNumberEdit(field, "129"), null);
  assert.equal(codexMemoryNumberEdit(field, "1.5"), null);
  assert.equal(codexMemoryNumberEdit(field, "abc"), null);
});

test("providers view reads model_providers with token presence only and default-first order", () => {
  const config = codexConfigResponseSchema.parse({
    config: {
      model_provider: "openai-my",
      model_providers: {
        ollama1: {
          name: "Ollama One",
          base_url: "http://127.0.0.1:39080/v1",
          wire_api: "chat",
          requires_openai_auth: true,
          experimental_bearer_token: "sk-secret-value",
        },
        "openai-my": {
          base_url: "http://127.0.0.1:39081/v1",
          wire_api: "responses",
        },
        "claude-my": {
          name: "Claude Custom",
          base_url: "https://api.anthropic.com/v1",
          wire_api: "anthropic",
        },
      },
    },
    origins: {},
    layers: null,
  });
  const view = codexProvidersView(config, [
    { slug: "kimi-k3", provider: "ollama1" },
    { slug: "glm5", provider: "ollama1" },
    { slug: "gpt-6-sol", provider: "openai-my" },
  ]);
  assert.deepEqual(view, [
    {
      id: "openai-my",
      name: "openai-my",
      baseUrl: "http://127.0.0.1:39081/v1",
      wireApi: "responses",
      requiresOpenaiAuth: false,
      hasBearerToken: false,
      envKey: undefined,
      hasAuthCommand: false,
      isDefault: true,
      modelCount: 1,
    },
    {
      id: "claude-my",
      name: "Claude Custom",
      baseUrl: "https://api.anthropic.com/v1",
      wireApi: "anthropic",
      requiresOpenaiAuth: false,
      hasBearerToken: false,
      envKey: undefined,
      hasAuthCommand: false,
      isDefault: false,
      modelCount: 0,
    },
    {
      id: "ollama1",
      name: "Ollama One",
      baseUrl: "http://127.0.0.1:39080/v1",
      wireApi: "chat",
      requiresOpenaiAuth: true,
      // 只保留存在性；明文 token 绝不进入视图（UI 不回显）。
      hasBearerToken: true,
      envKey: undefined,
      hasAuthCommand: false,
      isDefault: false,
      modelCount: 2,
    },
  ]);
  assert.equal(JSON.stringify(view).includes("sk-secret-value"), false);
  assert.deepEqual(CODEX_PROVIDER_WIRE_APIS, ["chat", "responses", "anthropic", "gemini"]);
  assert.equal(normalizeCodexProviderWireApi("chat"), "chat");
  assert.equal(normalizeCodexProviderWireApi("responses"), "responses");
  assert.equal(normalizeCodexProviderWireApi("anthropic"), "anthropic");
  assert.equal(normalizeCodexProviderWireApi("gemini"), "gemini");
  assert.equal(normalizeCodexProviderWireApi("unknown"), "chat");
});

test("gemini wire api survives provider view projection", () => {
  const config = codexConfigResponseSchema.parse({
    config: {
      model_providers: {
        gemini: {
          base_url: "https://generativelanguage.googleapis.com/v1beta",
          wire_api: "gemini",
        },
      },
    },
    origins: {},
    layers: null,
  });

  assert.equal(codexProvidersView(config, [])[0]?.wireApi, "gemini");
});

test("providers view projects env_key references and auth command without values", () => {
  const config = codexConfigResponseSchema.parse({
    config: {
      model_providers: {
        managed: {
          base_url: "http://127.0.0.1:39080/v1",
          env_key: "CODEZ_CODEX_API_KEY_AAAA0000BBBB1111",
        },
        external: {
          base_url: "http://127.0.0.1:39081/v1",
          env_key: "MY_OWN_ENV",
        },
        withauth: {
          base_url: "http://127.0.0.1:39082/v1",
          auth: { command: "token-cli" },
        },
      },
    },
    origins: {},
    layers: null,
  });
  const view = codexProvidersView(config, []);
  const byId = new Map(view.map((entry) => [entry.id, entry]));
  assert.equal(byId.get("managed")?.envKey, "CODEZ_CODEX_API_KEY_AAAA0000BBBB1111");
  assert.equal(isCodexManagedEnvKey(byId.get("managed")?.envKey), true);
  assert.equal(isCodexManagedEnvKey(byId.get("external")?.envKey), false);
  assert.equal(byId.get("withauth")?.hasAuthCommand, true);
  // 视图不含任何 Key 值字段。
  assert.equal(JSON.stringify(view).includes("token-cli"), false);
});

test("provider key source edits: managed env_key vs config file semantics", () => {
  const base = codexProviderFormFrom({
    id: "acme",
    name: "acme",
    baseUrl: "http://127.0.0.1:9000/v1",
    wireApi: "chat",
    requiresOpenaiAuth: false,
    hasBearerToken: true,
    envKey: "CODEZ_CODEX_API_KEY_AAAA0000BBBB1111",
    hasAuthCommand: false,
    isDefault: false,
    modelCount: 0,
  });
  // 既有 App 托管引用 → 编辑表单回到「本机保存」来源。
  assert.equal(base.keySource, "runtime-env");
  assert.equal(base.initialEnvKey, "CODEZ_CODEX_API_KEY_AAAA0000BBBB1111");

  const runtimeEnv = codexProviderUpdateEdits(
    { ...base, bearerToken: "" },
    { envName: "CODEZ_CODEX_API_KEY_AAAA0000BBBB1111" },
  );
  assert.deepEqual(runtimeEnv.at(-2), {
    keyPath: "model_providers.acme.env_key",
    value: "CODEZ_CODEX_API_KEY_AAAA0000BBBB1111",
    mergeStrategy: "replace",
  });
  // 本机保存模式必须移除明文键。
  assert.deepEqual(runtimeEnv.at(-1), {
    keyPath: "model_providers.acme.experimental_bearer_token",
    value: null,
    mergeStrategy: "replace",
  });
  assert.equal(JSON.stringify(runtimeEnv).includes('experimental_bearer_token", value: "'), false);

  // 切回配置文件：移除 env_key 引用，按输入写入明文。
  const backToFile = codexProviderUpdateEdits({
    ...base,
    keySource: "config-file",
    bearerToken: "sk-new",
  });
  assert.deepEqual(backToFile.at(-2), {
    keyPath: "model_providers.acme.env_key",
    value: null,
    mergeStrategy: "replace",
  });
  assert.deepEqual(backToFile.at(-1), {
    keyPath: "model_providers.acme.experimental_bearer_token",
    value: "sk-new",
    mergeStrategy: "replace",
  });

  // runtime-env 缺 envName 是编程错误：拒绝构造半状态配置。
  assert.throws(() => codexProviderUpdateEdits({ ...base, bearerToken: "" }));
  assert.throws(() => codexProviderCreateEdits(base));
});

test("provider form validation requires an explicit key for new runtime-env providers", () => {
  const form = {
    ...codexProviderFormFrom(),
    id: "acme",
    baseUrl: "http://127.0.0.1:9000/v1",
    keySource: "runtime-env" as const,
  };
  assert.equal(codexProviderFormError(form, true, []), "providerTokenRequired");
  assert.equal(codexProviderFormError({ ...form, bearerToken: "sk-1" }, true, []), null);
  // 编辑态留空 = 保留既有凭据，不视为错误。
  assert.equal(codexProviderFormError(form, false, []), null);
});

test("provider form validation gates id pattern, duplicates and base url", () => {
  const form = {
    ...codexProviderFormFrom(),
    id: "bad.id",
    baseUrl: "http://x",
  };
  assert.equal(codexProviderFormError(form, true, []), "providerIdInvalid");
  assert.equal(
    codexProviderFormError({ ...form, id: "taken" }, true, ["taken"]),
    "providerIdTaken",
  );
  assert.equal(
    codexProviderFormError({ ...form, id: "ok-id", baseUrl: "  " }, true, []),
    "providerBaseUrlRequired",
  );
  // base_url 与原生 Url::parse 同口径：非法/非 http(s)/缺 host 一律拒绝落盘。
  for (const bad of ["not-a-url", "ftp://host/v1", "http://", "//host/v1", "https://"]) {
    assert.equal(
      codexProviderFormError({ ...form, id: "ok-id", baseUrl: bad }, true, []),
      "providerBaseUrlInvalid",
      `expected invalid base url rejection for ${bad}`,
    );
  }
  for (const good of ["http://127.0.0.1:34185/v1", "https://api.example.com/v1"]) {
    assert.equal(
      codexProviderFormError({ ...form, id: "ok-id", baseUrl: good }, true, []),
      null,
      `expected valid base url acceptance for ${good}`,
    );
  }
  assert.equal(
    codexProviderFormError({ ...form, id: "ok-id_2", baseUrl: "http://x" }, true, ["ok-id_2"]),
    "providerIdTaken",
  );
  // 编辑态不校验 id（输入框已禁用），只校验 base url。
  assert.equal(
    codexProviderFormError({ ...form, id: "ok-id", baseUrl: "http://x" }, false, []),
    null,
  );
});

test("provider create writes the whole table; update edits per field and keeps token semantics", () => {
  const form = {
    ...codexProviderFormFrom(),
    id: "my-provider",
    name: "Mine",
    baseUrl: "http://127.0.0.1:9000/v1",
    wireApi: "responses" as const,
    requiresOpenaiAuth: true,
    bearerToken: "sk-new",
  };
  assert.deepEqual(codexProviderCreateEdits(form), [
    {
      keyPath: "model_providers.my-provider",
      value: {
        name: "Mine",
        base_url: "http://127.0.0.1:9000/v1",
        wire_api: "responses",
        requires_openai_auth: true,
        experimental_bearer_token: "sk-new",
      },
      mergeStrategy: "replace",
    },
  ]);
  // 更新：逐字段写，保留未知手编 key；token 仅在输入新值时写。
  assert.deepEqual(codexProviderUpdateEdits({ ...form, bearerToken: "" }), [
    {
      keyPath: "model_providers.my-provider.name",
      value: "Mine",
      mergeStrategy: "replace",
    },
    {
      keyPath: "model_providers.my-provider.base_url",
      value: "http://127.0.0.1:9000/v1",
      mergeStrategy: "replace",
    },
    {
      keyPath: "model_providers.my-provider.wire_api",
      value: "responses",
      mergeStrategy: "replace",
    },
    {
      keyPath: "model_providers.my-provider.requires_openai_auth",
      value: true,
      mergeStrategy: "replace",
    },
  ]);
  const geminiForm = { ...form, wireApi: "gemini" as const };
  assert.deepEqual(codexProviderCreateEdits(geminiForm), [
    {
      keyPath: "model_providers.my-provider",
      value: {
        name: "Mine",
        base_url: "http://127.0.0.1:9000/v1",
        wire_api: "gemini",
        requires_openai_auth: true,
        experimental_bearer_token: "sk-new",
      },
      mergeStrategy: "replace",
    },
  ]);
  assert.deepEqual(
    codexProviderUpdateEdits({ ...geminiForm, bearerToken: "" }).find((edit) =>
      edit.keyPath.endsWith(".wire_api"),
    ),
    {
      keyPath: "model_providers.my-provider.wire_api",
      value: "gemini",
      mergeStrategy: "replace",
    },
  );
  // 清除 token → 写 null 删键。
  const clearing = codexProviderUpdateEdits({
    ...form,
    bearerToken: "",
    clearBearerToken: true,
  });
  assert.deepEqual(clearing.at(-1), {
    keyPath: "model_providers.my-provider.experimental_bearer_token",
    value: null,
    mergeStrategy: "replace",
  });
  assert.deepEqual(codexProviderDeleteEdits("my-provider"), [
    {
      keyPath: "model_providers.my-provider",
      value: null,
      mergeStrategy: "replace",
    },
  ]);
  assert.deepEqual(codexProviderSetDefaultEdits("my-provider"), [
    {
      keyPath: "model_provider",
      value: "my-provider",
      mergeStrategy: "replace",
    },
  ]);
});

test("provider deletion fails closed on an unproven catalog from one decision source", () => {
  // 目录未成功读取时引用数未知：默认与非默认 provider 一律阻断，不能把读取失败投影成 0 引用。
  assert.equal(
    codexProviderDeleteBlock({ isDefault: false, modelCount: 0 }, false),
    "providerCatalogUnavailable",
  );
  assert.equal(
    codexProviderDeleteBlock({ isDefault: true, modelCount: 0 }, false),
    "providerCatalogUnavailable",
  );
  // 目录已成功读取（含 path=null 的空目录）后才按默认与引用数判定。
  assert.equal(
    codexProviderDeleteBlock({ isDefault: true, modelCount: 0 }, true),
    "providerDeleteDefaultBlocked",
  );
  assert.equal(
    codexProviderDeleteBlock({ isDefault: false, modelCount: 2 }, true),
    "providerDeleteModelsBlocked",
  );
  assert.equal(codexProviderDeleteBlock({ isDefault: false, modelCount: 0 }, true), null);
});

test("catalog model template strips identity fields from the same-provider entry", () => {
  const template = codexCatalogModelTemplate(
    [
      { slug: "other", provider: "other-p", context_window: 1 },
      {
        slug: "kimi-k3",
        provider: "ollama1",
        display_name: "Kimi",
        description: "desc",
        context_window: 500000,
        supported_reasoning_levels: [{ effort: "high", description: "d" }],
        availability_nux: { message: "nux" },
      },
    ],
    "ollama1",
  );
  // 能力字段保留；身份/营销字段剥离；provider 覆盖为目标。
  assert.deepEqual(template, {
    provider: "ollama1",
    context_window: 500000,
    supported_reasoning_levels: [{ effort: "high", description: "d" }],
  });
  // 完全无模型时回退共享参考模板（完整能力字段 + base_instructions），不是极简骨架。
  const fallback = codexCatalogModelTemplate([], "p");
  assert.equal(fallback.provider, "p");
  assert.equal(fallback.visibility, "list");
  assert.equal(fallback.tool_mode, "standard");
  assert.equal(fallback.use_responses_lite, false);
  assert.equal(fallback.default_reasoning_level, "xhigh");
  assert.equal(fallback.context_window, CODEX_DEFAULT_MODEL_CONTEXT_WINDOW);
  assert.equal(fallback.max_context_window, CODEX_DEFAULT_MODEL_CONTEXT_WINDOW);
  assert.equal(fallback.supports_search_tool, false);
  assert.equal(typeof fallback.base_instructions, "string");
  assert.ok((fallback.base_instructions as string).length > 1000);
  assert.ok(fallback.model_messages && typeof fallback.model_messages === "object");
  // 身份与营销字段被剥离，由表单填写。
  assert.equal("slug" in fallback, false);
  assert.equal("display_name" in fallback, false);
  assert.equal("description" in fallback, false);
  assert.equal("availability_nux" in fallback, false);
});

test("model entry builder overlays identity fields on the raw JSON and rejects bad input", () => {
  const entry = codexModelEntryFromForm({
    slug: "new-slug",
    provider: "ollama1",
    displayName: "New",
    description: "",
    contextWindow: "123",
    hidden: true,
    rawJson: JSON.stringify({
      slug: "template-slug",
      provider: "template-p",
      display_name: "Template",
      description: "keep?",
      context_window: 999,
      max_context_window: 999,
    }),
  });
  // slug/provider/visibility 以简单字段为准；description 未填时自动使用 display_name；
  // contextWindow 覆盖 context_window 且 max_context_window 跟随；其他能力字段保留。
  assert.deepEqual(entry, {
    slug: "new-slug",
    provider: "ollama1",
    display_name: "New",
    description: "New",
    visibility: "hide",
    context_window: 123,
    max_context_window: 123,
  });
  // 上下文窗口留空回退默认 300000，两者一致。
  assert.deepEqual(
    codexModelEntryFromForm({
      slug: "default-ctx",
      provider: "ollama1",
      displayName: "",
      description: "",
      contextWindow: "   ",
      hidden: false,
      rawJson: "{}",
    }),
    {
      slug: "default-ctx",
      provider: "ollama1",
      display_name: "default-ctx",
      description: "default-ctx",
      visibility: "list",
      context_window: CODEX_DEFAULT_MODEL_CONTEXT_WINDOW,
      max_context_window: CODEX_DEFAULT_MODEL_CONTEXT_WINDOW,
    },
  );
  // 非正/非数字上下文窗口拒绝保存。
  for (const bad of ["0", "-1", "abc", "1.5"])
    assert.equal(
      codexModelEntryFromForm({
        slug: "bad-ctx",
        provider: "ollama1",
        displayName: "",
        description: "",
        contextWindow: bad,
        hidden: false,
        rawJson: "{}",
      }),
      null,
    );
  // displayName 未填而 description 已填时，display_name 默认使用 description。
  assert.deepEqual(
    codexModelEntryFromForm({
      slug: "desc-only-slug",
      provider: "ollama1",
      displayName: "   ",
      description: "Custom description",
      contextWindow: "",
      hidden: false,
      rawJson: "{}",
    }),
    {
      slug: "desc-only-slug",
      provider: "ollama1",
      display_name: "Custom description",
      description: "Custom description",
      visibility: "list",
      context_window: CODEX_DEFAULT_MODEL_CONTEXT_WINDOW,
      max_context_window: CODEX_DEFAULT_MODEL_CONTEXT_WINDOW,
    },
  );
  // displayName 和 description 均未填时，两者默认都使用 slug。
  assert.deepEqual(
    codexModelEntryFromForm({
      slug: "both-empty-slug",
      provider: "ollama1",
      displayName: "",
      description: "",
      contextWindow: "",
      hidden: false,
      rawJson: "{}",
    }),
    {
      slug: "both-empty-slug",
      provider: "ollama1",
      display_name: "both-empty-slug",
      description: "both-empty-slug",
      visibility: "list",
      context_window: CODEX_DEFAULT_MODEL_CONTEXT_WINDOW,
      max_context_window: CODEX_DEFAULT_MODEL_CONTEXT_WINDOW,
    },
  );
  assert.equal(
    codexModelEntryFromForm({
      slug: "x",
      provider: "p",
      displayName: "",
      description: "",
      contextWindow: "",
      hidden: false,
      rawJson: "{ not json",
    }),
    null,
  );
  assert.equal(
    codexModelEntryFromForm({
      slug: " ",
      provider: "p",
      displayName: "",
      description: "",
      contextWindow: "",
      hidden: false,
      rawJson: "{}",
    }),
    null,
  );
  // 表单往返：编辑态初始 JSON 即条目本身，contextWindow 从条目回填。
  const source = {
    slug: "a",
    provider: "p",
    display_name: "A",
    context_window: 1,
  };
  const form = codexModelFormFrom(source, {});
  assert.equal(form.originalSlug, "a");
  assert.equal(form.contextWindow, "1");
  assert.deepEqual(codexModelEntryFromForm(form), {
    ...source,
    description: "A",
    context_window: 1,
    max_context_window: 1,
    visibility: "list",
  });
  // 视图投影：hidden 判定与 display_name 回退。
  assert.deepEqual(codexCatalogModelView({ slug: "b", visibility: "hide" }), {
    slug: "b",
    provider: undefined,
    displayName: "b",
    description: undefined,
    hidden: true,
  });
});

test("catalog model write params preserve the original slug only for edits", () => {
  const workspace = {
    workspacePath: "/fixture/workspace",
    workspaceIdentity: "fixture-identity",
  };
  const edited = codexCatalogModelWriteParams(
    {
      originalSlug: "old-model",
      slug: "new-model",
      provider: "ollama1",
      displayName: "New",
      description: "",
      contextWindow: "500000",
      hidden: false,
      rawJson: JSON.stringify({ slug: "old-model", provider: "ollama1" }),
    },
    workspace,
  );
  assert.deepEqual(edited, {
    ...workspace,
    model: {
      slug: "new-model",
      provider: "ollama1",
      display_name: "New",
      description: "New",
      visibility: "list",
      context_window: 500000,
      max_context_window: 500000,
    },
    originalSlug: "old-model",
  });
  const created = codexCatalogModelWriteParams(
    {
      slug: "new-model",
      provider: "ollama1",
      displayName: "New",
      description: "",
      contextWindow: "",
      hidden: false,
      rawJson: JSON.stringify({ slug: "template", provider: "ollama1" }),
    },
    workspace,
  );
  assert.equal("originalSlug" in created, false);
});

test("codex hooks data helpers group by source, validate forms, and build config edits", () => {
  const view = buildCodexHooksView({
    data: [
      {
        cwd: "/workspace",
        warnings: ["hook warning"],
        errors: [{ message: "bad syntax", sourcePath: "/workspace/.codex/hooks.json" }],
        hooks: [
          {
            key: "proj-hook",
            eventName: "preToolUse",
            matcher: "Bash",
            timeoutSec: 30,
            statusMessage: "checking",
            sourcePath: "/workspace/.codex/hooks.json",
            source: "project",
            pluginId: null,
            displayOrder: 0,
            enabled: true,
            isManaged: false,
            currentHash: "hash-1",
            trustStatus: "untrusted",
            handlerType: "command",
            command: "echo project",
            async: false,
          },
          {
            key: "user-hook",
            eventName: "sessionStart",
            matcher: null,
            timeoutSec: 600,
            statusMessage: null,
            sourcePath: "/home/.codex/hooks.json",
            source: "user",
            pluginId: null,
            displayOrder: 1,
            enabled: false,
            isManaged: false,
            currentHash: "hash-2",
            trustStatus: "trusted",
            handlerType: "command",
            command: "echo user",
          },
        ],
      },
    ],
  });
  assert.equal(view.projectHooks.length, 1);
  assert.equal(view.userHooks.length, 1);
  assert.equal(view.pendingTrustHooks.length, 1);
  assert.deepEqual(view.warnings, ["hook warning"]);

  const form = codexHookMetadataToForm(view.projectHooks[0]!);
  assert.equal(form.scope, "project");
  assert.equal(form.dotCodexFolder, "/workspace/.codex");
  assert.deepEqual(codexHookFormToCommandEntry(form), {
    event: "PreToolUse",
    command: "echo project",
    matcher: "Bash",
    timeoutSec: 30,
    statusMessage: "checking",
  });
  assert.throws(() => codexHookFormToCommandEntry(createEmptyCodexHookForm("user")));
  assert.equal(isCodexHooksFeatureEnabled(undefined), true);
  assert.equal(
    isCodexHooksFeatureEnabled({
      config: { features: { hooks: false } },
      origins: {},
    }),
    false,
  );
  assert.deepEqual(codexHooksFeatureEdit(false), {
    keyPath: "features.hooks",
    value: false,
    mergeStrategy: "replace",
  });
  assert.deepEqual(codexHookEnabledEdit("proj-hook", false), {
    keyPath: "hooks.state",
    value: { "proj-hook": { enabled: false } },
    mergeStrategy: "upsert",
  });
  assert.deepEqual(codexHookTrustEdits(view.pendingTrustHooks), [
    {
      keyPath: "hooks.state",
      value: { "proj-hook": { trusted_hash: "hash-1" } },
      mergeStrategy: "upsert",
    },
  ]);
});
