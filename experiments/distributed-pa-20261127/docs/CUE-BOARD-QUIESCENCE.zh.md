# Rivule 离线试验｜Cue 停止后收到原件，仍不自动送审

Cue 主会话可以在后来被后台任务、新消息或定时器唤醒。Manus 的 [任务生命周期](https://open.manus.ai/docs/v2/task-lifecycle) 与 [任务详情](https://open.manus.ai/docs/v2/task.detail) 将主状态与后台状态分开；历史任务还可能没有后台字段。Rivule 单独核对原单的回执、该轮子任务确已停下，以及交稿渠道的独立签名，不把平台的「停止」推成「完成」。

| 两路证据 | 看板的离线状态 | 下一步 |
| --- | --- | --- |
| 只有主会话停止、轮次对不上，或后台字段缺失 | 当前状态待核对 | 无复核票 |
| 后台仍在运行 | 运行中 | 不催、不重派；其他席位照常推进 |
| 已核对原消息，确属当前尝试的子任务停止、后台标记明确为 false；无新鲜原件 | 已停，待交稿 | 只显示状态 |
| 上一行成立，独立签名已核对当前原件 | 已收到原件，待人工核对 | 仅给主 Agent 提示，不创建复核票，不打开或返回文件 |
| 停止后状态反转、授权撤销、换尝试 | 撤下旧显示 | 同一尝试重新停下也须有反转后新的作品证词 |

实验把 Manus 作为独立 provider 放到双证据闸门上。映射显式转换地理别名，只接 exact owner、seat、task、attempt、epoch 和原主线程绑定；宿主还须证明本次原消息与所选子任务的关系以及当前读到的详情，供应商通用子任务列表不作为这层证明。演练中这个关联由隔离宿主提供，不调用真实接口。仅看板内部收录状态与校验过的摘要，不把 Manus 正文、子任务 ID、原件或凭据放进看板投影。双证据照旧需要互不替代的授权和短时鲜度；其他 PA 保留其正式完成枚举，不借用 Cue 的状态，也不被 Cue 卡住。

61 项测试全部通过，含 9 个新增场景：合成原消息查询、只看主会话、后台字段缺失或任务反转、独立作品、跨席与跨区、重复与冷续、权限变更、另一个席位正常入队、恶意字段隔离。Compose 仅调用注入的一个 mock GET 进入原连接器；0 次真实执行、0 次真实账户读取、0 次自动验收。V388、生产看板与 main 保持不变。

在该实验根目录运行：
```sh
node --test tests/cue-board-join-fixture.test.mjs tests/manus-cue-quiescence-fixture.test.mjs tests/manus-cue-quiescence-composition.test.mjs tests/isolated-delivery-gate.test.mjs tests/agno-a2a-task-readback-fixture.test.mjs tests/n8n-execution-readback-fixture.test.mjs
```

后续先找供应商能否正式提供「原消息→子任务」绑定与最小读取授权，再考虑把「待人工核对」接进产品任务板；在那以前仍是离线状态适配，不开启自动流转。
