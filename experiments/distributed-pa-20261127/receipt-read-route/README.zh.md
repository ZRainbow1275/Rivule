# Rivule：断线后只查这张回执

现有工具只提供**来源回复的投递回查**。原指令队列没有对应的只读回查工具；离线看板在缺证据时保留原单待核，不借领取或确认动作来代替。

| 要查的记录 | 使用现有能力 | 看板结果 |
| --- | --- | --- |
| 已登记的一条来源回复，原回执与当前账号、授权和任务匹配 | `bridge_response_receipt`；权限为 `pa:receipt` | 分列渠道接受状态与收件确认 |
| QQ 或 Discord 发给助手的原指令 | 没有原生只读动作 | 保留原单，待现有可靠证据；不自动领取或补派 |
| 原回执缺失、授权代变化、数据库回包不匹配 | 继续待核 | 不切账号、不改其他任务的状态 |

依据固定主线 `8d16915e` 的 `src/owner/bridge-source-contract.mjs`、`src/sdk/source-bridge.mjs` 与 `src/owner/message-bridge.mjs`。规划函数只返回一种可能的只读计划，自己没有 transport；不改变现有 API 与授权。它要求原编号、来源、项目、任务、轮次、分支、会话及独立验证的只读授权均匹配。适配端如果拿不到这些事实，应留待核对。收件人实际看到消息仍单独取证。

`node --test receipt-read-route.test.mjs`：4 组离线用例。回执先由原 MessageBridge 写入一份合成数据库，再实关库并以 SQLite 只读模式打开；原 SDK 这一段只发一次 `response_receipt`，任务命令表仍为零，队列没有新增。夹具中 Discord 为 provider 接受，QQ 未挂适配，用户实收为未观察。没有访问真实服务、投递、执行或变更 V388。
