# Make MCP 原执行号恢复：离线夹具

| 持有的证据 | 看板处理 |
|---|---|
| 支持结果工具，已收同一场景号和执行号 | 查原单，不启新执行 |
| 断线且没有执行号，或原单过期/查不到 | 标记待核，回原服务人工查证 |
| 原端报告成功 | 仅更新执行状态；外部发送关闭，原件和人工验收不变 |

[Make MCP 官方指南](https://developers.make.com/mcp-server#retrieve-outputs-after-timeout)给出 OAuth 在 25 秒返回超时、原执行可继续，拿到场景号和执行号后用对应的结果工具，需 scenarios:read。 [Make API 场景指南](https://developers.make.com/api-documentation/api-reference/scenarios)说明 replay 是用当前版本创建新执行。当前夹具只用官方超时示例的场景号及执行号字段形态；所用执行号与范围为样本，32 位十六进制是夹具的保守约束，不外推为供应商所有真实 ID 的规范。

公开资料未固定对应工具的名称、参数/结果结构及账号侧最小读取面。本夹具未调用 Make，`normalized` 是明确自定义的宿主边界，不是 Make 返回格式。真试点须经授权检查 `tools/list` 的实际工具、schema 及作用范围，再以绑定账户、区域、场景号、原执行号、代次约束，严格排除派工、重放和其他管理工具。若只提供混合授权，不作只读试点。

`node --test original-read.test.mjs`。不发送网络请求，不读取密钥，不修改生产。
