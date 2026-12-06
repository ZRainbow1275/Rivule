export const adpId='cn-tencent-adp';
const evidence=Object.freeze({
 mode:'read',stage:'mock-tested',effect:'read-status',liveTested:false
});
const official=[
 'https://cloud.tencent.com/document/api/1759/139330',
 'https://cloud.tencent.com/document/api/1759/139333',
 'https://cloud.tencent.com/document/api/1759/132545',
 'https://cloud.tencent.com/document/api/1759/139328'
];
const added=[
 '仅原 WorkflowRunId 的开发域查询已做合成测试；绑定原 AppId、工作流、账户与地域；禁止拿成功子流当作主单。',
 'ADP 2026-05-20 管理 API 与原 SSE 推送为不同凭据；创建/恢复/停止均不属于只读通道。',
 '原端成功后独立验收文件，历史消息和当前回复均不作为结束凭证。'
];
export function overlay(rows){
 if(!Array.isArray(rows)||rows.filter(r=>r.id===adpId).length!==1)throw new TypeError('ADP row must be unique');
 return rows.map(r=>r.id!==adpId?r:{
  ...r,reviewed:'2026-12-06',routes:[...r.routes.filter(x=>x.mode!=='read'),{...evidence}],
  official:[...new Set([...r.official,...official])],limits:[...new Set([...r.limits,...added])]
 });
}
