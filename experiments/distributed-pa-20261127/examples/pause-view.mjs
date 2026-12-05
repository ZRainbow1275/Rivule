const sources=Object.freeze({
 dsh:{title:'DSH Squad',work:'本地资料查验'},
 a2a:{title:'A2A',work:'对照来源整理'},
 'crewai-amp':{title:'CrewAI AMP',work:'结构化草稿'}
});
const states=new Map([
 ['WAITING_HUMAN','等待接收方输入'],['provider_waits_for_input','等待原方输入'],['provider_waits_for_auth','等待原方授权'],
 ['FAILED','执行失败'],['provider_done_review_required','执行结束'],['COMPLETED','执行结束'],
 ['paused','流程已暂停'],['running','原方报告执行中'],['RUNNING','原方报告执行中'],
 ['succeeded','执行结束'],['failed','执行失败'],['revoked','原方已撤销']
]);
const connections=new Map([['current','本轮已查'],['checking','查询中'],['withheld','未授权查看'],
 ['unconfirmed','本轮未查到'],['unavailable','本轮未查到'],['conflict','状态有冲突'],['not_checked','尚未查询']]);
const next=new Map([['native_input','回原方核对待办'],['native_auth','回原方单独授权'],
 ['inspect_native_pause','回原方查看暂停原因'],['artifact_review','独立核验产物']]);
const delivery=new Map([['STORED_BY_RELAY','中继已存'],['RECEIVED_BY_NODE','接收节点确认']]);
export function pauseCards(records){
 return records.flatMap(r=>{
  if(!Object.hasOwn(sources,r.source))return [];
  const s=sources[r.source],connected=r.connection==='current',withheld=r.connection==='withheld';
  const execution=withheld?'未展示':r.executor==='interrupted'?'执行中断':states.get(r.execution)??'未确认';
  const instruction=connected?(next.get(r.next)??'—'):'—';
  const connection=connections.get(r.connection)??'本轮未确认';
  return [{source:s.title,work:s.work,connection,execution,delivery:withheld?'—':(delivery.get(r.delivery)??'—'),instruction,
   stale:!connected&&!withheld&&states.has(r.execution),withheld}];
 });
}
export function channelSummary(cards) {
 return cards.map(c=>c.withheld?c.source+'｜未授权查看':
  c.source+'｜'+(c.stale?'上次：':'')+c.execution+'｜'+c.connection+
   (c.instruction!=='—'?'｜'+c.instruction:'')).join('\n');
}
