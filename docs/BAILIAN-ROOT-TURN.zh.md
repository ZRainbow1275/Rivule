# 百炼：只读验证一个已绑定的主任务

**建议：如果第一轮要验证断线后能查原单，先测百炼兼容 Agents。如果要验证两台设备保留各自权限仍能委派，先测 [DSH Squad](https://github.com/zhouCode/dsh-squad)。** 两条路线解决不同问题，不同时启动。

| 接口 | 断线补读 | 对 Rivule 的含义 |
|---|---|---|
| [百炼兼容 Agents](https://help.aliyun.com/en/model-studio/openai-compatible-agents-api-turn-get) | 原 session + root turn 查单轮；[独立读该轮 items](https://help.aliyun.com/en/model-studio/openai-compatible-agents-api-turn-item-list)。[SSE 指南](https://help.aliyun.com/en/model-studio/openai-compatible-agents-api-event-stream)要求从持久记录恢复，不靠 Last-Event-ID。 | 子任务结束不替代主任务结束。 |
| [百炼原生 Managed Agents](https://help.aliyun.com/en/model-studio/managed-agents-client-streaming) | 建立新 SSE 后并读分页历史；完整消息按 ID 合并，流式尾部暂不当完整正文。 | 单独适配，Session 状态与业务任务另行对应。 |
| [灵码会话](https://help.aliyun.com/en/lingma/events-stream) | 独立协议，可用 after_id 恢复 SSE。 | 不把灵码的游标套入百炼兼容接口。 |
| [腾讯云 ADP](https://cloud.tencent.com/document/api/1759/139330) | 按应用与根 WorkflowRunId 查独立工作流实例。 | 适合固定流程；节点成功不等于整单结束。 |

## 最小试点验收

1. 只用专用测试账号已有的一轮无敏感数据主任务。没有现成任务时先等用户决定是否创建。固定账号、北京地域、工作空间、Agent、会话、主轮次。
2. 暂断网络后，只读取原根轮次，不重送输入。waiting 显示「回原平台查看」；不自动批准。会话 idle、SSE queued、子轮完成和原单查不到均保留原核对结果。
3. 回读成功才显示该主任务自己的终态；产物、验收、通知各自独立，试点不发消息。真实账号权限、报价、留存和跨区处理另验。

本轮只验证文档与六组无网络样本。适配器只输出状态，不保留提示词、推理、正文、失败详情、用量或账号标识。V388 和主分支未动。
