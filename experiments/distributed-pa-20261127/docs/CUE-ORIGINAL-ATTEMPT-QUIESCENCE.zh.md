# Manus Cue｜原消息、子任务和后台都分开看

| 观察到什么 | Rivule 下一步 |
|---|---|
| 回包是已投递或待所有者审核 | 保留原尝试。回包的 request ID 不是已进对话的原消息 ID；只用既有对账适配器核对原消息。 |
| 原用户消息已见，主会话停止 | 记录本次投递，保持未关单。Cue 的主 task 是持续对话，不能把主会话“停了”当本次文稿结束。 |
| 可信宿主确认了本轮原消息和子任务；主 Agent 停了但后台仍在跑 | 保留待执行。当前只读测试不会发消息、确认、恢复、重派，也不扫其他子任务猜归属。 |
| 原子任务停止，且明确没有后台任务 | 只能进入「等待核对原件」；内容、文件和审阅必须独立验。旧任务缺后台字段按未知显示。 |

主要一手证据：[Manus Agents](https://open.manus.ai/docs/v2/agents-overview)；[发送消息返回状态](https://open.manus.ai/docs/v2/task.sendMessage)；[持续任务生命周期](https://open.manus.ai/docs/v2/task-lifecycle)；[精确任务详情](https://open.manus.ai/docs/v2/task.detail)；[原对话读取](https://open.manus.ai/docs/v2/task.listMessages)。公开资料支持持久主会话及子任务一般关系，不足以将当前主会话中新出现的子任务自动归到本轮。合成测试由独立可信宿主提供当前任务与原消息匹配，实时接入还需证明这一关系与许可范围。运行态仅发最少信息标签，不输出标题、账号、正文、凭据或附件；这份 fixture 不给现有运行板新增自动执行权限。

**同名产品分开**：[Cue by Manus](https://cue.im/) 走 Manus V2；[Cue OS](https://cueos.ai/) 的[运行位置文档](https://docs.cueos.ai/features/agent-runtime)和[定时任务文档](https://docs.cueos.ai/features/communication/routines)标明 Plus One Labs。本机 CLI 会话、远程对话和定时任务分别核对。列进观察目录，不作为实名账号池、更不自动读取本机历史，不能用列表绿勾或最近一次任务冒充原单。

复验运行 `node --test tests/manus-cue-quiescence*.mjs`。组合测试使用仓内原 Manus Cue 适配器，对固定原任务做一次合成读取并联动本轮分类，无写请求或真实联网。累计新增 12 项离线用例，目录扩到 184 条入口，183 条老记录只有 Manus Cue 一条补充证据，原能力级别未升级。
