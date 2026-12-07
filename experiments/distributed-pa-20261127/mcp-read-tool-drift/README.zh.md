# MCP 工具变更时，暂停 Rivule 的只读回查

已审阅工具 → 完整清单和描述摘要相符 → 只读查原单  
清单变更、会话断开、凭据变更或快照过期 → 暂停 → 重读清单  
新清单与旧审核摘要不符 → 等重新审核，不重派、不合并迟到结果

[MCP Tools 规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)定义了分页 tools/list 与 tools/list_changed；通知需要服务端声明能力。Rivule 试验另加限时，避免只靠通知。工具描述、输入/输出 schema、annotations、execution 等都纳入摘要；服务端自报 readOnlyHint 不授予权限。独立人工审阅和宿主绑定账号、授权才给初始固定点。回查计划和返回都核对代次，即使列表复读恢复，旧返回也不改看板。

仅测试进程内守门契约。生产接线要在授权宿主内验证作用范围，在实际发起工具调用前和落库前重查当前代次；断线、撤权和 MCP 通知须实际接到 invalidate。摘要能发现声明变化，宿主仍须校验真实返回和服务端权限。试验既不调用 MCP，也不改变 V388。

`node --test gate.test.mjs`
