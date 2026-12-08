# Gemini Enterprise 托管 A2A：只读原单

12 月 7 日更新的[托管代理调用指南](https://docs.cloud.google.com/gemini/enterprise/docs/invoke-agent-a2a)明确注册代理和 Workflow Builder 的兼容入口为 0.3.0 HTTP+JSON。它和 [Agent Runtime 原生 A2A](https://docs.cloud.google.com/gemini-enterprise-agent-platform/scale/runtime/use-an-a2a-agent)及 Vertex 托管运行 Operation 是不同入口。台架不把 SDK 1.0、JSON-RPC、消费者 Gemini 或内置研究功能混入。

[GetTask](https://docs.cloud.google.com/gemini/enterprise/docs/reference/rest/v1/projects.locations.collections.engines.assistants.agents.a2a.v1.tasks/get) 的对象是已有 Task；查不到或不支持时只保留上次观察，不改发新消息。官方列出的 OAuth 范围较广，真实最低 IAM、地区、代理具体可用性、保留期及费用均未实测；不为读卡申请管理员，不把此 API 方法当成供方已经提供窄权限。候选只会对凭证隔离、原单和权限均独立核定的传输层开放，本提交未实现传输。

[任务状态](https://docs.cloud.google.com/gemini/enterprise/docs/reference/rest/v1/projects.locations.collections.engines.assistants.agents.a2a.v1.tasks)依所查同一任务，计划和回包需锁相同项目／区域／应用／代理／执行编号／上下文／调用人／授权代。匹配执行结束只更新执行栏，顺带返回的消息和产物不落进台架输出；`includesContent:false` 表示本地不采集，不保证服务端不返回附带正文。原件、人审保持待核；终态冲突停在隔离，不靠下一次看似正常的回包自动通过。没有执行或恢复方法。

`node original.test.mjs`。合成测试，无网络、账号、真实 ID 或生产变更。不改目录总数与现有百炼首试建议。

宿主须按已绑定原单分区保存旧观测和读序，不能把不同原单的快照交给同一行。真正接入需要验证该存储约束；台架不持久化。
