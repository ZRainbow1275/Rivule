# Gumloop：有排队回执，到底有没有执行？
2026-11-30。原目录 Gumloop Agents 企业席位增加官方队列合同，不新增路线数。默认关闭离线 reducer，不调用 API、增权限、上传、批准、取消平台消息、重发、写入执行或验收账本。

| 证据 | Rivule 能写什么 | 下一步 |
|---|---|---|
| 原 queued POST 的 202 + message_id | 已收存 | 查原会话的队列 |
| 原队列同 ID、原输入仍一致 | 原单等候 | 继续等待，其他席位不阻塞 |
| 队列缺席，但同 ID、同作者及同文已进原 transcript | 原消息已记录；执行归属仍未证实 | 若正在审批，交还原主 Agent；否则先核原证据 |
| 同时出现在队列及会话 | 两次读取可能跨过转移边界 | 只重核原单 |
| 两边缺席、权限中断或版本无法绑定 | 未知或只读受限 | 查访问、留存、临时故障，不重发 |
| 本地已取消 | 终止重试 | 不调用服务商 |

官方 [Create session](https://docs.gumloop.com/api-reference/sessions/create-session) 带 input 就会开跑，空会话才无 Agent 消耗；单独 [Send message](https://docs.gumloop.com/api-reference/sessions/send-message) 的 queued JSON 模式回 202，不同于 streaming host。厂商幂等键按会话＋发送者绑定，只在消息仍在队列或 transcript 时保留；改内容冲突、删除排队消息后忘记键。因此 Rivule 不把撤去队列或过期键当成允许重派，也不自动跟提示的其他主机。
官方 [List queued messages](https://docs.gumloop.com/api-reference/sessions/list-queued-messages) 示例为 id，POST 示例为 message_id；文档称回执 ID 可用于排队端点。不同样例前缀不作等价转换。可读队列与 [Retrieve session](https://docs.gumloop.com/api-reference/sessions/retrieve-session) 不是原子快照；原作者、原用户行、只读范围和真实字节摘要缺一即不给积极判定。即使 session.state 为 completed 且有 assistant 行，公开 schema 也未把那一行关联到同一原 message_id 的执行版本；[不可变配置查询](https://docs.gumloop.com/api-reference/agents/retrieve-agent-version)能审已知配置，不证明该运行加载了它。这里不返回任何文本、原件、回执、ID 或代审批操作。
真实试点前先核 [访问设置](https://docs.gumloop.com/api-reference/sessions/get-session-access) 的完整可见性、原账号/团队、全新专用会话、禁公共链接及团队共享、隔离模型和工具，且确认权限、费用、处理地域与留存。Incognito、渠道会话、现有用户历史和跨队列迁移排除。来源是官方公开文档，未登录或实测产品。
