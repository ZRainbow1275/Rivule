# A2A 接入时，先确定请求方向与原单身份

| 入口 | 请求走向 | 目前能核对的证据 | Rivule 清单 |
|---|---|---|---|
| [小艺云 A2A](https://developer.huawei.com/consumer/cn/doc/service/agent2agent-comments-0000002733438608/) | 用户在小艺发起 → 小艺 → 开发者的云 Agent | 开发者端流式回传进度、追问和结果；协议表没有独立原任务查询 | 观察，作为触达入口研究 |
| [Gemini 企业版 Registry](https://docs.cloud.google.com/gemini/enterprise/docs/invoke-agent-a2a) | 外部客户端 → 登记代理 → 原执行端 | 登记信息绑定代理；消息结果可只带用于续聊的 contextId | 观察，首次请求回执要区分消息与任务 |
| [Gemini 企业版 Task Get](https://docs.cloud.google.com/gemini/enterprise/docs/reference/rest/v1/projects.locations.collections.engines.assistants.agents.a2a.v1.tasks/get) | 获授权的调用方 → 指定租户和代理 → 原任务 | 官方方法以 tasks/{taskId} 查询；需要实际租户和原任务标识。文档列出的是服务 OAuth scope，尚无已核实的只读授权方案 | 不并入 Registry 自动轮询 |

**设计决定：** 看板用四个字段消除歧义：请求发起方、原执行端、原任务定位符、状态读取授权。对只有会话 ID 或断流的路由显示「原任务未确认」，保留上次已见信息；不自动重发、不显示为交稿。优先从有真实原任务身份和窄授权的入口做只读试点。

本次只读官方公开说明，未测试租户或发请求。登记为两个新观察项，不变更个人小艺、个人 Gemini Tasks、通用 A2A 或 DSH 的原状态。
