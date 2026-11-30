# Windmill：固定版 Agent 工作流原单核对
2026-11-30。新增自托管候选，不代表已经部署、自带个人助手账号，或可使用已有生产工作区。

| 证据 | Rivule 如何处理 |
| --- | --- |
| 官方自行托管，Flow 能内嵌 AI Agent | 专用工作区、已审核的内嵌步骤和固定版文件；不开托管聊天记忆、外部工具、附件或未批准的模型出站。不能把独立 Agent 的可变路径当不可变版本。 |
| POST /api/w/{workspace}/jobs/run/fv/{version} 返回 201 和 UUID | 仅认这次 POST 的原始回执和批准的数字版本。丢了 UUID 不查工作区猜原单、不重发、不自动换席。启动参数、子节点、重试和重启接口另设权限，不在本扣合内。 |
| GET /api/w/{workspace}/jobs_u/get/{id} 加 no_logs=true 和 no_code=true | 只能只读同一顶层任务。按实例、工作区、路径、原 UUID、任务类型、批准的版本参数、尝试标记和正文摘要核对。版本证据是已验证的 POST 路由与原 ID，不把 script_hash 假设成数字版本。 |
| 从 1.825.0 起，官方说明支持路径约束 job reads | 领工用该路径的 jobs:run:flows 权限；查单用另一条仅 jobs:read 权限，不夹 jobs:write。两条凭据配置可由独立服务身份或同一专用服务身份分别发放；仍要在实际工作区确认读凭据可见原单及他单拒绝。夹具不证明真实令牌范围。 |
| 队列、运行、暂停、已结束及缺失 | 入队不等于完成；暂停不代答；失败、取消、跳过、重试结果不上交。404 可表示找不到或看不到，超过部署留存也可能失去原件；没有理由把其中任何一种认作没发。 |
| 已完成并且原件可读 | 仅接本项目单字段、至多 16,000 UTF-8 字节的摘要。WINDMILL_TOO_BIG 占位符不是结果；不自动改查只返回产物、缺少原单元数据的端点。夹具仅产出待验收状态及摘要主键；不外传原文、不更改看板。 |

官方证据：[自托管和产品定位](https://www.windmill.dev/docs/)、[内嵌 Agent](https://www.windmill.dev/docs/core_concepts/ai_agents)、[固定版本异步 webhook](https://www.windmill.dev/docs/core_concepts/webhooks#version-pinned-webhooks-flows)、[官方 OpenAPI](https://github.com/windmill-labs/windmill/blob/main/backend/windmill-api/openapi.yaml)、[版本派发实现](https://github.com/windmill-labs/windmill/blob/main/backend/windmill-api/src/jobs.rs)、[令牌路径约束](https://www.windmill.dev/docs/core_concepts/user_tokens#resource-path-patterns)、[运行留存](https://www.windmill.dev/docs/core_concepts/jobs)。

node --test tests/windmill-pinned-flow-fixture.test.mjs 运行离线合同测试。夹具不发送 HTTP、不读取真实账号、不改受理、不会消耗余额。试点先固定专用实例、部署版本、真实权限、网络范围和实际留存；保持 Rivule V388 不变。
