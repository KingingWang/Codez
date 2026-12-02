# 辅助对话创建优化验收（2026-12-02）

## 结论

右侧「＋ → 辅助对话」的真实界面对照共 40 次，全部成功。32 MiB / 128 MiB 合成历史的
点击到可输入 P50 分别降低 **56.4% / 66.8%**，均达到计划的 ≥50% 目标。
创建中首次可见反馈独立采样 10 次，P50 62.1 ms / P95 76.7 ms，低于 200 ms 目标。
这些结论限于本轮本地 Linux、父会话已经真实就绪的隔离实验，不承诺所有现场都能秒开。

## 背景、证据与修复机制

用户反馈的是右侧新建入口，而非打开既有 subagent 会话。当天附件日志没有足够的创建阶段
计时，不能逐次归因用户现场；以下根因由基线源码和隔离运行证明：

- 基线虽然使用 `thread/fork(excludeTurns=true)`，随后仍 full 分页读回界面不显示的继承正文。
  改为读取真实轮次元数据、与父 ID 求交，只补齐自有轮。Native 仍完整持有继承历史。
- 原先先发布 loaded 再异步补裁剪边界，会暴露缺边界的中间态。现在由 store 唯一原子安装
  thread、边界与 loaded，再发布一次；冷加载的最终 live 合并与安装之间没有 await。
- 既有 pending registry 只在结束时通知，创建中没有及时反馈。现在开始即通知，重复请求共享
  同一次创建结果；显示意图由 Side Pane 冻结和裁决。导航接管后迟到结果只登记原作用域，
  切回也不恢复自动激活权。

显式 legacy 历史与 historyRuns 查询仍按需返回完整内容；首帧、首发不补读隐藏正文。
父不可读时完整加载、不猜测裁剪；普通线程的授权及 resume 顺序不变。新诊断只记录有界
聚合耗时和计数，不含正文、路径或凭据。

## 正式 UI 对照

单位为毫秒；每格 10 次，最近秩法、不插值，因此本轮 P95 等于最差样本。

| 历史正文 | 优化前 P50 | 优化后 P50 | P50 降低 | 优化前 P95 | 优化后 P95 | 结果       |
| -------- | ---------: | ---------: | -------: | ---------: | ---------: | ---------- |
| 32 MiB   |     2662.2 |     1160.5 |    56.4% |     4021.9 |     3345.6 | 20/20 成功 |
| 128 MiB  |     6966.5 |     2315.4 |    66.8% |    10040.3 |     3089.1 | 20/20 成功 |

四个 run ID：`formal3-baseline-32mib`、`formal3-baseline-128mib`、
`formal3-candidate-32mib`、`formal3-candidate-128mib`。原始顺序值如下，不筛慢样本：

```text
baseline 32:  2510, 2791.7, 2328.9, 2340.2, 2662.2, 2929.2, 2804.7, 2270.3, 4021.9, 3139.2
candidate 32: 1131.1, 873.7, 1450, 998.3, 2640.4, 1272.1, 1160.5, 1635.4, 3345.6, 979.3
baseline 128: 6966.5, 7142.1, 8358.6, 7779.7, 8610.8, 10040.3, 6452.7, 5636.2, 6618.7, 5461.5
candidate 128:2807.8, 2511.1, 2315.4, 3036.2, 2027.9, 1783, 2405.7, 2304.9, 1933.7, 3089.1
```

口径与约束：

- t0 为实际菜单入口完整 pointer/mouse 手势；t1 为真实 child composer 可编辑、可见，
  再等两帧 rAF。使用同页 `performance.now()`，不以 ACK 或诊断代替。
- 点击前父 pane 身份正确、真实 rows ≥1、composer 可编辑可见、workspace 桥存在、
  无 bridgeError 且不能停止；runtime 状态沿标准 helper 的语义（无 canStop 时缺省 idle）。
  父冷加载和准备耗时在计时外，两臂用同一门禁。
- 同物理文件系统（device 2082）、相同派生种子、每次复制独立 HOME；连续独占窗口，
  不并行运行 Native/Electron、构建或大型门禁。按四格分组执行，非随机交错采样。
- 原合成单条 assistant 超过既有 256 KiB row cap；只在派生夹具拆成 ≤128 KiB 的 item，
  保留拼接正文、事实、turn IDs 和其余记录。40/40 路径重写证明通过，两臂同档 fixture SHA 相同。
  原始种子不改，派生副本的可重建 SQLite 缓存可恢复归档。
