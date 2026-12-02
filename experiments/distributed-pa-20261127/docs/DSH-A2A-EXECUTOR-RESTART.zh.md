# Rivule 看板验收｜查得到记录，不等于执行进程还在

把连接、供应商最后一条状态、执行进程证据拆开。看板只读原单，不请求重新执行；DSH 原单失败且明确返回 EXECUTION_INTERRUPTED 才显示「执行中断」，自由文本不保存。Agno 重新读到 WORKING 时保持「上次记录：执行中」，对当前执行显示「未确认」。不把一次查询成功或运行状态当作心跳，不把终态撤回为运行。

| 事件 | DSH 状态 | A2A 状态 |
|---|---|---|
| 仅中断看板读回 | 上次状态保留，连接未读通 | 独立读回 |
| 停止 DSH 合成进程并重启 | 原委派 FAILED / EXECUTION_INTERRUPTED | 另一进程仍独立 |
| 停止 A2A 合成进程并重启 | 保留执行中断 | 原任务可再次返回 WORKING，执行活性未确认 |

回归在两个实际创建的本地 Node 子进程上切断各自执行，再读合成数据库。两条原 ID 不变，夹具仍各只创建了一单。具体状态转移按照固定上游源码构造，不是启动过 DSH Squad 或 Agno 真节点。旧实验 SQLite 结构可以迁移；重复的无原因包不会擦掉已确认中断；不保存供应商正文。17 项回归通过（7 看板、5 原状态、5 跨体系）。

真实试点如获批准：扩展 DSH 自带的隔离 smoke，分别切客户端读路和实际执行进程，再走各自原生回查。A2A 要另取同一次真实执行的可核活性，或继续显示未确认。保持只读，既有 V388 不变。

来源：[DSH 固定启动逻辑](https://github.com/zhouCode/dsh-squad/blob/4855be3a5f03f9144f86a7c9e8dfdd1c085a47f5/packages/plugin/src/host/service.ts#L430-L450)、[Agno 3.2.1 按运行 ID 回查](https://github.com/agno-agi/agno/blob/v3.2.1/libs/agno/agno/os/interfaces/a2a/task_store.py#L127-L166)、[Agno 状态映射](https://github.com/agno-agi/agno/blob/v3.2.1/libs/agno/agno/os/interfaces/a2a/utils.py#L117-L119)。
