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
