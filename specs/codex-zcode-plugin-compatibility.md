# ZCode official plugins in Codex desktop

## Product contract

The desktop plugin-store entry opens the existing ZCode store experience in Codex mode.
Its Public segment presents the available official ZCode catalog, and its install,
enable, update and uninstall actions operate on the same native Codex plugin state
as Codex CLI. Installing is an explicit user action; opening the store must not
install or enable a plugin. Changes to the user's Codex configuration are visible
to other Codex clients on the same host.

The official online catalog uses the published ZCode marketplace identity
`zcode-plugins-official`; Codez's existing canonical UI identity remains
`codez-plugins-official`. Only the configured official source may map between
these identities. A personal source claiming the canonical identity is rejected.
Built-in definitions without shipped package assets are not installable entries.
The existing desktop Browser/CUA broker remains the Codex browser owner; the
ZCode-only node-repl host is not a separately installable Codex plugin.

## Owners and delivery

```text
Store action → IPluginManagementService → Host identity/lease route
  → Codex bridge (official catalog + native marketplace materialization)
  → Codex app-server plugin/marketplace RPC → Codex config and installed cache
  → bridge catalog read → Host projection → desktop continuous / mobile replayable UI
```

The bridge owns only the generated official-marketplace directory and catalog
snapshot; it must not keep an independent installed/enabled truth. Codex owns
the native marketplace registration, installed files, effective enablement and
the associated user configuration. The generated local marketplace stays on
the same execution host as Codex, and must outlive the native registration.
Each `createCodexProcess(options)` connection owns only that child process's
workspace environment. The bridge entrypoint in `main.ts` is the sole owner of
physical cwd resolution and passes that resolved path as `options.cwd`;
`createCodexProcess` derives the routing identity from
`options.workspaceIdentity?.trim() || options.cwd` and applies both values to
the app-server child without changing the caller's `options.env`. The generated
marketplace remains workspace-agnostic and never contains a workspace cwd.
For Codex runtime, plugin requests use the target workspace's existing
read-only Host attachment; only legacy ZCode uses the synthetic local
plugin-management workspace. Otherwise remote installs could target the
wrong machine and bridge identity validation would reject the request.
`workspaceIdentity?.trim() || workspacePath` remains the attachment routing key;
the actual workspace path is passed as the native cwd. Remote workspaces must
materialize on the remote host, never on the desktop machine.

## Built-in marketplace registration (Settings → Codex panel)

The Settings → Codex plugins-and-marketplaces panel talks to Codex through the
scoped native `codex/request` passthrough and never crosses the store control
plane, so the bridge itself must make the built-in official marketplace
visible there:

- At bridge start the official marketplace is registered from the last
  verified on-disk snapshot when one exists; startup never touches the
  network. The first native `plugin/*` passthrough completes registration,
  materializing the catalog on demand when no snapshot exists yet.
- Registration is idempotent per bridge process and shares one in-flight
  promise. It never overwrites a same-named foreign source and never fails
  the triggering native read: failure degrades to a no-op that is retried on
  the next call.
- The native passthrough enforces the same official invariants as the store
  control plane. Native `marketplace/remove` of the built-in official
  marketplace is rejected. Native `marketplace/upgrade` naming the official
  marketplace runs the materialize-transpile refresh and answers from the
  refreshed catalog, because a local source has no native remote to upgrade.
  A native `plugin/install` served from the official marketplace path
  receives the same post-install hook-trust write as a store install; trust
  failure leaves hooks untrusted without failing the install.

## Compatibility pipeline (materialize + transpile)

Every official plugin install is served from a bridge-materialized local
marketplace. Refresh downloads each catalog entry's published zip artifact
from the official CDN, verifies the catalog-pinned SHA-256, extracts it with
zip-slip protection, and runs a deterministic transpiler before exposing the
plugin to Codex. The published zip is the only trusted artifact; no Git
working-tree content is used. Transpiled output is staged under a temporary
directory and swapped in atomically; a failed refresh never disturbs the last
good materialization.

The transpiler applies data-driven component rules instead of per-plugin
special cases, so new official plugins and new versions flow through the same
pipeline without code changes:

### Per-workspace runtime environment

`createCodexProcess` injects these bridge/runtime reserved names into every
app-server child:

- `ZCODE_PROJECT_DIR`, `CLAUDE_PROJECT_DIR`, and `ZCODE_WORKSPACE_ROOT` equal
  the physical `options.cwd`;
