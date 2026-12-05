# Rivule × Copilot Studio：先做断线回读，不拿会话当作业

建议定位为「企业 / 对话旁路回读」。官方开放已部署 Copilot Studio Agent 的 Mobile app / Custom app 通道；不是个人 Microsoft Copilot 聊天历史的通用入口。Personal Copilot 与现有产品目录分开，当前实验不新增登录、权限、调用或派工。

```text
原工作由唯一 PA 执行
   │（已有会话 ID，已有原始 Activity ID）
   ↓
Direct Line GET 活动列表 → 同会话筛选 + Activity ID 去重
   ↓
SQLite 同事务存「已观察的类型 / 去重键 + 原样游标」
   ↓
已回读会话 / 若有明确 replyToId 则标原消息已收到回复
```

| 上游证据 | 看板可标 | 不做 |
| --- | --- | --- |
| 原机器人 ID，且 replyToId 指向原 Activity | 原消息收到回复 | 不改执行、产物、用户验收 |
| 原机器人发言但未关联原 Activity | 会话有新消息 | 不按昵称或时间强行认亲 |
| 无新 Activity、移除令牌、会话不可读 | 保留原书签，标本次读取结果 | 不新开会话，不补发作业 |
| endOfConversation 或 handoff 事件 | 会话结束信号 / 会话事件 | 不沿事件自动外联，也不把它换算成任务完成 |

游标是不可排序的字符串；null 或缺失保留先前值。两次读取竞争只接收本地当前代的结果，旧响应不覆盖新书签。同页出现别的会话或部分 ID 冲突即整页回滚。实验表只持久化作用域摘要、Activity ID 摘要、类型和游标，不持久化正文或链接、令牌；游标仍只留本地，真实试点需另定留存权限。示例租户、场景、账户均为合成；客户端没有发请求方法。

真正接入前需用户选择一套自己有权管理的 Copilot Studio 租户与专用会话，确认所在区域、通道、令牌和数据披露范围。官方区域 Direct Line 基址只是通道路由，不能用它替代数据驻留确认。先只用无敏感内容的合成对话样例，实证原生 Activity 是否带 replyToId；没有就永远停留在会话级。Rivule V388 不变。

- [Microsoft：Copilot Studio 自定义应用通道](https://learn.microsoft.com/en-us/microsoft-copilot-studio/publication-connect-bot-to-custom-application)
- [Microsoft：Direct Line 获取 Activity 与 watermark](https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-direct-line-3-0-receive-activities?view=azure-bot-service-4.0)
- [Microsoft：Direct Line 会话结束的渠道差异](https://learn.microsoft.com/en-us/bot-framework/rest-api/bot-framework-rest-direct-line-3-0-end-conversation)
- [Microsoft：Direct Line API 区域与错误](https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-direct-line-3-0-api-reference?view=azure-bot-service-4.0)

运行 `node --test tests/direct-line-readback.test.mjs`。
