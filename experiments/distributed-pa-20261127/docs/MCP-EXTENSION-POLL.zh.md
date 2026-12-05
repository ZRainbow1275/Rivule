# Rivule：MCP 长任务补读的轮询间隔

沿用原有只读任务投影，新增 2026-07-28 扩展的轮询协调层。用户在本机重开看板，继续查同一个已授权原任务；服务上次要求等一分钟，重开、查询失败或超时不会把它改成五秒。这个样本只构造读请求，由调用者负责实际传输、封闭持久化与授权；不自动派单、不补发原工具调用，也不替原方批准。

| 原方证据 | Rivule 行为 |
| --- | --- |
| 2026-07-28 能力协商，服务声明 Tasks 扩展 | 只构造原 `taskId` 的 `tasks/get`，将其绑定到 `Mcp-Name` |
| 断线、超时、未知/过期任务 | 保留上次状态，标记读回不可用；下一次显式查仍遵守上次确认的间隔 |
| 原方待填 | 看板标记待输入；不转发请求内容，不调用 `tasks/update` |
| 原方结束，工具报错 | 保留原方结束与工具报错两个字段，停止轮询；不送验收 |
| 当前读取授权变更 | 隐去看板行，拒绝写入旧回执，用新授权重新绑定 |
| 旧版实验 Tasks 或无扩展 | 此入口不启用；旧版适配留在独立模块 |

检查点有任务句柄，只能保存到和授权线路同级的机密位置，不写日志、看板、聊天或通用缓存；每条在途读取带进程内令牌及跨重启唯一 RPC ID。测试使用合成回包、时钟及检查点，不接入真实服务器或账号，未验证真实服务对持久化权限、间隔及协议支持的实现。V388 和 main 不变。

[正式扩展规范](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks#task-polling) · [MCP 发布说明](https://blog.modelcontextprotocol.io/posts/2026-07-28/) · [C# SDK 实现与旧版不兼容说明](https://csharp.sdk.modelcontextprotocol.io/v2/concepts/tasks/tasks.html) · [Python SDK 迁移说明：尚未实现新版扩展](https://py.sdk.modelcontextprotocol.io/migration/)。
