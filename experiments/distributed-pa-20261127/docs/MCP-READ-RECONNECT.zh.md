# Rivule：MCP 查询断线后如何保住任务状态

既有任务查询和任务执行分开。这里用同一条模拟任务复现旧连接回包晚到、同一 RPC 编号出现在不同连接、授权失效和 404。看板只接收收敛后的状态；不会发起新任务、补发原命令、扩大授权或自动切换接口。

| 收到什么 | 看板如何更新 | 下一步 |
| --- | --- | --- |
| 旧版明确持有会话标记，HTTP 404 | 保留上次状态，标记查询不可用 | 外层重新建立连接，再显式查原任务 |
| 无会话的连接返回 404 | 保留上次状态，标记查询不可用 | 不推断任务已失败或执行器已停 |
| 收到上个窗口或已关闭窗口的回包 | 丢弃，不改看板 | 只接纳当前请求句柄对应的回包 |
| 401、403 或本地撤权 | 关闭观察窗口，移除其看板状态 | 本轮不刷新、续权、询问或自启 |
| 新连接的任务校验有效 | 用同一任务的新鲜状态更新 | 复用原有时间与终态校验 |

- 以本地请求对象的身份绑定回包，RPC 编号只在绑定之后核对。重新连接只允许原路径、原任务、原协议族。协议升级、换账号或跨区迁移不沿用这个窗口。调用方负责确认原授权仍有效，并在授权或上下文变化时关闭窗口。
- 404 的行为参考 [2025-11-25 Streamable HTTP 会话管理](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#session-management)。较新的设计没有该协议会话标记，任务句柄仍用于路由，见 [MCP 变更记录](https://modelcontextprotocol.io/specification/draft/changelog) 与 [Tasks 扩展 HTTP 路由](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks#streamable-http-routing-headers)。
- 离线模块外的传输负责真实的会话恢复与 HTTP 解包；本模块不持有会话标记、令牌或请求正文。V388、main、真实账号、供应商连接均未变。
- 回归：`node --test --test-reporter=tap experiments/distributed-pa-20261127/tests/mcp-read{back-projection,-window}.test.mjs`，7 项新增与原 8 项共 15 项。
