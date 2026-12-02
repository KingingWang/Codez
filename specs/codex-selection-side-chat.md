# Codex 辅助对话（selection side chat）

## Outcome

Codex 运行时（codex-bridge）支持 `createSelectionSideSession`：右侧面板「辅助对话」、会话划词「在辅助对话中提问」、Markdown 预览划词、`/side`、`/btw` 五个入口都能创建隐藏子会话并在右侧标签打开。语义与 legacy codez-cli 运行时（`apps/codez-cli/.../session-fork.ts` 的 `selection_side_chat`）对齐：child 继承父会话已落盘历史作为模型参考上下文，但不在 UI 展示继承历史；child 不出现在左侧任务列表。

## 语义与所有权

- child 的唯一事实所有者是原生 Codex 线程；bridge 不引入任何本地持久化文件。
- 创建：`thread/fork { threadId: <parent>, threadSource: "codez_selection_side_chat", excludeTurns: true }`，不截断（继承全量历史）。`excludeTurns` 只省略响应中的历史，不改变原生继承内容；fork 保留源 turn id，且 fork 后线程立即可 `turn/start`。
  - fork 是有副作用的创建命令，只执行一次，不能在响应超限或超时后盲目重试。历史体积与模型上下文占用无关：完整历史超过 bridge 的 32 MiB 单帧限制时，缺省 fork 回包会被丢弃，即使原生 child 已成功创建。
  - `threadSource` 是原生 rollout 持久化字段（`SessionMeta.thread_source`），`Feature(String)` 变体接受任意字符串并原样回读；bridge 用它作为「这是辅助对话 child」的标记，重启后仍可识别。显式 fork（`forkAssistant`）不携带该标记，不受影响。
- 任务列表隐藏：bridge `projectSessionsIndex` 过滤 `threadSource === 标记` 的线程。不用原生 `thread/archive`——归档是用户可见语义，且归档会级联归档后代线程。
  - 该过滤依赖原生 `thread/list` 返回 `threadSource`；旧版本原生 list 链路丢失该字段期间，child 会被 sessions-index discovery 播种进 `tasks-index.sqlite` 主列表。修复路径：syncer 首帧对「不在可见 index」的存量行逐条 `session/read`（`existing-only` + `index` 载荷）确认 `sessionKind === "selection_side_chat"`（`projectLegacySnapshot` 以 threadSource 推导）后软删，只清理派生索引行，不动 Agent 转录。
- 继承历史裁剪与创建快路径：
  - 热路径：`thread/fork(excludeTurns=true)` 仍只执行一次，原生完整保存继承正文。bridge 用 `thread/turns/list(itemsView="notLoaded", sortDirection="asc")` 分页读取 child 真实轮次元数据；与已加载父线程 turn ID 求交，父缓存缺失时也只分页读父元数据。已证明继承的轮保留编号、状态和时间，不读其正文；未命中集合的自有轮必须通过既有只读分页入口完整补齐。合并父线程配置后，`ThreadStateStore` 同步原子登记 thread、sideChat 边界及 loaded 状态，再发布变更；不先发布无裁剪边界的 partial ready。不重复 `thread/read`、`thread/resume` 或 `thread/queue/list`，首次订阅和首发复用可见历史完整的缓存。
  - 冷路径：带标记和 `forkedFromId` 的线程使用同一「child 元数据 → 父 ID 求交 → 补齐自有正文」规则。边界必须在 resume 回放可消费之前安装；自有轮始终要求 full，已证明隐藏的继承轮允许 notLoaded。父读取失败（删除/跨 workspace）保持现有 fail-open：完整加载、不裁剪；不猜测隐藏。已建立的集合不随父后续新增/revert 改写；冷恢复时父已 revert 的既有 provenance 局限不在本次解决。没有自有轮时跳过全 rollout 的问答历史扫描；已有自有轮仍保留该扫描，不承诺消除其全部 IO。
- 按需正文：legacy session/read/messages/resume 与 historyRuns 查询由同一 store 按需补全，保留原响应（通用 session/read 的 contentProfile=index 仍先保留完整消息身份再剥离重字段，与 resident-only session/index/read 不同）；同轮 in-flight 合并，await 后复核 state identity/epoch/deletion 并保留实时终态。定向 session/list、resident-only session/index/read、V4 首次订阅/rows/分页/首发不为隐藏历史触发 full 读取。基于 row 的命令投影使用同一 hiddenTurnIds，不改变准入。
- 回放：继承轮生命周期仍合并身份、状态、时间与终态保护，但不补读或积累继承 item/delta 正文。自有轮缺正文仍补齐，不降低可见行 full 校验。计划进度只从非隐藏轮派生，Plan 模式配置继承不变。
- UI 侧能力与模型继承：
  - 右侧面板 `SelectionSideChatPane` 必须透传宿主 `isDesktop`，使桌面端辅助对话 `SessionPane` 启用 `useCodexModelCatalog` 与 `nativeCodexSession`，从 child 初始快照恢复继承的模型、思考等级、权限模式与 Plan 状态；若父会话未选择模型，则辅助对话保持未选模型状态，允许创建无模型辅助对话。