- `ZCODE_WORKSPACE_IDENTITY` equals the explicit nonblank
  `options.workspaceIdentity`, or `options.cwd` when omitted.

Providing a different value for one of these names in explicit `options.env`
is an immediate startup error; the identical value is idempotent. Stale values
inherited from the bridge environment are always overwritten by the values for
the current cwd/identity. Two processes with the same cwd but different
workspace identities must keep their identity values separate, and neither
process may mutate its parent environment.

Official plugin materialization also reserves `ZCODE_PLUGIN_DATA` and
`CLAUDE_PLUGIN_DATA`. A stdio server may not override any project, identity,
or data reserved name with a literal value: such a server is dropped with a
warning. The generated marketplace is independent of workspace cwd/identity.

1. Manifest: `.claude-plugin/plugin.json` is used when present; otherwise a
   Claude-compatible manifest is synthesized from `.zcode-plugin/plugin.json`.
   Manifest path fields (`skills`, `commands`, `hooks`, `mcpServers`) are
   normalized to the `./`-prefixed form Codex requires. Manifest fields that
   name components Codex cannot execute (`channels`, `lspServers`,
   `outputStyles`, `settings`) make the entry unavailable with an explicit
   reason. Unknown fields that Codex ignores pass through untouched.
2. MCP servers (`.mcp.json` or inline `mcpServers`): stdio and
   streamable-http transports are supported. `${ZCODE_PLUGIN_ROOT}` and
   `${CLAUDE_PLUGIN_ROOT}` bake to the absolute materialized plugin path
   (Codex copies local installs into its own cache, so baked paths must point
   at the stable materialized directory). A `cwd` of `${ZCODE_PROJECT_DIR}` /
   `${CLAUDE_PROJECT_DIR}` is dropped so the server inherits the per-workspace
   app-server cwd. For the three project variable names above, an exact
   `${ZCODE_PROJECT_DIR}` or `${CLAUDE_PROJECT_DIR}` env value is moved from
   literal `env` to Codex `env_vars`, including the matching alias, while
   existing string and `{name, source: "local"}` entries are deduplicated by
   variable name. Every official stdio server also inherits
   `ZCODE_WORKSPACE_IDENTITY` through `env_vars`. Non-standard keys, partial
   concatenation, defaults, nested references, unknown variables, and literal
   reserved values drop that server with a warning. HTTP servers never receive
   stdio-only `env_vars`, project env, identity, or plugin-data fields.
   `${user_config.<key>}` bakes the declared default; a use without a declared
   default drops that server with a warning. `${ZCODE_BASE_URL}` resolves to
   the configured Codez endpoint origin.
   `auth: {type: "zcode_official"}` on an HTTP server becomes
   `bearer_token_env_var: "CODEZ_ZAI_OFFICIAL_MCP_TOKEN"` and marks the plugin
   as requiring z.ai account auth; any other unrecognized `${...}` variable,
   transport, or auth shape drops that server with a warning. When a plugin
   declares MCP servers and every server is dropped, the entry is
   unavailable. Legacy SSE transports are unsupported.
3. Plugin data: the native root is
   `<CODEX_HOME>/plugins/data/<pluginName>-<marketplaceName>` (using the
   generated official marketplace identity). `OfficialPluginMarketplace`
   derives it from the current isolated/actual Codex home and supplies it to
   the transpiler; every official stdio MCP server receives the same value in
   both `ZCODE_PLUGIN_DATA` and `CLAUDE_PLUGIN_DATA`. The path is keyed by the
   stable plugin/marketplace compound id, not by version, so updates reuse it,
   different plugins stay isolated, and generated version GC never deletes it.
   Marketplace refresh only derives and bakes that stable path; it never creates
   `CODEX_HOME` or any plugin data directory. Native plugin execution owns later
   data creation, so a runtime creation error is visible from that MCP execution
   rather than degrading catalog availability during refresh.
4. Timeout: a positive safe-integer `timeoutMs` becomes
   `tool_timeout_sec = timeoutMs / 1000`, preserving fractional seconds.
   Missing `timeoutMs` generates no timeout field. Zero, negative, non-finite,
   non-safe-integer, or non-integer values, or a `timeoutMs` that conflicts
   with an existing `tool_timeout_sec`, drop that server with a warning; an
   existing `tool_timeout_sec` without `timeoutMs` is preserved.
