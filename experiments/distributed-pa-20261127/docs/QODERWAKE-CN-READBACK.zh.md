# QoderWake CN：同会话不等于同一次执行

官方的自动任务说明区分 API 接收、运行历史和最后产物。同一用户、同一任务、同一 wakeSessionUniqueId 可使用同一上下文、顺序运行多次。这个字段不是去重键。CN CLI 分别有按会话列运行、按原单/trace 查明细的入口；还没有核实在真实账号下怎样可靠把一次触发回包映射到原执行，或把查询凭据收窄到这个执行。

离线适配器只读合成证据：没有映射就保留原单，不列最近会话、不补发；只凭原执行证词读那一个 run；其他席／代次、Waker 改变或撤权都不能沿用结果；已运行完成仍然等独立原件。没实现真实触发、登录、重试、取消、派工或 webhook。没有运行 Qoder CLI 或在真实账号上启用任何操作。

QQ 和 Discord 分开对照。连接绿灯只说明配置状态；各自必须有同一次通知的接收证据，纯文本第一行也标出实际来源。合成测试明确覆盖 Discord 收到而 QQ 未收到。国际官网只说明其 QQ 回最终文本或 Markdown；本实验没有宣布 CN QQ 支持进度、附件或等同的接口。

QBot 的促销、调用方式不属于 QoderWake CN；国际版和 Cloud Agents 也不借用 CN 回执或授权契约。真实启用前需用授权测试账号、公开输入、已确认范围及固定环境验证原单回包映射和真实 QQ/Discord 双渠道收件，再考虑上线。

官方：[自动任务](https://docs.qoder.cn/en/qoderwake/automated-tasks) · [CN CLI](https://docs.qoder.cn/en/qoderwake/cli-reference) · [国际版 QQ](https://docs.qoder.com/qoderwake/im-configuration)。
