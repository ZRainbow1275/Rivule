# 百炼原文件只读验收台架

两轮重写同一路径时，只验原单钉住的 Artifact 版本。更新的同名文件和旧同名文件都不能替代它。

| 条件 | 文件栏 | 下一步 |
|---|---|---|
| 原 Session/环境/Turn/版本 ID 对齐，原始字节与独立清单吻合 | 文件已核 | 人工验收另计 |
| 原件未出现在列表、分页中断、下载返回错误或字节不符 | 文件待核 | 等原端证据，可再次只读检查 |
| 收到原件字节但没有独立清单摘要 | 文件待核 | 记录观测摘要；不自签验收 |
| 原单没有文件能力或只产出最终文本 | 仍走已有文本试点 | 先核原端文本，不补派一张文件单 |

读取顺序：已固定来源 → List（若有下一页用 last_id）→ Get 元数据 → Content（只收 200 和 application/octet-stream）→ 流式长度、SHA-256。列表校验有页数和字节预算；按当前实验的严格策略，分页未查全即不继续下载。真实 SDK 的连接、请求超时、流关闭和身份绑定留到试点，当前 reader 是无网络夹具且没有派发入口。文件栏不更新执行状态、人工验收或外送状态。空文件只在夹具上验证，不假定服务会发布空文件。

运行 `python -m unittest -v`：10 组通过，含二进制、跨账号/空间/区域、重复页、旧版本、缺页、元数据冲突、截断、同长度换内容、无独立摘要。只改实验分支，V388 和真实账号保留。

来源：[列出 Artifact](https://help.aliyun.com/zh/model-studio/openai-compatible-agents-api-artifact-list) · [获取 Artifact](https://help.aliyun.com/zh/model-studio/openai-compatible-agents-api-artifact-get) · [下载 Artifact](https://help.aliyun.com/zh/model-studio/openai-compatible-agents-api-artifact-download)。
