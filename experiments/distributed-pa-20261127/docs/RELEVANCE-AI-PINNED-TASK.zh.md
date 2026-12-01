# Relevance AI：先验证单任务元数据，再谈接入

| 官方能力 | Rivule 实验边界 |
| --- | --- |
| 按 Agent 和明确 ID 查询 Task；也可列任务、查询历史或订阅 | 只试验原已登记 ID 的单次元数据读取；不枚举，不读历史，不订阅 |
| `action` 同时覆盖等待审批与升级给人工；`queued` 也可来自排队审批 | 看板只提示去原系统查看，不猜等待类型，不授予审批动作 |
| `completed` 描述供应商任务状态 | 进入「待 Rivule 验收」，不替代产物或接受合稿 |
| 服务器 API key 覆盖整个项目；浏览器 embed key 面向已公开代理或绑定 workforce | 专用测试项目、安全侧保管是真接入前提；不能把项目 key 当只读钥匙，不公开现有私有代理 |
| 项目指定 US / EU / AU | 固定绑定原地区；错误或不可用不自动切区 |

接口依据：[Agents](https://relevanceai.com/docs/sdk/agents)、[Tasks](https://relevanceai.com/docs/sdk/tasks)、[Authentication](https://relevanceai.com/docs/sdk/authentication)。只核对支持的 SDK 接口，没有把离线夹具的包装字段当官方响应结构。

本轮只用注入的合成 host；默认关闭，不安装 SDK、不存密钥、不创建任务、不调用服务、不跨区。读取绑定与读取后再验证都要求同项目、地区、Agent、原任务、Rivule 尝试及权限代次；撤权或改绑时丢弃已返回的结果。不读取标题、正文、事件、工具执行或链接。接入前仍要独立验证项目专用边界、密钥轮换、地域数据处理和产物验收契约。现有线上 V388 和演练看板不改。
