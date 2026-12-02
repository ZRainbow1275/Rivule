# 两个生态，跟同一个项目

本轮演练：主 Agent 拆一份操作手册。DSH Squad 席写草稿，Agno / A2A 席独立检查引用。两条工作项分别登记，谁都不代替另一位执行。新的回放页由 SQLite 回归轨迹生成，逐步可看中继、断线、原单重连、等待人、交件，或直接跳到断线。

- DSH Relay 先回「中继存单」，只证明信封已保存；接收节点有自己的入账状态。Direct 的节点回执则由节点签名。Rivule 读的是发送节点已验证的那一单，不直连 Relay 去猜执行状态，不自造组织或重签信封。
- A2A 的复核任务走现有只读适配的注入式 GetTask；用原任务 ID 查回，连带核对本席位、原 context 和授权代次。执行结果与已交成果是两列事实。
- DSH 中断期间，A2A 独立进到待验。重启后 DSH 只查看原委派，先等成员决定，再收完成和单独的交件证据。两边模拟提交各一次。若提交回执没回来，保留待核，不另造 ID 或转派。

## 已验与仍需实测

连接全为进程内 fixture，没有账号、SDK 会话、通信、权限变更或跨境载荷。覆盖同一 SQLite 两个协调器抢占、冷恢复、Relay/节点区别、晚到旧阶段、错误席位、状态冲突与未交件。HTML 离线打开，各步的文案和按钮从实际测试轨迹验证；不写站点、不接公开 PA、不改 Rivule V388。附件验证标记仅由合成测试提供，后续须接现有的独立验件门。

实际最小下一步：在隔离的 DSH 自有部署中取得发送节点对单个委派的可信、最小权限状态来源；目前核对的是插件内部状态、UI 和协议实现，尚未验证对 Rivule 开放的只读接口。并行用现有 A2A 读回核对一份公开测试素材。两侧各自的身份与批准边界保持独立。

来源（DSH 固定主树 4855be3a5f03f9144f86a7c9e8dfdd1c085a47f5）：
- [DSH Squad 项目及 Team Planner](https://github.com/zhouCode/dsh-squad)
- [DSH 中继与 Direct 回执](https://github.com/zhouCode/dsh-squad/blob/main/packages/plugin/src/host/transport.ts)
- [DSH 投递与结果契约](https://github.com/zhouCode/dsh-squad/blob/main/packages/plugin/src/shared/contracts.ts)
- [现有 Rivule 的 A2A 原单读回](../adapter/agno-a2a-task-readback-fixture.mjs)

复现：在实验目录执行 node --test tests/two-ecosystems.test.mjs；执行 node demos/make-replay.mjs 和 node demos/check-replay.mjs 可生成并检查回放。
