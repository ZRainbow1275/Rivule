# Rivule 首单｜先核对，再决定是否接自动回读

**首试选北京百炼的一条非敏感旧任务。先在原平台对照，不用提供 API Key，不重发任务。** 由用户自己选已存在的应用任务，打开原平台同一条记录。核对原号、当下状态、文本产物中一个已商定的无敏感含义标记；若缺字段，就记作缺失，而非猜测。只保存分类结果，不保存原号、产物原文或账号凭据；对照后仍单独决定是否验收。

| 看板三格 | 首试成功能写什么 | 不自动升级成 |
|---|---|---|
| 人工核对 | 原号／状态／产物已对照；或待核对、对照不一致 | 后台读取成功 |
| 自动回读 | 未实测 | 已接入、已授权 |
| 人工验收 | 未作出 | 已通过 |

**百炼。** 北京异步应用的原任务查询有[官方接口](https://help.aliyun.com/zh/model-studio/asynchronous-call-api-reference)；[网关认证](https://help.aliyun.com/zh/model-studio/flow-agent-api-authentication)用 DashScope Key，组件 OpenAPI 走另一套 IAM 签名。[百炼权限说明](https://help.aliyun.com/zh/model-studio/permission-management-overview)以业务空间为 Key 能力边界，且北京 2026 年 3 月 25 日及之后创建的 Key 不因删除创建者而吊销。名为[只读的数据策略](https://help.aliyun.com/zh/ram/developer-reference/aliyunbailiandatareadonlyaccess)还允许创建会话及停止生成，不能当成“只读这一条”的凭据。本轮查阅的文档没有给出一条已存在原单的供应商强制最小授权，故保留人工首试。若未来选自动回读，另验原应用、地域、单任务范围、实际查询效果及独立撤销，再申请；不将本地只写 GET 当授权边界。

**小豆。** [开发者 App Store 页面](https://apps.apple.com/cn/app/id6815582077)确认是独立个人助理；[豆包插件的多任务文档](https://open.doubao.com/apps-plugin/docs/backend-development/multi-task)则讲插件业务在用户触发后创建、更新自己的远程任务。方向和对象都不同，本轮未确认可读取小豆个人现有任意指定原单的官方接口。分类为「人工交接」，最多记录本人提供的无敏感标记已对照，不声称识别了原号、读到任务状态或完成验收。另见[小豆隐私政策入口](https://www.doubao.com/xiaodou/legal/xiaodou_privacy)。

## 当前验证

仅本地合成双入口：完整人工对账、部分、错号、串源、换单、撤销、重复或晚到回执的结果可回放。并发打在同一票上的相反结果，以第一份已经提交的记录为准，第二份冲突不覆盖。重开卡片只读。和原有百炼、千帆表共存，人工观察不改旧读回或验收。URL 只映射固定演练投影；不是生产鉴权，没有网络写入口。正式工作台、外部账号、部署不动。
