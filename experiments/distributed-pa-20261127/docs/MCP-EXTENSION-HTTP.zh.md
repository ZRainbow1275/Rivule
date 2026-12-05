# MCP Tasks：从离线看板到可接线的只读 HTTP 请求

旧实验的请求只是给传输层的描述符。直发时缺版本头和逐请求身份、能力声明。现在加一层纯序列化：把已授权、已选定的原单补读转换为现代 Streamable HTTP 请求。传输层仍负责授权、实际网络、截止时间、JSON/SSE 解析；这个模块不接受 URL 或凭证，不发送，也不将状态或产物写进生产看板。

| 观察点 | 只读规则 |
| --- | --- |
| 原单 | JSON-RPC 的任务 ID 与 `Mcp-Name` 一致，原本的 RPC ID 保留 |
| 声明 | `MCP-Protocol-Version` 与正文版本一致；每次请求声明同一 Tasks 扩展和本地客户端信息 |
| 路由不合格 | 旧协议、任务写入方法、非本次任务的头与正文组合不生成请求。HTTP 层对不宜原样入头的任务标识显式拒绝 |
| 查到完成 | 结果仍只是「产物待验」，不打开人工验收或通知 |
| 查不到原单 | 保留最后一条记录，查询显示不可用，不补发，也不推断任务失败 |

[Everything Server 2.4.1 源码](https://github.com/modelcontextprotocol/servers/tree/e97638ee93c49414ab0f49db6155e00ef555390f/src/everything) 是官方参考服务。任务根据时钟模拟、在单进程中保存；仅关闭客户端与重启服务是两种情况。这次核对了它的 [任务实现](https://github.com/modelcontextprotocol/servers/blob/e97638ee93c49414ab0f49db6155e00ef555390f/src/everything/server/tasks.ts) 和 [上游测试](https://github.com/modelcontextprotocol/servers/blob/e97638ee93c49414ab0f49db6155e00ef555390f/src/everything/__tests__/tasks.test.ts)：漏报扩展为 `-32021`，示例任务五分钟到期后以 `-32602` 拒绝查询。参考服务列在「协议测试」，不列为已接入 PA。另见 [HTTP 头校验](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28) 和 [Tasks 扩展规范](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks#streamable-http-routing-headers)。

本轮执行 Node 24 的 5 个新增合约测试和 16 个既有回归。新增使用按上述固定版本写的本地响应样本，未启动上游服务器、未联网读真实任务。V388 与真实 PA 决策不变。下一阶段选有公开 Tasks 端点证据的候选时，再独立对接经授权的传输与厂商日志。
