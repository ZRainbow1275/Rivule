# Dify 自托管 Agent Run Server：原单续读
核查版本：[Dify 1.20.0](https://github.com/langgenius/dify/releases/tag/1.20.0)，[运行指南](https://github.com/langgenius/dify/blob/1.20.0/dify-agent/docs/dify-agent/guide/index.md)，[GET 路由](https://github.com/langgenius/dify/blob/1.20.0/dify-agent/src/dify_agent/server/routes/runs.py)。归类为自托管 Agent 执行服务，和 Dify Cloud 常规应用接口、MCP SEP-2663、消费级 PA 各走自己的适配路径。

| 观测 | 看板 |
|---|---|
| 原单 GET 返回 running | 上次记录：运行中；当前执行未确认。 |
| 原单 GET 返回 succeeded / failed / cancelled | 仅更新原单执行栏，产物和人工验收独立。 |
| 404 | 原单记录不可读取。保留上次结果，不补发。 |
| 其他读失败或回包不符 | 保留上次结果，提示当前核对失败。 |

Redis 允许多进程查询同一份记录，但任务仍由接受它的进程执行。硬崩溃可留下 running，原服务不会接管执行。原单和幂等记录默认保留约 2 小时；在保留期内相同入参可取回原 run_id，窗口失效后不要用 POST 猜测或恢复。原单本身收到取消请求后也需等 GET 记录确认最终状态。

纯离线材料：适配器要求调用方先绑定实例、工作区、应用及原 run_id；回包信封身份来自调用方绑定，不是提供商独立签名。冷启若要接入，持久化原任务绑定及读序号，后续验证授权和原实例范围。15 项合成回包样本覆盖迟到、错误实例与工作区、404、崩溃后可能滞留的 running、终态隔离。未启动 Dify、未触达账号，未修改 V388。复现：`node experiments/distributed-pa-20261127/tests/dify-agent-readback.test.mjs`。
