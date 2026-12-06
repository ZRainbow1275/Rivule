# 腾讯云 ADP：只读回原工作流，不接管执行

| 场景 | 看板结果 |
|---|---|
| 拿到原 WorkflowRunId、创建时钟 | 已接收，不写完成 |
| 同一开发域主工作流返回 1／2 | 排队／原端记录执行中；子工作流或当前回复不能替代主单 |
| 断线、路径缺失、凭据切换、时钟冲突 | 本次未确认；保留上次原端状态，不补发 |
| 主工作流返回 3，且身份和时钟相符 | 执行结束，独立验成果；不发通知、不自动验收 |
| 原端记录 4／5 | 失败／取消；不自动重试 |
| 工作流在等补充资料 | 现有详情状态整数表未单列待输入；看板保持原端状态，不把选项卡当作授权或恢复信号 |

**实际差异。** 现有接入目录的 SSE 是对话入口；这份原单回读走新版 ADP 管理端，同一产品但不是同一模式。开发域测试限定 Domain=1；旧版 LKE 和新 ADP 不混用。响应明确携带空子路径才确认主单；有成功子节点但主单仍运行时继续待核。创建页需要应用先设为单工作流模式。真实 CAM 权限、费用、接口可用区域、等待输入等真实回执仍未验证。

- [创建工作流运行实例](https://cloud.tencent.com/document/api/1759/139333)
- [查询工作流运行实例详情](https://cloud.tencent.com/document/api/1759/139330)
- [数据结构：WorkflowRunResult／WorkflowRunSummary](https://cloud.tencent.com/document/api/1759/132545)
- [继续执行等待输入的实例](https://cloud.tencent.com/document/api/1759/139328)，是写操作，本实验没有连接
- [腾讯元器停服公告](https://yuanqi.tencent.com/cl/service-discontinuation)：元器已停服，保留原观测条目，不拿其令牌或数据当 ADP 迁移授权

测试：在本目录运行 \`node --test adp.test.mjs\`，目录原版为相邻 catalog/market-merged.json。catalog-overlay.mjs 只补该条目的只读能力，188 个目录项不增不减，SSE 推送等级不变。board-demo.json 展示本地断线回读。只接收夹具，无真实网络传输、凭据、创建、恢复、停止、外送。读序锁仅限此实例；恢复持久状态和真实审批由宿主另行实现。
