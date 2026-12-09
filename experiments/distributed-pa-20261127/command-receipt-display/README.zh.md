# QQ／Discord 指令回传：状态看板契约

同一条指令在回复入口与看板用同一组词。不用任务的「完成」替代指令进度。

| 已核到的证据 | 画面显示 |
| --- | --- |
| 渠道收到通知 | 这是通知回执 |
| 回调超时，尚未核到原指令 | 入队待核对 |
| 原队列 pending | 已入队，待助手领取 |
| 原助手 claimed，领取期限有效 | 助手已领取，等待回报 |
| 领取超时，原单还没有助手回报 | 结果待核对；可接受同一原指令的第一份回报 |
| 助手已明确回报 `unknown` | 助手报告结果未确认；核对既有证据 |
| 待领过期 expired | 已到期，本次未领取 |
| 原助手回报 completed／rejected | 助手报告已完成／助手报告已拒绝 |

只接受原指令、来源和上下文都对齐的有效证据。晚到的第一份回报归原记录，不补派。若原助手已明确回报未确认，同一原单的回报记录不接受不同结果覆盖；重复 ACK 在缺少回报归因时仍待核，不从通知回执或领取状态猜成任务完成。完成是来源回报；产物与人工验收另记。不显示正文、标识或令牌。

数据结构来自固定主线的 [MessageBridge](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/src/owner/message-bridge.mjs#L158-L207) 和 [来源侧 hook](https://github.com/ZRainbow1275/Rivule/blob/8d16915e17b522bc591ecebec46968fa5b61af4e/docs/source-bridge-hook.md)。实验输入是同一原指令的本地已核对记录，不增加工作台读取接口，也不假定 V388 有此界面。需要有原运行记录才能显示结果；「核对原指令」只是下一步意图，不配置真实查询、发送或重新执行。

```sh
node --test command-receipt.test.mjs command-receipt-reopen.test.mjs
```

19 条既有展示断言之外，新增两条真实源码的 SQLite 冷重开检验，分别用 Discord 和 QQ 合成指令验证两类「未知」。运行需要支持 `node:sqlite` 的 Node（本次 v24.22.3）。测试从固定主线 `8d16915e` 读 `MessageBridge`，不访问真实账号、频道或原单。原账号、V388 和主分支不变。它与「刷新原工作台旧任务」以及「消息实收」是三个独立验收。
