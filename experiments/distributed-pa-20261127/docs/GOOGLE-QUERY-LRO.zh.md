# Google Agent Platform：托管任务回读和 ADK 恢复是两条路
核查：2026 年 12 月 6 日。类别为企业自建 Agent 的托管运行，不是个人 Gemini，也没有作为 SEP-2663 实际部署证据。未申请、登录、派工或访问桶。

| 场景 | 可核对的官方能力 | Rivule 用法 |
| --- | --- | --- |
| 托管查询 | [使用 ADK Agent](https://docs.cloud.google.com/gemini-enterprise-agent-platform/scale/runtime/use-an-adk-agent#long-running_query_jobs)：新 reasoningEngine 支持长任务最长 7 天，返回原操作名；要求 2026-04-22 或以后创建的资源，旧资源不能就地开通。 | 保留原操作名，断开后查询原单，不把七天当记录保留期。 |
| 只看状态 | [v1 asyncQuery](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/projects.locations.reasoningEngines/asyncQuery)、[v1 operations.get](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/projects.locations.operations/get)、[RPC 类型](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rpc/google.cloud.aiplatform.v1#asyncqueryreasoningengineresponse)：完成状态与 Cloud Storage 文件指针分别存在。 | 使用本实验的 v1 operation 投影；SDK 示例检查时若无需正文，应不取结果。GET 404 或撤权时不重新派工。 |
| 崩溃后续步骤 | [自建 ADK Resume](https://adk.dev/runtime/resume/) 需要启用 checkpoint，显式传原 invocation ID；工具可能重复运行，变更中的工作流不可直接续。 | 不把托管 LRO 等同 ADK 的工作器检查点恢复。自动续执行、扣款或侧效重放不在本轮授权。 |

### 看板与试点判断
1. 仅处理已有原操作的回包。调用方必须先隔离工作区、项目、区域、原执行资源、授权代；operationName 的项目前缀是原服务字段，外层 scope 来自本地绑定。线上兼容项目编号/ID 别名应在创建或安全核对环节固定，当前适配器严格匹配。
2. 终态成功只更新执行栏；匹配原预期 URI 只标候选产物指针。对象存在、可读取、内容摘要正确、复核通过各自属于后续证据。仅持久化布尔映射；不存原回包的正文、URI 或错误消息，也不发下一条请求。
3. 和当前优先顺序的关系：百炼优先验证国内原单断线回读；DSH 优先验证跨设备工作区；Google 若后续已有符合条件的 engine 和隔离桶，可作为海外托管长任务的对照。因为其方式需要 Cloud Storage 文件及身份权限，今天不建议为了扩目录开资源。Dify 的 Redis 只保留同任务记录，不能在工作器崩溃后接走运行。
4. 真试点若获批准，仅用合成任务，选隔离桶和独立代理身份；先拿到同一操作，再断开客户端，读状态时不取结果。输入输出都要列入数据驻留、保留、清理清单。不存在的号只记记录不可读；取消确认也要等查询终态。

离线 17 项：作用域、版本、乱序、错误对象、投影层级与输出脱敏。复现：`node experiments/distributed-pa-20261127/tests/google-agent-query-lro.test.mjs`。没有调用服务，也没有部署到 V388。
