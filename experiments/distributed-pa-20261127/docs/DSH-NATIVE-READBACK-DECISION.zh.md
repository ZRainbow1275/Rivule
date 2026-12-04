# Rivule × DSH Squad｜接入决策

建议先做单向只读桥。Squad 保持 DSH 组队、离线委派与成员审批；Rivule 只汇总同一项目里 DSH 和 A2A 各自已存在的任务。不要接管 Relay、复制 DSH 或绕过接收人的权限。当前只做离线验证，V388 不动。

| 路径 | 原仓已核对 | 这里的决定 |
|---|---|---|
| DSH 同机原生工具 | get_delegation_status 按原委派 ID 返回方向、对端、投递状态、执行状态、执行修订号，以及可分享摘要与结果 | 候选。发送方节点先绑定原单，核对方向和对端；只传状态。摘要、输出链接和正文默认不离节点 |
| DSH 本地状态 HTTP | local/state 返回计划、全部委派、成员和本机诊断；只接受回环请求。固定版本未见按委派 ID 查状态的 HTTP GET | 不暴露、不代理、不依赖全量抓取。暂不需要复制数据库或开放管理口 |
| Squad Relay | 发件箱 RelayTransport 成功返回 STORED_BY_RELAY；Direct 只有见有效节点回执才返回 RECEIVED_BY_NODE；接收人自己的执行状态独立回传 | 看板分别显示「投递」「执行」「数据新鲜度」。Relay 已存且对端已在等待本人可以同时成立；不补造“节点签收” |
| A2A | 先前用 Agno GetTask 和 DSH 模型跑双席位，任一离线另一条可交付 | 统一项目看板可继续验证；保持两条任务的独立来源和单号 |
| 成果 | DSH 原工具可含文字、链接及可选 SHA-256 | 完成只到「成果待验」，不下载链接、不自动接受附件。真正交付需另一道验收 |

DSH 原仓固定 Git 提交 4855be3a5f03f9144f86a7c9e8dfdd1c085a47f5。新实验用其未改原生状态读取函数，替换为本地合成委派行，不运行 DSH 宿主或真实 Relay；五个新用例与前一轮五个跨体系用例共 10 个通过。覆盖回读丢失后原单恢复、Relay 投递和执行并存、Direct 投递进度先于执行修订、乱序与串单、输出正文不进看板。生产桥仍需明确的来源绑定与真实回执检验；实验节点身份来自控制夹具，未做身份认证实测。

如果放行，最小试点只用自有的两个隔离 DSH 节点和一条 A2A 测试任务：在 Squad 手动建单并让接收人保留审批；Rivule 只读；断开一端再恢复，查原单不重派，检查同板投递/执行/待验三层。没有独立的最小授权入口时，用人工确认的状态快照先试，不把本地管理接口公开。不急着决定，这一步需另行批准，未安装、未连真实节点、未上线。

复现：从固定提交取得 packages/plugin/src/host/tools.ts 原字节（Git blob 96c75fb58464475790289f5416bee16c073a4fa9），指定 DSH_TOOLS_SOURCE 指向该文件；node --test tests/dsh-native-readback-lab.test.mjs tests/two-ecosystems.test.mjs。原仓参考：[native status tool](https://github.com/zhouCode/dsh-squad/blob/4855be3a5f03f9144f86a7c9e8dfdd1c085a47f5/packages/plugin/src/host/tools.ts)、[HTTP](https://github.com/zhouCode/dsh-squad/blob/4855be3a5f03f9144f86a7c9e8dfdd1c085a47f5/packages/plugin/src/host/http.ts)、[transport](https://github.com/zhouCode/dsh-squad/blob/4855be3a5f03f9144f86a7c9e8dfdd1c085a47f5/packages/plugin/src/host/transport.ts)。

## 2026-12-03 补验：三种中断，三种处理

上游 v0.9.2 的 [Chromium CI](https://github.com/zhouCode/dsh-squad/actions/runs/35211027896/job/105168301638) 已跑过 DSH 自身的两种续接：接收端离线且 Relay 重启后完成原委派；接收端停在人工确认时重启后继承原会话。试点直接采用这两条作为上游基线，不再重复把它们列作 Rivule 独有能力。

| 场景 | 原单应有表现 | Rivule 验收 |
|---|---|---|
| 仅状态查询断开 | 最后一次记录保留 | 连接标为不可用，不改变原单、不重派 |
| 人工确认期间接收进程重启 | 继续等待，同一会话可完成 | 原单和审批权都留在接收方 |
| 活跃执行时接收进程停止 | 原单回传 `FAILED / EXECUTION_INTERRUPTED` | 同板区分普通失败，显示「执行中断 · 实际动作待核对」；派单数不增加；独立 A2A 可到待验 |

第三行有两种不同证据：[DSH 启动源码](https://github.com/zhouCode/dsh-squad/blob/4855be3a5f03f9144f86a7c9e8dfdd1c085a47f5/packages/plugin/src/host/service.ts#L430-L450) 固定区分活跃执行中断；[Rivule 原看板实验](./DSH-A2A-EXECUTOR-RESTART.zh.md) 已区分精确错误码和普通失败。本次从原 GitHub 分支恢复并复跑全部七个看板用例，均通过。单独的原生读回解码器只投影基础状态，原因由看板层保留。真实跨体系联测仍留给试点决定；先用无副作用夹具，不用用户账号，不改 V388。

## 2026-12-04 补验：OpenClaw A2A 的三道恢复验收

先固定实际 Gateway 和 A2A 插件版本。每道由宿主只创建一次无副作用任务，记下提交数、原任务 ID、最近一次可核验回执时间与产物状态；测完再对照 Rivule 卡片。测试项来自[官方查询与保留说明](https://docs.openclaw.ai/channels/a2a#a2a-10-limitations)，不是试点实跑结果。

| 故障条件 | 验收 |
|---|---|
| 只断开观察端，保留原任务 ID | 恢复后由宿主查询原 ID；看板承接状态，完结与产物可用分别验收。原单数仍为 1 |
| 原任务执行中，Gateway 中途重启 | 已结束记录可保留，执行中的推理不续跑。宿主记录观察到的失败或查不到；不把未知改成已取消，也不重派 |
| 终态任务超时或被容量淘汰 | 官方上限为完成后 24 小时、每账号 500 条；找不到时显示「原单回执已不可查」，保留本地最近一次经核对的状态与时间，不承诺跨该窗口去重 |

[快速开始和查询示例](https://docs.openclaw.ai/channels/a2a#poll-a-task)使用同一 peer token 做提交和读取。权限留在已获授权的宿主侧；给看板的是固定原单的必要状态回执，不提供 token、通用转发入口、正文或附件。没有这样的只读出口，先用核准的手工快照。实际部署与 V388 保持不动。