- 40/40 点击前真实就绪、ACK accepted 恰一条、child 初始 rows=0 且输入可编辑、无页面错误；
  四格构建指纹前后都相同。20/20 candidate 各有一条成功聚合诊断。
- 旧 v1 的父未就绪/提前点击，以及恢复前 formal2 的样本保留为观察，不混入本表。

固定基线 `519d2455066b09770d21aabac5817947f3b249fc`；Node 24.14.0、
Electron 44.7.0、Native `codex-cli 0.163.0`。
Native binary SHA256 `f6643ec1fc58e5b8f8e8b2ddbaa204ae9f6648798362c4968afd5e8b2c061b0d`；
候选 bridge SHA256 `61da929022a19f0f96e30ee67c42d863018608fded2f320ef08312d0db8926c3`；
计时脚本 SHA256 `640475d7b935a1c0d93901ffdd47808535b7ea858e03aacc559b9be0b9ba6e78`。
完整本地证据在 `.omx/artifacts/side-chat-ui-latency/`，不作为发布包内容。

同批候选 Host 诊断的 P50：32 MiB fork RPC 557 ms / metadata 6 ms / command total 567 ms；
128 MiB 为 1502 / 10 / 1515 ms。这是命令内阶段，fork 是客户端观察的 RPC roundtrip，
不是 Native 内部复制剖析；不含命令准入前父 ensure 或 Renderer/Host 等待。
各阶段独立取中位数，不能相加或拿算术残差当作已定位的内部瓶颈。

## 正确性与工程验证

| 检查                                    | 真实结果                                                                |
| --------------------------------------- | ----------------------------------------------------------------------- |
| Root typecheck、E2E 类型、fixture check | 通过；fixture 有 2 条已登记 marker 警告                                 |
| Root lint                               | 620 warnings / 0 errors；不将告警写为零                                 |
| React Hooks 专项                        | 基线 67 → 66 条，新增诊断 0，rules-of-hooks 0                           |
| Bridge 功能 + 独立 cold usage 探针      | 合计 922：917 通过 / 5 个既有跳过 / 0 失败                              |
| Host 诊断回归                           | 10/10 通过                                                              |
| 新增工程回归                            | 19/19 通过，已登记 engineering manifest                                 |
| Native Desktop 交互                     | 4/4 通过，0 flaky；即时反馈、重复合并、失败收口、迟到不抢焦点、真实首发 |
| Desktop / bridge 构建                   | 通过                                                                    |
| Root fmt:check                          | 仍失败 1609 个文件，与干净 HEAD 失败路径集合相同，无新增格式偏差        |

cold usage 的 60 ms 预算、断言和源码未改。基线与候选同文件负载下都出现过波动，
按已审查协议在独立进程执行该探针，其余 921 个功能用例完整执行；历史失败记录保留。
详见[覆盖矩阵](conversation-session-e2e-coverage-matrix.md#ssc43ssc50创建性能与即时反馈)。

Native active-parent 窄代表证明父 active/queue/held SSE 保持、自有行未误隐藏、fork 一次、
继承 full 读取为 0、首发 provider 边界一次，不替代 Desktop 权限/Goal 交互证据。
同种子 matched many-small 的直接 V4 ready P50 14001.061 → 1371.597 ms（降低 90.204%），
完整性 20/20；它不含 Renderer/父冷激活，且保留候选 14.63 秒慢样本，不能据此宣称尾延迟已解决。

## 明确保留的边界

SSH 代表验收经用户确认延期，未计通过；整机冷重开双 delivery、权限/Goal 和其他平台的
未执行场景仍保留 partial/planned。交互候选保持 `manual-review/pending`，未转正或 Docker 准入。
用户允许本轮依据相关源码和运行证据收口，不宣称完整读取 AOCI 全库。
AOCI 索引维护同样经用户于 2026-12-02 明确延期，未记为完成：维护在稳定态返回
`review_observed_evidence`，待审阅的 observe 变更有 19594 项（新增 17045 / 移除 2543 /
变更 6），主体是 `packages/desktop/.e2e-cache` 与 `packages/desktop/out` 下的构建产物
source map，超出本次修复范围。已核对策略身份对齐、无 Recovery 或第三方冲突、未发生正式
索引写入；未确认任何未读证据，也未为绕过该门禁收窄 Managed Scope。
后续提交的远程构建验证与本地性能、候选转正分别记账。