- 边界指令：child 的第一条自有输入（创建命令的 `firstInput`，或之后对该 child 的首条 `sendText`）由 bridge 在文本前拼接边界指令（与 legacy `SELECTION_SIDE_CHAT_BOUNDARY` 同文案：继承历史仅供参考、不自动继续父工作）。判定「尚无自有输入」= 当前 turns 全部属于 inheritedTurnIds。指令只进模型上下文；UI 裁剪按 turn 归属判定，不解析文本。
- `firstInput.modelSelection` 存在时经 `selectionOverrides` 随首个 `turn/start` 下发；缺省继承父线程原生设置。
- writer-conflict 只读父会话允许创建（fork 不取源写锁，与 `forkAssistant` 同一逃生通道）。

## 事件顺序

```text
UI dispatch createSelectionSideSession(parent)
  → bridge: thread/fork(parent, threadSource=marker, excludeTurns=true)（仅一次）
  → Codex（唯一历史所有者）: 持久化完整继承历史，返回 child 元数据
  → bridge: thread/turns/list(child, itemsView=notLoaded) + 真实父子 ID 求交
  → bridge: 仅补齐自有正文 + inherit parent config + 原子安装 sideChat/loaded
  → firstInput?  → child turn/start(指令 + text)（只落 child，不进父 queue）
  → ACK accepted { sessionId: childId }
  → UI 打开右侧 selection-side-chat tab → v4 订阅 child → snapshot 只含 child 自有 turns
```

## 失败语义

- 任一原生请求失败 → ACK `failed / codex.commandFailed`，`message` 携带原生错误；不产生半注册 child（fork 失败即整体失败；fork 成功但首个 turn/start 失败时 child 仍存在，用户重试发送即可——与 legacy 「child 先注册、首输入失败可重发」语义一致）。
- UI 创建失败必须可见：ACK 的 `message`（而非仅 `reasonCode`）进入错误提示，不再只写日志。
- 复用既有 child 的存活探测（`session/read`）在 bridge 下的「不存在」错误文案与 legacy `sessionNotFound` 不同，UI 判定需同时覆盖两种签名。
- 不支持的 session 接口在历史恢复之前明确返回 method-not-found；生命周期探测不应先恢复历史再回答不支持。

## 创建反馈与诊断（2026-12-01）

- Renderer 的既有 pending creation registry 是唯一在途创建事实所有者；标签、焦点和显示意图仍归 Side Pane 所有。请求开始即通知 UI，当前父作用域显示“正在创建辅助对话”；不创建假 session、正式编号或提前输入草稿。成功 ACK 后才登记真实标签，沿既有订阅就绪门禁开放输入。
- 反馈验收使用至少十次受控 UI 采样，按最近秩法报告 P50/P95，目标均 ≤200ms；小型 case-local 夹具的反馈采样不代替大历史创建耗时对照。
- 同一个在途创建键合并请求，合并的等待者共享同一次结果显示裁决；成功后下一次固定入口仍新建。参数命令不同文字不合并，各自保留创建时的显示意图，引用保留既有准确 child 路由。失败移除 pending 并显示原因，不自动 fork 重试。
- 点击时固定 workspace identity、remoteSessionId、父 ID 和显示意图；切任务、切 workspace、主动切标签或收起面板后，迟到结果仅登记原父作用域，不抢当前焦点、不重新展开。该次显示意图一旦被主动导航接管就保持失效，切回原任务或重新展开不恢复旧请求的自动激活权。Main/relay 不增加状态。
- ACK 的激活裁决同时核对当前 render 的父 owner 与 workspace key，不能只等 passive effect 推进导航代数。写入目标仍按当前 live Side Pane 状态对应的 memory key 选择，保证 workspace 切换提交与 effect 同步之间，迟到标签被登记到原作用域而不被后续同步覆盖。
- 每次创建只记录一份安全聚合诊断：fork、metadata paging、registration、首输入和总耗时、页数、继承/自有轮数、结果；无正文、参数、路径、凭据。bridge 经既有 stderr 输出，Host 严格校验闭合字段后以生命周期 info 落盘，远端也能随导出日志查看；不写 snapshot 或业务状态。诊断失败不影响 ACK。

## 验收

- 五个入口在 Codex 运行时下创建 child 并打开右侧标签；左侧任务列表不出现 child。
- child 副屏只显示 fork 之后自有 turn；划词引用经 UI 本地事件落入 child composer。
- 首个模型请求（mock provider 观察）正文以边界指令开头。
- 应用重启后 child 仍可打开、仍隐藏于任务列表、仍裁剪继承历史（load 冷路径）。
- 超过 32 MiB 的合成父历史仍可创建 child：fork 仅执行一次且不携带历史回包，原生完整保留 inherited turn/item，bridge 快路径不请求其正文；初始 snapshot 无继承行，首次自有输入带边界指令；已有配置继承不变。首发不能把全量读取延后。
- 1/32/128 MiB 及大量小轮次隔离夹具记录至少十次样本；反馈目标 ≤200ms，32/128 MiB 点击到可输入中位改善目标 ≥50%。分别报告原生复制与 bridge 准备，原生复制主导时如实记录未达标，不仅凭 loading 提前显示宣称修复。
- 大历史 UI 对照须先确认父会话真实快照和可编辑输入已就绪，再点击固定入口；仅有父 pane 的 `data-session-id` 不算就绪。父冷恢复期间提前点击属于另一种情形，样本单列保留，不与父已就绪对照混用。计时终点仍为真实 child 可见且可编辑，不改为 ACK 或命令内诊断。
- 分页失败时返回显式失败，不再次 fork；同一 commandId 重放遵循既有 ledger 的失败/未知结果边界，不生成重复 child。
- `pnpm typecheck`、`pnpm lint`、bridge 单测通过。
