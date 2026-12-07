# DSH 路线：固定两台的版本，不用远控替代委派

| 候选 | 实际能力 | Rivule 的用法 |
|---|---|---|
| DSH Squad v0.9.2 | 跨设备委派、接收方审批、投递与执行分列。官方发行版固定适配 Harness 0.1.5-rc.1 与 Cordis 4.0.2 | 保留路线 B：在指定隔离设备上固定已验证组合后，只查原委派；生产帐本不迁移 |
| DSH Remote Control 0.3.0 | 原生界面控制远端 DSH，远端控制者可经界面处理审批。项目声明适配 Harness 0.2.3，权限是完整远控 | 仅观察。不是只读、代理委派或独立验收，不放进 Rivule 的回看栏 |

## 真实试点准备

1. **先辨认版本，不碰现用配置。** Squad 的 [发行说明](https://github.com/zhouCode/dsh-squad/releases/tag/v0.9.2)对 Harness 旧版有明确分流：0.1.0-rc.6 / 0.1.1-rc.2 应使用 Squad 0.9.1；0.9.2 未宣称兼容较新的发行渠道。Squad 的 main 仍是发行提交 `4855be3`，Harness 自身的 [源码版本](https://github.com/deepseek-ai/deepseek-harness/blob/master/package.json)已到 0.2 系列。不用默认 npm 标签，也不把较新版本的远控适配转嫁为 Squad 兼容性。
2. **有现用历史时保留原目录。** 发行说明提醒 V3 会话迁移后不能直接由旧版本读取。因此仅使用独立测试环境和合成任务；不覆盖现用 DSH Home。复制旧会话和尝试降级均不属于这次试验。
3. **只读不足就停在手工核验。** Squad 的接收权不交给 Rivule；[Remote Control 的固定源码说明](https://github.com/stjq12/dsh-remote-control/blob/503bad60eea349ef3fe59c07a689bdafc9afd5e3/README.md)明确称为完整控制，不能替代一个只可读同一委派号的授权。它还会把部分原端审批交远端处理，不能作为“接收人与验收独立”的证据。
4. **正式验证仍遵循原计划。** 先测试中继已存、原端和接收方分别观察、恢复后查询同一原单，最后独立核产物。版本或身份未核则停；不安装、不迁移、不真实发单。

本轮只对照公开发行、固定源码和现有冷重连测试记录；没有在实际设备上安装以上组合。现有组合合成层的断线测试见 [同板冷重连](DSH-A2A-BOARD-COLD-READBACK.zh.md) 和 [执行器重启](DSH-A2A-EXECUTOR-RESTART.zh.md)。
