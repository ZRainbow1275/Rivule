# n8n 原单读回：实例 MCP 与窄权限 REST

本补充不改 [现有 REST 契约](../docs/N8N-EXECUTION-READBACK.zh.md)。

| 路线 | 官方能力 | Rivule 判定 |
| --- | --- | --- |
| 实例级 MCP | 按 executionId、workflowId 查元数据；includeData 可请求明细。工具 2.12 起可用，2.34 从 get_execution 改名 get_workflow_execution。 | 只参考。实例连接还可运行已开放的工作流；客户端的工具过滤并不收窄供方授权。 |
| Public REST | execution:read 与列出、重试、停止范围分离；读取权限本身也允许取明细。 | 核定项目访问、原执行及仅元数据查询后才列入候选。 |
| 手工入口 | 能看到什么取决于权限和保留策略。 | 无记录继续待核，不执行恢复、重试或枚举。 |

依据：[MCP 工具](https://docs.n8n.io/connect/connect-to-n8n-mcp-server/mcp-server-tools-reference.md#getexecution)、[实例级可见范围](https://docs.n8n.io/connect/connect-to-n8n-mcp-server.md#key-considerations-when-using-instance-level-mcp-access)、[REST 权限](https://docs.n8n.io/connect/n8n-api/authentication.md#execution-scopes)、[自托管留存](https://docs.n8n.io/deploy/host-n8n/configure-n8n/scaling/manage-execution-data.md)。

离线运行：`node preflight.test.mjs`，十组策略检查。此处不实现传输、密钥或派工，候选也不授予权限。真正的请求和回包隔离沿用现有 REST 契约。未连接用户实例或改变留存策略。
