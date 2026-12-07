# PA 接入清单

清单按市场、产品类型、接入方向和核验级别并行维护：派工、主动领单、只读、人工交接、观察。消费者账号、企业租户、Agent Builder、自托管和协议单列。已有公开接口的能力也需要实际账户、已确认的数据处理地域、固定执行席位和预算；完成模拟不自动获得真实派工权限。先做公开短文本，不开放发送邮件、购物支付、账户操作或其它工具动作。

基础矩阵合并国内和国际官方资料，再按路线补适配器和测试。对无官方路线的应用保留人工交接，不自动打字登录、不复用其他人的会话、不借换号避限。想扩展覆盖，优先添可确认的接口实现，不用品牌数量替代完成率。

## 复验与扩展

- `evidence/domestic.json` 与 `evidence/international.json` 保留核验来源、具体能力、入口条件及尚未证明的能力。合并表去重的是同一入口；同品牌但授权或执行方向不同的入口保留为独立行。品牌数、产品入口数和离线验证数是三个指标。
- 加一条记录，先证明“谁发起→什么凭据→拿到什么回执”，再注明部署和费用。数据接入、设备扩展、文本回复、触发脚本和完整任务派工不混称。
- 重建：`node catalog/merge-evidence.mjs global:catalog/evidence/international.json cn:catalog/evidence/domestic.json global:catalog/evidence/international-late-additions-20261128.json global:catalog/evidence/wiro-20261129.json both:catalog/evidence/dify-selfhost-20261130.json both:catalog/evidence/windmill-selfhost-20261130.json both:catalog/evidence/langflow-selfhost-20261130.json both:catalog/evidence/agno-agentos-20261201.json cn:catalog/evidence/coze-ai-deployment-20261202.json both:catalog/evidence/n8n-execution-metadata-20261202.json cn:catalog/evidence/qoderwake-cn-20261202.json global:catalog/evidence/cue-product-and-quiescence-20261202.json both:catalog/evidence/flowise-oss-lifecycle-20261203.json cn:catalog/evidence/huawei-celia-cloud-a2a-20261203.json global:catalog/evidence/google-gemini-enterprise-a2a-20261203.json both:catalog/evidence/openclaw-a2a-20261203.json && node catalog/build-catalog-view.mjs catalog/market-merged.json && node catalog/smoke-view.cjs`
- 实验测试：`node --test tests/*.test.mjs adapter/*.test.mjs`。此清单内无 provider token 或生产绑定，不向第三方发送请求。OpenAssistant REST 与 MCP 是两个出口；官方 CLI 派工也只表示路线存在，须独立评估执行器和原会话回执。

11 月 28 日补录 3 个不同入口：inference shell 国际托管运行时（REST 和 A2A 两种协议归同条）、Poppy 企业互通规范、TaskBullet 人工交接。三条均非真实接入；Poppy 不扩大个人 Muse 直推能力。

11 月 29 日补录 Wiro Agents（国际托管候选）。公开接口有派工路线，Rivule 仅做合成原单对账，未接发送器；不计入完整路线的离线通过项。

11 月 30 日补录 Dify 已发布 Workflow 自托管入口。GET 详情实现按租户及应用查询，不以用户隔离，详情也未返回发布版本，故只对专用测试应用和原 POST 返回的运行编号做合成对账；另由宿主固定版本、工作流 ID 和显式输入。无任何真实派工，暂停须由拥有者在原服务处理。

11 月 30 日补录 Windmill 固定版内嵌 Agent。原异步任务 UUID 和固定工作流版必须一起保存，路径限制的只读凭据与运行凭据分开。区分不存在和查不到原单均不重派；仅离线验证。

11 月 30 日补录 Langflow 自托管 v2 后台工作流。Beta 后台响应须认同一原 job；后台忽略 output_ids，需要固定工作流只产出一个已核对的文本组件。API 凭据不是进程隔离；无任何真实派工。

11 月 30 日复核原有 Gumloop 条目，不重计入口。排队 POST 的 202 证实平台收存；队列只显示等待记录。只读同会话对账时，原回执 ID 必须原样相等；队列空或另一条同内容不证明原单未发，进入会话也不证明特定 Agent 版本完成处理。详见 [队列契约](../docs/GUMLOOP-QUEUE-READBACK.zh.md)。

12 月 1 日补录 Agno AgentOS 自托管 A2A 原单查询，计入「只读」而非派工。版本升级后不沿用旧路径；按原任务、上下文与授权代次丢弃过期状态。合成隔离夹具已测，未绑定真实运行实例。详见 [原单状态契约](../docs/AGNO-A2A-STATUS.zh.md)。

12 月 2 日补录扣子 AI 编程独立部署入口。查询可用于保活，按「观察」列出，不纳入看板被动轮询及通用只读路线。重部署后同地址不认作原部署。[部署保活边界](../docs/COZE-DEPLOYMENT-KEEPALIVE.zh.md)。

12 月 2 日补录 n8n 原执行元数据（与 Nod 分列）。官方有只读范围和查询；合成通过不等于真实授权。不会自动恢复等待态、读原运行数据，或将成功状态作为交稿。详见 [原单状态及边界](../docs/N8N-EXECUTION-READBACK.zh.md)。

12 月 2 日补录 QoderWake CN 自动任务，先列观察。接受 HTTP 回包和复用上下文不能证明唯一执行；原单映射和实际只读权限未核。国际版 QQ 只回最终文本或 Markdown 的说明不直接外推 CN。

12 月 2 日将 Plus One Labs 的 Cue OS 独立登记为观察入口，不借用 Manus Cue 的 API 或账号。原 Manus Cue 派工候选维持原级别；追加停轮、持续后台、原子任务归属三项核对，详见 [Cue 停止状态对账](../docs/CUE-ORIGINAL-ATTEMPT-QUIESCENCE.zh.md)。

12 月 3 日补录 [Flowise OSS 上游生命周期](https://flowiseai.com/sunset)。原仓库已归档，保留为历史观察项。官方公告列出的节点针对开源仓库；Cloud 或独立维护分支另行核验。本次同时重建展示页，已有来源记录的 QoderWake CN 和 Cue OS 一并出现在清单，原 Manus Cue 派工等级不变。

12 月 3 日补录两种不同方向的 A2A：小艺开放平台把用户请求送至开发者 Agent；Gemini 企业版让外部客户端调用已登记的特定代理。两项均先列观察。小艺断流和 Google 会话续聊均不触发 Rivule 自动重发；Google 的原任务查询作为独立待验入口，不接收仅有会话号的记录。

12 月 3 日补录 OpenClaw A2A 原任务回读，与 webhook 分列观察。固定版本源码直接返回任务对象；终态有保留期限，不能把一次查不到当作重派信号。详见 [原单核验](../docs/OPENCLAW-A2A-RETENTION.zh.md)。

12 月 7 日新增 Make MCP 原执行结果（文档确认、只读待适配）与 AWS AgentCore Runtime 后台会话（仅观察），共 190 个产品入口。Make 能给出原执行号时先取原结果，丢失执行号留待人工；AWS 会话健康只用于环境状态。均无真实调用。已保存完整清单的增量重建可运行 `node catalog/apply-make-agentcore-evidence.mjs catalog/market-merged.json catalog/market-merged.json`，随后重建 HTML 和跑页面检查。完整合并器也载入该证据。