5. Hooks (`hooks/hooks.json` or inline `hooks`): command hooks pass through;
   ZCode `type: "process"` handlers (command + args) are rewritten to
   shell-quoted `type: "command"` strings. POSIX quoting escapes backslashes,
   quotes and backticks; Windows `cmd /C` quoting preserves single backslashes
   in executable and argument paths instead of applying POSIX escaping.
   `${ZCODE_PLUGIN_ROOT}` rewrites to
   `${CLAUDE_PLUGIN_ROOT}`, which Codex expands for plugin hooks at discovery.
   Exact project-directory arguments become `.`; a project placeholder
   followed by `/` or `\\` becomes the corresponding safe `./` or `.\\`
   relative path. Other concatenations, nested references, URLs, defaults, and
   unknown variables are not provably independent path arguments and drop that
   handler with a warning. `${ZCODE_PLUGIN_DATA}` rewrites to
   `${CLAUDE_PLUGIN_DATA}`; existing `${PLUGIN_DATA}` and
   `${CLAUDE_PLUGIN_DATA}` forms remain unchanged so hooks and MCP servers can
   share one native root without rewriting legacy semantics.
   Events outside the Codex hook model are dropped with a warning.
6. A ZCode/Claude manifest `ui` declaration is removed from the Codex-clean
   manifest and produces an explicit warning: ZCode UI surfaces are
   unavailable in Codex. Compatible non-UI components may still install.
7. Skills and commands are copied unchanged; Codex resolves matcher aliases
   (`Edit`/`Write` → `apply_patch`, `Agent` → `spawn_agent`) itself.
8. Content scan: plugin text assets are scanned for markers of ZCode-only
   runtime coupling (`node_repl`, `control-browser`, `BrowserRecordingAPI`,
   `browser_use`, `computer_use`). Matches do not block installation but
   surface as per-plugin capability warnings, because instruction-level
   coupling degrades gracefully while tool-level coupling does not.
9. Anything not recognized by these rules never produces a silent partial
   success: the entry is either available with enumerated warnings or
   unavailable with a concrete reason.

The bridge stores transpile outcomes in a sidecar metadata file next to the
generated marketplace.json; Codex only ever reads the Codex-clean
marketplace.json. Available entries carry `AVAILABLE` policy; unavailable
entries keep `NOT_AVAILABLE` so native Codex install is also blocked.
Each plugin version materializes under its own `plugins/<name>/<version>`
directory so an installed older version keeps working until the user updates;
directories for versions that are neither in the catalog nor installed are
pruned after a successful refresh.

## Official auth token delivery

Official HTTP MCP servers authenticate with the desktop's z.ai OAuth access
token (`oauth:zai:access_token`). The services layer reads the credential at
agent-spawn time and exports it to the Codex bridge process as
`CODEZ_ZAI_OFFICIAL_MCP_TOKEN`; the bridge child app-server inherits it and
Codex resolves `bearer_token_env_var` from its own process environment, so the
token never touches disk in materialized files. A missing token never blocks
installation or other components: the affected MCP servers fail authentication
visibly, and the store surfaces a login hint on the plugin. Remote workspace
bridges have no credential store access, so official-auth MCP servers remain
unavailable there until a token relay is designed.

## Plugin hook trust

Codex gates plugin hooks behind per-hook trust persisted in user config. After
a successful official install or update, the bridge enumerates the plugin's
hooks via `hooks/list` and writes each hook's current hash to
`hooks.state."<key>".trusted_hash`, limited to plugins installed from the
generated official marketplace. This mirrors the trust Codex grants
workspace-listed plugins automatically; hooks from any other source are never
trusted by the bridge. Hash changes on update re-enter the same trust flow.

Plugins whose required runtime depends on ZCode-specific auth, missing package
assets or incompatible hooks/MCP must not report a successful Codex install.
Unavailable official entries remain visible in both card and detail views. The
bridge supplies `availablePlugins[].installationUnavailableReason`; the UI
projects that reason to `StorePluginItem`, disables every install entry point
(button and example-prompt fallback), displays localized explanatory copy, and
retains the backend reason as detail tooltip content. Available entries may
carry `officialWarnings` and `officialAuthRequired`; the UI shows them as
capability notes without disabling installation. Entries without these fields
keep the existing Codez store behavior.
The unavailable reason and `officialWarnings` must be visible before install
in both candidate and detail surfaces. A declared ZCode UI is therefore
installable only when its compatible non-UI components survive: the button is
disabled by `installationUnavailableReason`, never merely because a warning is
present. These diagnostics do not change Codex's installed/enabled state or
default enablement semantics.

