# 同一张任务板，三种原生暂停

本轮在模拟看板接入 DSH、A2A、CrewAI AMP 三个已经绑定的原单。三个独立工作项可以分别读回，**处理方仍是原执行器或者原工作流的批准人**。统一看板不发任务、不代点通过、不通知外部。

| 来源确认的信号 | 状态列 | 原方待办 | 产物验收 |
| --- | --- | --- | --- |
| DSH `WAITING_HUMAN` | 运行暂等；投递栏可能仍是中继已存 | 原接收方处理 | — |
| A2A input-required | 原任务需要输入 | 原配对对话补输入 | — |
| A2A auth-required | 原任务需要授权 | 原侧走单独授权流程 | — |
| AMP `PAUSED` 且有 Flow 标识 | 原 Flow 暂停 | 去原方核对实际审阅单 | — |
| AMP 仅报告 `PAUSED` | 暂停原因待查 | 查看原编排，不先标人工审批 | — |
| 任一来源确认完成 | 执行结束 | — | 独立核验实际产物 |

### 两端都开着时

每次查询先在 SQLite 领取该工作项的最新读序。浏览器刷新或关闭重开，仍显示原本的查询进度。同卡只有当前读序可写回；404 保留旧记录并标「此轮未确认」，有旧记录不重派。AMP 读权限失效时隐藏这一卡的原执行状态，同板其他来源不受影响。暂停后的重新运行只标执行变化，不凭通信结果认定人员审批。响应地址、回应凭证、正文、原单与内部 Flow 标识不进入展示对象；持久观察检查点只保留状态和做匹配所需的身份字段。

### 验收

`node --test tests/native-pause-matrix.test.mjs`。用文件数据库验证关闭再打开、读权限变化、晚到与 404、不同工作项串用、三协议分开及状态与产物分开。引用：[Rivule DSH 原单取证](DSH-NATIVE-READBACK-DECISION.zh.md)、[A2A TaskState](https://a2a-protocol.org/v1.0.1/specification/)、[AMP 状态查询](https://docs-platform.crewai.com/platform/en/guides/kickoff-crew)、[AMP 原方审核](https://docs-platform.crewai.com/platform/en/features/flow-hitl-management)。这是脱机验证，真实 PA、真实审批、V388 和 main 未改。
