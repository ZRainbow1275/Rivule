# CrewAI AMP：只读原单，运行暂停另列

**定位**：CrewAI AMP 是企业部署的 Agent / Flow 执行方。Rivule 可以做原单状态镜像，不把企业部署接入当成消费应用接入。本批只验证脱机回放，没有读取真实部署、账号数据，不开启 Webhook，不调用派工与恢复。

| 原方信号 | 看板表达 | 接下来 |
| --- | --- | --- |
| 同一部署的原 kickoff ID；`PENDING` | 已排队 | 只查原单，保持无执行完成结论 |
| `STARTED` / `RUNNING` | 来源报告正在执行 | 不把缓存记录作为进程仍活着的证据 |
| `PAUSED` 且有 `flow_id` | 原 Flow 已暂停；查看原方待办 | 原方审批、Rivule 产物验收分栏；不复制带回应权限的回调 |
| `execution_origin=hitl-resume` | 来源报告从暂停续跑 | 不据此倒推是由哪位人员确认；流程步骤数分段，不和暂停前拼百分比 |
| `SUCCESS` / `FAILED` / `REVOKED` | 原单成功 / 失败 / 已撤销 | 产物仍须独立核验。失败不自动重跑 |
| 404、超时、未授权或倒序 | 当前执行未确认 | 将已授权的旧观察标为旧值，不发起新任务。撤权清除可见历史 |

## 为什么要额外绑定读取身份

官方说明部署 token 可读同部署内各项运行。拿到 200 或 `triggered_by` 只是读回和来源归因，不能代替本地授权。从受信日志绑定区域、组织、部署、看板、Rivule 原尝试、账户绑定、授权代、kickoff ID、状态协议。只允许 `GET /status/{kickoff_id}`；连接来源与部署地址另由已批准凭证管理设定。回读序号和授权检查由看板的可信服务产生；当次账户仍有权限才露出原单状态。精确查询遇到失败也在日志写入序号高水位，旧请求晚到不能盖掉较新的观察尝试。

[现行平台指南](https://docs-platform.crewai.com/platform/en/guides/kickoff-crew) 用 `state` 做机器状态、`status` 做描述。只有经核对的旧版企业部署，才为固定的连接选择 [旧版 OpenAPI](https://github.com/crewAIInc/crewAI/blob/main/docs/v1.15.5/enterprise-api.base.yaml) 的小写 `status` 枚举。若字段不符，留为未确认，不自动切协议。

[Flow HITL](https://docs-platform.crewai.com/platform/en/features/flow-hitl-management) 和 [AMP A2A](https://docs-platform.crewai.com/platform/en/features/a2a) 是另外两条通道。前者的通知可带有答复权限且通知失败无重试；收不到通知时继续读原单，不能补发或替人点过。后者有自己的 Task 与 Context 存储和清理，不用 REST kickoff ID 冒充 A2A Task ID。本实验不把部署当前接受的凭证看成组织、账号或地区的自动互通凭证。

**复现**：在本实验目录执行 `node --test tests/crewai-amp-readback.test.mjs`。合成场景包括停等、恢复报告、旧版字段混用、超时、撤权、占用其他卡片、旧结果晚到，以及保护回调和产物正文。若未来批准试点，先给单一部署、单一原单、读专用代理，观察从暂停到原方续跑；在真实读回前不确认跨地区支持或运营权限。