## State and failure cases

1. Enter Public store: enumerate official entries and existing native installs;
   no plugin gets installed or enabled. Unavailable official refresh retains
   the last valid snapshot and displays a recoverable error.
2. Install: resolve the exact official entry and version, register the durable
   local marketplace through Codex if needed, call native `plugin/install`,
   then read back native `plugin/installed`. No success is shown without
   that confirmation. Duplicate requests must not create duplicate installs.
3. Enable/disable: write native Codex configuration and verify the effective
   value; a higher-priority override reports failure.
4. Uninstall: use native `plugin/uninstall`, confirm removal, and retain the
   discoverable official catalog for reinstall. Do not delete unrelated
   native plugins, other marketplaces, or user plugin data.
5. Refresh/update: re-run the materialize-transpile pipeline from the CDN
   catalog so new plugins and new versions flow through unchanged rules; make
   new catalog versions visible, preserve an old working install if catalog
   refresh or upgrade fails, and never trust a hook hash that the current
   pipeline did not just verify.
6. Native catalog and ZCode official catalog are separate sources. Personal
   Codex marketplaces remain available in the Personal segment; collisions
   in names use `name@marketplace` identity.
7. Codex-specific unsupported operations (workspace-only plugin writes,
   ZCode userConfig, ZCode-only plugin host helpers) fail explicitly. Never
   translate them into a global write or silently drop a required component.

## Validation

- Unit: official identity alias only for trusted source, schema/manifest
  validation, zip SHA-256 verification, zip-slip rejection, transpiler rules
  (manifest synthesis, path normalization, variable baking, project env and
  reserved-name conflicts, native data-root isolation/stability, fractional
  timeout conversion, safe hook project paths, UI unavailability, userConfig
  defaults, official-auth rewrite, process-hook conversion, content scan),
  missing or unsupported assets, unavailable CDN, version mismatch, idempotent
  native registration, failure receipt and rollback, startup warm-up from a
  cached snapshot without network, native removal guard, official upgrade
  refresh routing, and hook trust after native installs from the official
  marketplace path.
- Bridge: native installed/enabled/catalog and marketplace lifecycle using
  an isolated Codex home and mock RPC; no developer configuration mutated.
- Native timeout regression: on the same isolated thread, require successful
  MCP discovery and the blocking tool in its advertised catalog before timing
  `tools/call`. Startup protocol negotiation and tool execution have separate
  deadlines. The blocking tool must fail with a native timeout within the
  existing execution bound; do not relax it to accommodate cold startup.
- UI: public catalog and personal sources, install/disable/uninstall/error,
  desktop browser broker remains separate, and English/Chinese labels.
- Desktop: launch the actual Electron client with isolated test data, visit
  Plugin Store, install and exercise one compatible official skill plugin,
  verify native Codex can discover it, then restore the test installation.
- Repository: targeted tests, `pnpm typecheck`, `pnpm lint`,
  `pnpm architecture:check --changed`, and relevant desktop smoke checks.

## Verified evidence (codex-cli 0.158/0.159)

- Local marketplace sources (`{"source": "local", "path": "./plugins/x"}`)
  install, enable, and update through `marketplace/add` + `plugin/install`;
  installs are copied into the Codex cache keyed by version.
- Plugin stdio MCP servers spawn with literal args/env; no variable expansion
  exists in legacy plugin MCP configs, so the transpiler bakes absolute paths.
- Plugin HTTP MCP servers accept `bearer_token_env_var`; Codex resolves the
  token from the app-server process environment (`authStatus: bearerToken`).
- Plugin hooks are discoverable via `hooks/list`, execute only when trusted,
  and trust is writable via `hooks.state."<key>".trusted_hash` config edits.
  Codex expands `${CLAUDE_PLUGIN_ROOT}` in plugin hook commands at discovery
  and maps `Edit`/`Write` matchers to `apply_patch`.
- Plugin skills from local sources are listed as `<plugin>:<skill>` and are
  usable immediately after install.
- Codex ignores unknown manifest fields (`userConfig`, `description_i18n`),
  but ignores manifest path fields that lack the `./` prefix, which the
  transpiler normalizes.
