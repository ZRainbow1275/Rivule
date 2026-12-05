# 豆包 OpenAPI：会话查得到，原任务还要单独验

本记录只适用于**豆包开放平台商店应用**。服务端按用户授权读取会话。小豆消费者 App、豆包手机助手、应用插件远程业务任务、豆包工作均不是这个接口。

[官方调用示例](https://open.doubao.com/document/store-app-development/development-configuration/call-doubao-openapi)文档示例是读取一个 session，给出 id、status、updated_at 和会话名称。应同时核对 HTTP 200 与业务码 0。请求关联已授权应用、授权用户和原会话；解析完只向看板投影状态，不转发名称、标识、原响应或错误日志。

| 豆包会话状态 | Rivule 看板 |
| --- | --- |
| idle | 会话空闲，本轮结果未核对 |
| in_progress | 会话正在生成，原任务进度未核对 |
| requires_action | 回豆包核对要处理什么；Rivule 不批准 |
| failed | 会话报告错误；去原任务核对，不直接标原任务失败 |

会话是容器，同一容器可容纳多轮。等待审批或工具授权也属于会话状态。状态值、更新时间、HTTP 200、空闲均不能把某次委派写成完成，更不能触发重发。落后或同时间冲突的响应保留上次记录并标当前未确认。临时错误保持上一可信游标，避免旧响应回滚。没有运行 ID、对该次运行的终态和产物时，执行、产物和用户验收三栏各自保持未核对。

[权限规范](https://open.doubao.com/document/store-app-development/development-configuration)说明现阶段应用身份凭证尚未开放；[用户令牌示例](https://open.doubao.com/document/store-app-development/development-configuration/authenticate-and-authorize/get-user_access_token)列有会话读权限范围，但具体授权、发布版本及该账户可用性要单独核实。[应用插件业务任务](https://open.doubao.com/apps-plugin/docs/backend-development/multi-task)属于反向路径：插件自己的服务向豆包汇报业务进度。它的 outTaskId 幂等不能借给本路径。

下一步只有在拿到能锁定原运行的正式合同后，才考虑自动看板终态。现在仅验证离线映射；既不申请开发准入，也不绑定账户、试填真实数据、调服务或改 V388。
