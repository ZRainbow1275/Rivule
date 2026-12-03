# OpenClaw A2A：原单可以消失，已确认的交付记录不消失

OpenClaw 的 A2A GetTask 与先前收录的 webhook 触发不是同一路径。[官方渠道文档](https://docs.openclaw.ai/channels/a2a) 说明终态会保留至完成后 24 小时，最多 500 条；保留期间相同 peer 的 message ID 可去重。容量、时限或身份切换均可能让原单不可读，因此 Rivule 不把服务端短期去重当成自身的永久重试许可。

| 读回观察 | Rivule 看板 | 动作 |
|---|---|---|
| 工作中，读回成功 | 当前是最近的服务记录；执行器在线、具体审批状态未知 | 看原单，无自动操作 |
| 完成 | 成果待核验 | 再验交付，不读取正文 |
| 原单不可读（-32001） | 保留上次已核对记录，标记原单当前不可读 | 不重派或假设已撤回 |
| 某次读回受限（HTTP 200 / RPC 错误） | 只标当前读取异常 | 另一席继续独立显示 |
| 身份失效／授权撤回 | 清掉该投影，显示需要重新授权 | 丢弃旧响应 |

**只读范围。** [固定源码](https://github.com/openclaw/openclaw/blob/2ff32dbd6c1eacebdf93a6fc3c4921d6dc4e15ee/extensions/a2a/src/channel.ts#L433-L444) 校验参数后直接返回原 Task。即使传 historyLength: 0，该入口也未将结果投影为纯状态；凭据按 peer 认证，也不是文档提供的一把仅查状态的令牌。暂列观察。未来若批准试点，原执行端的受信本地组件先脱敏、固定原单和审批范围，再把最小状态传给 Rivule；不让 Rivule 接收原 Task 正文。

**离线验证。** `node --test tests/openclaw-retained-task-fixture.test.mjs` 覆盖两席独立、断读、撤权、历史记录与终态冲突等 9 项。夹具只处理合成元数据，无发送器、传输、凭据、定时轮询权限或真实执行。目录中的 webhook 路线与 V388 保持原样；DSH 试点仍独立等待决策。
