# n8n：只查询已有运行，不把「运行成功」当作交稿

与 n8n 旗下的 Nod 个人助理分开。n8n 有 [公开 API 密钥与动作范围](https://docs.n8n.io/connect/n8n-api/authentication.md#execution-scopes)。其[官方 CLI 源码](https://github.com/n8n-io/n8n/blob/master/packages/%40n8n/cli/src/client.ts) 对已知执行 ID 调用 GET，默认不主动请求明细。execution:read 本身还允许取明细，所以 Rivule 必须另外锁定请求参数和输出边界。密钥动作范围、项目角色和具体工作流授权是三件事。实验保守限定 2.14.0 起的已核 2.x 模式；旧企业版虽可能支持细粒度，未进本次允许线。

| 输入 | 本席状态 | 不发生 |
|---|---|---|
| 原执行 success | 平台已跑完，等有来源的结果 | 不自动验收、不取运行数据 |
| waiting | 等待中 | 不访问恢复链接、不重派、不续跑 |
| 404 或不可见 | 无可核原单 | 不枚举其他执行、不暴露属于哪席 |
| 429 | 查询受限 | 不自动重试 |
| 同编号但不同工作流或旧席位代次 | 无可核原单 | 不把旧结果写到新任务 |
| 未允许的密钥范围，或请求元数据却返回明细 | 拦下查询或隔离回应 | 不投影原数据、不静默扩大权限 |

记录的键包含所有者、席位、任务、尝试、代次、区、实例、密钥资料别名、工作流和执行号。离线基线只支持数字执行 ID，其他变体待实例契约核对。合成宿主负责提供独立动作范围和项目权验证，权限与原单绑定在返回前再核一次。值相同的执行号不是跨实例全局 ID。只输出固定标签，不返回任何原数据。若明确返回明细字段（包括 null），本候选严格隔离；供方若有合法空字段的版本，需在确切版本核查后单列，不先放宽。

[官方状态枚举](https://github.com/n8n-io/n8n/blob/master/packages/workflow/src/execution-status.ts) 区分等待、成功、取消、崩溃等。n8n 也[支持保留元数据而隐藏运行输入与输出](https://docs.n8n.io/deploy/host-n8n/configure-n8n/security/redact-execution-data.md)。后续流程：只问「原单怎么样了」，真正的交稿经过独立作品渠道，再由主 Agent 检查来源、作业归属和内容。不为复核调低脱敏、扩大留存、跨区搬运或调用恢复接口。

复跑：node --test tests/n8n-execution-readback-fixture.test.mjs；双实例同编号演练：node examples/rehearse-n8n-execution.mjs。这是离线契约，未接真实 API、未部署、未迁移看板和台账。真实接入仍需独立测试实例、明确动作和项目授权，并验证本区数据留存；当前不用提供密钥。
