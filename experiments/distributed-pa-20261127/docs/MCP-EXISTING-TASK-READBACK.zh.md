# MCP：只读原任务，不把工具支持当成执行支持

Rivule 已有自己的 MCP 看板工具（例如 `get_task_snapshot`）；本隔离实验处理反方向：在已独立授权、已知原任务的情况下，读取供应商原生异步任务状态。普通 MCP 工具列表不自动获得这项能力。

| 已核对的协议面 | 可读 | 完成后的看板 |
|---|---|---|
| 2025-11-25 Core 实验 Tasks | 已协商该版本、供应商声明 `tasks`；读取原 `taskId`，用 `ttl` 识别协议 | 已完成；结果须另读。本实验没有发出 `tasks/result` |
| 2026-07-28 Tasks 扩展文稿 | 精确匹配该文稿、服务声明扩展；`tasks/get` 的 `Mcp-Name` 必须绑定原任务；响应 `resultType: "complete"` | 回包附结果对象，只显示「存在，待验」；若工具自己标记错误则显示工具错误 |
| 普通 `tools`、版本未知、能力交叉声明 | 未验证 | 人工入口，不发任务、不主动枚举 |

读回描述符和外部句柄只交给本机受授权适配层。展示状态无任务句柄、账号、错误正文、链接、询问内容、生成文本；一条回执要同时匹配本地授权线路、这一次 JSON-RPC ID 和原任务。授权线路须由本地 transport 产生，不能从供应商正文提取。没有真实传输；不保留原始回执。短线断开、过期、寻址失败只影响是否读到记录，执行活性仍未知。回包时间倒退、创建时间冲突或终态倒退保留上个已确认状态。扩展的任务创建回包 `resultType: "task"` 明确拒作观察回执。草案部署和真实厂商支持留待分别验证；这里仅验所列线型和标准化 UTC 时间夹具。

本实验无任务创建、枚举、更新、取消、自动重试、供应商调用或账号连接。输入请求仅标待输入，不响应。真实适配前仍须验证授权线路与协议协商、确认供应商只读契约，并验收正确的限频、取消和返回体约束；这些不由本实验启用。V388、main、DSH 给用户的只读决策门均不变。

回归：8 个新测试 + 7 个既有 DSH/A2A 看板测试同次执行；见 `verified.tap`。

规范：[2025-11-25 Core Tasks](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks) · [2026-07-28 扩展文稿的轮询响应与 Header](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks#task-polling) · [新版能力迁移说明](https://tasks.extensions.modelcontextprotocol.io/seps/2663-tasks-extension)。
