# Rivule 首版｜一条 Zot 更新的双渠道验收

先看 [两张示意卡](demo.html)；本页检查已经允许的真实渠道，不需要改绑账号来参观展示。

| 验收层 | 看什么 | 对应证据 |
| --- | --- | --- |
| 来源 | Zot、当前授权工作区及非敏感测试任务 | 源端授权读回与任务路径 |
| 入站 | 同一条事件只上报一次 | 原 `event_id` 与 `receipt_id` |
| QQ 发出 | 回执的 `channels` 下 QQ 项 | 渠道状态与核对时刻 |
| Discord 发出 | 回执顶层 `delivery`／`deliveries` | 渠道状态与核对时刻 |
| 接收页实见 | 两处均看到 Zot、同一测试短编号、同一消息语义 | 本人分别确认，或两张仅含这条测试消息的裁图 |
| 回复往返（另验） | 从相同的可授权任务消息返回来源 | 独立命令号、领取或拒绝、实际结果分别记录 |

## 开跑前

- 由所有者选择这一次测试的源、现有测试项目、接收账户及渠道。两个账号暂时对不齐，就先看示意卡；不代换绑定、不借身份、不启用额外回复权限。
- QQ 要明确是当前会话的持续通知，而不是一次性验证或固定回复；确认允许 Zot 来源及测试项目，且队列未暂停。有不可用项就停在预检。Discord 确认当前关联接收页。预检允许只读，不承诺实际送达。
- 用独立测试任务和唯一短码 `RIV-YYMMDD-A`，正文只写 “Zot｜测试短码｜进度更新”。不把用户的真实任务正文或私人会话复制到测试素材。首版验收不派发真实工作。

## 只用同一编号

1. 来源用 `get_task_snapshot` 按获准项目、任务、run、branch 查现状；只有源端分配下一序号。按实际 `tools/list` 格式主动调用一次 `publish_task_update`，保存返回的回执。
2. 用同一来源 `get_delivery_status` 查原回执，按上表分别记两渠道状态。QQ 的 `provider_accepted` 和 Discord 发送成功都填「渠道回执」，不代填「实见」。两端同源名和短码都见到才写「双端实收」。
3. 等待或未知：只查原回执和接收页，不换编号或补发。如果回执缺失，标「历史不可查／未实见」并保留现有证据；不把不明结果标为失败或成功。
4. 如果以后单独同意回复试验，用无副作用的「只回当前测试短码」，验证原任务、来源和通道绑定。Discord 签名按钮／模态，QQ 明确的 `/rivule UUID instruction`，都只按部署中实际可用能力使用。原来源领取和回执不是执行授权，不触发派工或外部动作；只在真实结果出现后记完成。

旧记录 **20261022-1011** 是历史基线：当时 QQ 有本人实收确认，Discord 有发送回执。它不填到新验收单。V388 部署启用了哪些回传功能仍须另核。百炼另作「已有原单和原产物」的只读试点，不用来替代本次中继。

**源码依据（固定快照）**：[上报与回执](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/docs/GETTING_STARTED.zh.md#first-message) · [QQ 会话与未知状态](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/docs/OPERATIONS.md#qq-session) · [Discord 回传](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/docs/discord-command-adapter.md) · [QQ 回传](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/docs/integrations/qq-message-commands.md)。
