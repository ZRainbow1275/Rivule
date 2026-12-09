# Rivule · OpenHands Cloud 原会话元数据
对照 [OpenHands Get Conversation 官方协议](https://docs.openhands.dev/api-reference/get-conversation) 与 [原轨迹读取说明](https://docs.openhands.dev/api-reference/get-trajectory)，这是 Cloud 现有会话的元数据读取，不是自托管 SDK 的执行接口。官方的元数据示例同一响应可能带会话密钥、仓库、分支和 PR。只读不等于可复制整包进日志。

| 离线试点步骤 | 预期行为 |
| --- | --- |
| 拿已存在会话编号和对应读取授权，在受信宿主内核对账号、工作区、授权代 | 只规划同一原编号的单次 GET，不列举会话，不查轨迹、不跟重定向，不附带真实凭证 |
| 看到运行环境 READY、STOPPED 或断开 | 只显示该会话和运行环境的离散状态；Agent 执行、产物、人审、外送各自不变 |
| 授权在请求后变化，或应答属于另一会话 | 不接收，不改选、重启或补发 |
| 200 带会话密钥、仓库、PR 或新未知字段 | 扔掉原正文及自由字段，仅两个枚举作为来源观察；错误正文不进入观察 |

运行 `node --test readonly.test.mjs`。9 项 Node 测试，含合成响应中敏感字段不能进入持久数据、SQLite 冷关后只读重开、观察记录仍同。没有第三方网络客户端、真实访问令牌、生产账户或看板改动。工作区键和授权代是 Rivule 的本地绑定，不是 OpenHands 响应的远端证明。试用前需本人选定允许的测试账户与一条原会话，在受信一侧核权限、区域和最小读权限；若不能隔离真实 X-Session-API-Key 的用途，则只保留手工入口。不要用本台架推断云端的实际权限粒度或套餐可用性。
