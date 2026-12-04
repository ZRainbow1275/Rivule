# QQ × Discord：原单与通知双状态回放

打开 [preview/board-replay.html](../preview/board-replay.html) 或下载后在浏览器打开。这里的四步来自同一个 SQLite 实验：DSH 和 OpenClaw 各走自己的适配器，合成回包，双卡分别校验授权。页面只展示已投影的字段，无脚本、凭据、任务编号、网络请求或发送按钮。

| 步骤 | QQ / DSH | Discord / OpenClaw |
|---|---|---|
| 已核对 | 执行中，准备交给发送方 | 执行结束待验收，原通知已交给发送方 |
| 原单查不到 | 仍是执行中 | 当前未核实，附上次核对，原回执继续等 |
| 原单拒绝访问 | 不受影响 | 隐藏历史，原回执继续等 |
| 原回执对账 | 新的来源读取作废旧准备 | 原回执结清，来源仍需授权 |

重建页面（在实验目录内）：

```sh
node --input-type=module -e "import {renderReplay} from './workspace/board-replay.mjs'; process.stdout.write(renderReplay());" > preview/board-replay.html
node --test tests/*.test.mjs
```

首版 64 项离线测试通过。Chrome 桌面实点核对：两个渠道并列；键盘打开后续三步，只有查无原单的步骤显示历史；拒绝授权时原回执仍可独立等待。V388 和真实账号、通知、外部任务不变。

## 新增工作区来源

每张卡把原单状态、工作区来源、通知回执分三行。QQ 示范共用工作区，Discord 示范从已核对的存档创建分支。Discord 原单暂时查不到时，独立核对过的工作区来源仍可显示；来源明确拒绝访问时，去掉这张卡的工作区标记，仍保留待对账的原通知，QQ 不受影响。换房、换授权代数或换运行批次需新的对应工作区绑定。

Chrome 实际展开四步核对；74 项离线通过。网页及看板读取均不派工、不发消息、不接触账号，V388 未改。
