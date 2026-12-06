# Claude Managed Agents：一张工单，两种结束

分类：海外托管开发者运行时，非 Claude 消费端／Cowork 账户控制。API 文档核对日期 2026-12-06，北京时间。此批只接只读投影，不启动服务、不创建会话、不发请求到 Anthropic。

| 实际回读 | Rivule 看板 |
| --- | --- |
| 会话仍 running / rescheduling | 继续观察；有子线程等人工时单独显示数量 |
| 会话 idle，工作流仍开着 | 显示未结束；审批／预算暂停分开 |
| 已看见每个工作流的结束事件，此后主会话自然 end_turn | 执行结束，待独立验收 |
| 某一路 stopped、error 或未知结果 | 执行结束，复核异常和产物 |
| 断页、原请求丢失、会话混用、响应 404 或中断 | 暂挂原单；不会补发、切号或另开任务 |

Claude 可以在一个会话开启多条后台 run，在供应商内部派子 agent，同时才让 Rivule 观察这些事件。Rivule 仍只认一个对外执行方；不把 Claude 的子线程登记成独立 PA，也不给重试线程重新下同一单。一个 run 报 completed 时，子线程的工作仍可能失败；文件需要另以原工单、SHA 和验收者记录确认。手动中断后也可能出现 end_turn，这份适配器不推断下一句用户消息是否延续原任务。子线程暂停时需回看该线程和对应工具；看板不根据状态事件构造或给予工具批准。

### 只读接口与复验

- [事件列表](https://platform.claude.com/docs/en/api/beta/sessions/events/list) 用原 session ID、升序、沿 next_page 读尽，绑定原始接受事件 ID。再 [读取同一个会话](https://platform.claude.com/docs/en/api/typescript/beta/sessions/retrieve)。挂起条件包括分页预算、重复游标、相同事件 ID 状态被改写和关键因果时间打平。若 API 省略终页游标字段，仅保留待复核，不自行推断读尽。读取两类接口不是原子快照；看板表达上次观测，禁止据此自动执行后续动作。
- [工作流完成判定](https://platform.claude.com/docs/en/managed-agents/workflow-runs) 与 [子线程事件顺序](https://platform.claude.com/docs/en/managed-agents/session-threads)。若收到 webhook，用它提示未来 readback；不拿 webhook 的送达或 idle 信号当结果。这次未启用 webhook、工具、浏览器接管、线程文件读取或跨区流转。
- 运行 node --test tests/claude-managed-readback.test.mjs。注入本地响应，所有出站路径只是夹具入参；核对 30 项。初始化授权用工作区、专用会话、原请求事件、区域和授权代，当前 scope 每次读前后复核；投影只用状态和必要关联字段，不把提示词、回复或错误明文复制到看板。外部发起和制品验收保留在不同授权阶段。
- 试点优先序不变：先百炼原单断线回读，再 DSH 跨设备委派；Claude 保留为海外多层委派对照。其 [监控与保留说明](https://platform.claude.com/docs/en/managed-agents/secure-deployment-monitoring) 区分会话历史、沙箱和文件，当前不适用 ZDR；批准前不放用户项目或资料。
