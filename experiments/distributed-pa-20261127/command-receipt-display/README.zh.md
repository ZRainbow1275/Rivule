# QQ／Discord 指令回传：状态看板契约

同一条指令在回复入口与看板用同一组词。不用任务的「完成」替代指令进度。

| 已核到的证据 | 画面显示 |
| --- | --- |
| 渠道收到通知 | 这是通知回执 |
| 回调超时，尚未核到原指令 | 入队待核对 |
| 原队列 pending | 已入队，待助手领取 |
| 原助手 claimed，领取期限有效 | 助手已领取，等待回报 |
| 领取超时或 unknown | 结果待核对 |
| 待领过期 expired | 已到期，本次未领取 |
| 原助手回报 completed／rejected | 助手报告已完成／助手报告已拒绝 |

只接受原指令、来源和上下文都对齐的有效证据。晚到的结果归原记录，不补派；重复 ACK 在缺少回报归因时仍待核，不从通知回执或领取状态猜成任务完成。完成是来源回报；产物与人工验收另记。不显示正文、标识或令牌。

数据结构来自固定主线的 [MessageBridge](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/src/owner/message-bridge.mjs#L158-L207) 和 [来源侧 hook](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/docs/source-bridge-hook.md)。实验输入是同一原指令的本地已核对记录，不增加工作台读取接口，也不假定 V388 有此界面。需要有原运行记录才能显示结果；「核对原指令」只是下一步意图，不配置真实查询、发送或重新执行。

```sh
node command-receipt.test.mjs
```

相同断言在隔离 JavaScript 中通过 19 例。原账号、V388 和主分支不变。它与「刷新原工作台旧任务」以及「消息实收」是三个独立验收。
