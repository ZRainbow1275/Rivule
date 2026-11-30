# Langflow 自托管 v2：原单查询与单文本验收
核对：2026-11-30。此入口是带 Agent 节点的自托管固定工作流，不接个人 Playground 或通用云账号。

| 阶段 | Rivule 的边界 |
| --- | --- |
| 后台提交（官方 Beta） | `POST /api/v2/workflows`，使用专用 API 凭据，固定 `flow_id`、新 `session_id`、短公开输入与 `mode: background`。原 HTTP 200 的 job 对象给出 UUID。没有原回执，不找邻单替代，也不补发。 |
| 查询同一次 | `GET /api/v2/workflows?job_id=…`。使用从原回执固定的 UUID，不跟随返回链接，不查全局历史。完成结果还比对会话及流程 ID。暂停需要实际拥有者在原流程决定，没有自动 resume。 |
| 只取一个结果 | 后台不支持用 `output_ids` 替同一流挑选输出。仅在受审图本身只有一个文本输出、顶层与对应组件一致且没有改图警告或全局覆写时收出指纹；不返回输入、全局变量、非文本结果或人工问题原文。还需独立验收。 |
| 运行隔离 | 官方称同一后端不提供租户级隔离，API key 继承账号权限。需独占进程及存储、专用身份、审阅并固定运行图和容器、限制出站和工具。核对实际区域、模型、日志及留存。单纯看到 `flow_id` 相符无法证明图未改。 |

本仓默认关闭的纯离线 fixture 只接受隔离宿主证明；不是鉴权实现。无 HTTP、自动停止、续跑、重发、安装、支出或真实 PA。401/403 与找不到/已过留存分开处理；408/500 不构成已核实同一运行结束的证明，更不触发补发。当前说明以官网 Beta 形状和最窄的自有单文本流程为准，真实版本须重新验收。

官方：[Workflow API](https://docs.langflow.org/workflow-api) · [HTTP API](https://docs.langflow.org/api) · [API key 权限](https://docs.langflow.org/api-keys-and-authentication) · [单进程安全与隔离边界](https://docs.langflow.org/security)。
