# Agno AgentOS × Rivule：只读核对原 A2A 任务

**设计选择：** 任务页断线后只查回执里的原任务。供应商要求继续输入时，显示「等待原端输入」；即使供应商后来显示完成，也只进入「待 Rivule 验收」。另一席独立工作不等待这次查询。

| 核对项 | 这一轮 |
|---|---|
| 协议 | A2A JSON-RPC 1.0.1 的 GetTask，固定原任务标识，historyLength=0；响应核对 RPC、原任务和原上下文。 |
| 版本 | Agno v3.2 起改用官方 A2A SDK 1.x 并移除旧 v1 路径。夹具只允许明确标识为 v3.2.1、单租户、已启授权的合成绑定。版本字符串或公开 Agent Card 不是现场授权证据。 |
| 凭据 | 按原实例、端点引用、Agent、非管理员服务身份、不可变凭据引用和授权代次成组核对。只接受精确资源 read 的合成事实；不能把显示名相同、默认 PAT、共享密钥、管理员或可派工的凭据当只读。 |
| 数据 | 无历史不代表无内容。GetTask 仍可能返回正文和附件。夹具仅读取状态的封闭枚举，不访问 message/artifacts/history，不产生链接、审批、改派或任务事件。真实试验须先用经授权的同域合成运行，由原端适配层完成裁剪。 |
| 拒绝与恢复 | 错席、不存在、跨上下文、响应错误和撤权对调用者只呈「不可见」；读取中同名凭据被换下则丢弃旧响应。不可用不等于原单未执行，无同步补发、无列表回退、无自动继续或取消。 |
| 尚未做 | 尚未启动真实 AgentOS，未验证真实端点授权、供应商版本的细粒度 scope 或真实脉络的读权限。这是离线夹具，不是接入。若现场只允许执行者身份且只能用含运行权限的凭据，则保持人工核对，不把读权限和派工权塞进同一前端通道。 |

## 参考和版本边界

- [Agno v3.2.0 发布说明](https://github.com/agno-agi/agno/releases/tag/v3.2.0)：新旧接口切换及数据库存储 A2A 任务。
- [Agno v3.2.1 发布说明](https://github.com/agno-agi/agno/releases/tag/v3.2.1)：夹具选择的版本标识。
- [Agno A2A 文档](https://docs.agno.com/agent-os/interfaces/a2a/introduction)：区分读、运行和任务归属。页面仍展示部分被发布说明废弃的 v1 路径，因此不从该示例推断新版本 URL、参数扩展或上线授权。
- [Agno 服务账号](https://docs.agno.com/reference-api/schema/service-accounts/create-service-account)与[撤销](https://docs.agno.com/reference-api/schema/service-accounts/revoke-service-account)：显示 principal 与凭据记录是不同量；供应商多工作进程可能有撤销传播延迟，Rivule 的授权代次在显示前另查，不用供应商缓存当授权来源。
- [A2A GetTask](https://a2a-protocol.org/v1.0.1/specification/#313-get-task)：版本化按原 ID 查询、区分任务和消息；标准请求不借用旧接口的 contextId 参数，原上下文由本地绑定并在响应核对。

## 复验

`node --test tests/agno-a2a*.test.mjs`。两条 SQLite 连接让另一席在查询挂起时正常提交并验收；替换同名服务账号后旧完成包被丢弃，冷重开后以原绑定做独立合成检查。四帧里原任务开工一直一次，合稿不解锁；查询对账本及 outbox 零写入。看板 v30 的场景「Agno：同名账号换了，原回执还算数吗？」按这四帧生成，并列原单、独立交付与合稿。界面没有派工、补输入或供应商链接。原端完成和采用原件分开。

生成与复验：运行 `node examples/rebuild-verified-replay.mjs --check` 对照 29 份原测试回放；`node examples/build-board.mjs` 生成单文件；`node examples/smoke-board.cjs` 验证新场景四步、原单只派一次、始终不解锁合稿、切换场景后清空旧状态。Chrome 离线测试检查 1180、390、320 像素三尺寸实际按钮点击，所有 30 个场景无横向溢出，无外部请求或未捕获错误。

第四步是显式恢复原始绑定后的一次新查询；既不是自动采用替换账号，也不是接受供应商所报的结果。前三步中，另一项任务可以独立交付，原任务仍需要原端输入或原件验收。
