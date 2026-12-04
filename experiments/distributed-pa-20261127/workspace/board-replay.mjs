import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { viewBoardWithArtifact } from './board-artifact-readback.mjs';
import { openStatusFence } from './status-channel-fence.mjs';
import { openDurableProviderStageProjection as connect } from './provider-stage-readback.mjs';

const qq = {lane:'fixture-qq',owner:'fixture-owner',work:'fixture-work-a',epoch:1,region:'domestic',destRegion:'domestic',label:'research',channel:'qq',room:'fixture-qq-room',scope:'fixture-qq-scope',grant:1};
const dc = {...qq,lane:'fixture-dc',work:'fixture-work-b',region:'intl',destRegion:'intl',label:'review',channel:'discord',room:'fixture-dc-room',scope:'fixture-dc-scope'};
const ds = {node:'fixture-src-node',peer:'fixture-peer-node',delegation:'fixture-same-original',route:'RELAY',region:'domestic',epoch:1};
const oa = {instance:'fixture-claw',peer:'fixture-peer',task:'fixture-task',context:'fixture-context',region:'fixture-intl',epoch:1};

const project='fixture-example-project';
const workspaceEvidence={
 bindings:[{...qq,project,session:'fixture-qq-child'},{...dc,project,session:'fixture-dc-child'}],
 observations:[
  {project,region:'fixture-domestic',session:'fixture-qq-root',kind:'root',workspace:'fixture-qq-files',verified:true},
  {project,region:'fixture-domestic',session:'fixture-qq-child',kind:'shared',workspace:'fixture-qq-files',parent:'fixture-qq-root',verified:true},
  {project,region:'fixture-intl',session:'fixture-dc-root',kind:'root',workspace:'fixture-dc-files',verified:true},
  {project,region:'fixture-intl',session:'fixture-dc-child',kind:'fork',workspace:'fixture-dc-branch',parent:'fixture-dc-root',checkpoint:'fixture-saved',checkpointWorkspace:'fixture-dc-files',verified:true}
 ],
 checkpoints:[{project,region:'fixture-intl',checkpoint:'fixture-saved',workspace:'fixture-dc-files',state:'saved'}]
};
// The lab's independent reads hash known synthetic bytes. No completed status
// from either adapter is accepted as a substitute for an artifact read.
const artifactPin=(target,session,workspace,checkpoint,bytes)=>({
 ...target,project,session,workspace,checkpoint,outputRevision:1,digest:createHash('sha256').update(bytes).digest('hex')
});
const qqBytes=Buffer.from('example research draft'); const dcBytes=Buffer.from('example review bundle');
const qqArtifact=artifactPin(qq,'fixture-qq-child','fixture-qq-files','fixture-qq-output',qqBytes);
const dcArtifact=artifactPin(dc,'fixture-dc-child','fixture-dc-branch','fixture-dc-output',dcBytes);
function witness(pin,stored,seen){
 const digest=createHash('sha256').update(stored).digest('hex');
 return {...pin,digest,seen,state:'verified_bytes',matchedBytes:digest===pin.digest,checkpointCommitted:true};
}
export function collectReplay() {
 const writer = new DatabaseSync(':memory:');
 try {
  const f = openStatusFence(writer);
  const d = connect(f,qq,'dsh',ds), a = connect(f,dc,'openclaw',oa);
  const check = (actual,expected) => { if(actual !== expected) throw Error('replay step failed: '+expected); };
  const history = [];
  const add = (label,now) => {
   const snapshot = viewBoardWithArtifact(f,[{...qq,project},{...dc,project}],now,{
    ...workspaceEvidence,manifests:[qqArtifact,dcArtifact],artifactReads:[
     witness(qqArtifact,qqBytes,100),
     ...(now>=101?[witness(dcArtifact,dcBytes,101)]:[])
    ]
   });
   check(snapshot.status,'snapshot');
   history.push({label, cards:snapshot.cards});
  };
  check(f.register(qq),'registered'); check(f.register(dc),'registered');
  const running = {transport:200,provenNode:ds.node,body:{found:true,direction:'OUTGOING',peerNodeId:ds.peer,delegationId:ds.delegation,status:'RUNNING',deliveryStatus:'RECEIVED_BY_NODE',revision:2}};
  const completed = q => ({transport:200,binding:oa,body:{jsonrpc:'2.0',id:q.native.requestId,result:{id:oa.task,contextId:oa.context,status:{state:'TASK_STATE_COMPLETED',timestamp:new Date(100*1000).toISOString()}}}});
  check(d.accept(d.issue(100),running,100),'stored');
  const initial = a.issue(100); check(a.accept(initial,completed(initial),100),'stored');
  const prepared = f.claim(qq,100), released = f.claim(dc,100);
  check(f.take(dc,released.ticket,100).status,'offline_handoff');
  add('已核对原单',100);
  const absent = a.issue(101);
  check(a.accept(absent,{transport:200,binding:oa,body:{jsonrpc:'2.0',id:absent.native.requestId,error:{code:-32001}}},101),'held_without_source');
  add('Discord 原单暂时查不到',101);
  check(a.accept(a.issue(102),{transport:403,binding:oa},102),'held_without_source');
  add('Discord 原单明确拒绝访问',102);
  check(d.accept(d.issue(103),running,103),'stored');
  check(f.take(qq,prepared.ticket,103).status,'not_authorized');
  check(f.settle(dc,released.ticket,'delivered'),'delivered');
  add('QQ 获取新证据，Discord 原回执已对账',103);
  return history;
 } finally {writer.close();}
}

const status = new Map([
 ['source_unconfirmed','当前未核实'],['source_authorization_required','原单读取需要授权'],
 ['checking_source','核对原单中'],['needs_fresh_read','需要重新核对']
]);
const stage = new Map([
 ['running_record_only','最近记录为执行中'],['provider_done_review_required','执行结束 · 待验收']
]);
const receipt = new Map([['prepared','尚未交给发送方'],['awaiting_receipt','等待原回执']]);
const workspaceLabels = new Map([
 ['project_workspace','项目工作区'],['shared_workspace','共用工作区'],['from_checkpoint','从存档创建分支']
]);
const artifactLabels = new Map([['artifact_verified','产物已核对'],['artifact_unconfirmed','产物待核对']]);
const esc = s => s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function tile(card,channel,splitReview=false) {
 const isHidden = card.status === 'not_authorized';
 const blocked = card.status === 'source_authorization_required';
 const current=card.status==='observed'?((splitReview||card.review)&&card.stage==='provider_done_review_required'?'执行结束':stage.get(card.stage)):status.get(card.status);
 const label = ['研究','复核'].includes(card.label) ? card.label : '';
 const source=card.workspaceLineage;
 const workspace = !isHidden&&!blocked&&(source?.status==='verified'?workspaceLabels.get(source.relation):
  source?.status==='lineage_unconfirmed'?'来源待核对':null);
 const artifact = !blocked&&workspace?artifactLabels.get(card.artifact?.status):null;
 const review=!blocked&&artifact&&['review_available','accepted','changes_requested'].includes(card.review?.status)?card.review.text:null;
 const previous = !blocked && card.status !== 'observed' && stage.get(card.previous?.stage);
 return `<article class="card" aria-label="${channel}">
 <h3>${channel}${isHidden||!label?'':' · '+label}</h3>${
 isHidden?'<p>无权限查看</p>':`<dl><dt>原单状态</dt><dd>${current??'当前未核实'}</dd>
 ${previous?`<dt>上次核对</dt><dd class="previous">${previous}</dd>`:''}
 ${workspace?`<dt>工作区来源</dt><dd>${workspace}</dd>`:''}
 ${artifact?`<dt>产物</dt><dd>${artifact}</dd>`:''}
 ${review?`<dt>验收</dt><dd class="review">${esc(review)}</dd>`:''}
 <dt>通知</dt><dd>${receipt.get(card.receipt)??'无待处理回执'}</dd></dl>`}
 </article>`;
}
export function renderReplay(history=collectReplay(),options={}) {
 const rows = history.map(({label,cards},i)=>`<details${i===0?' open':''}><summary><span class="step">${i+1}</span><span>${esc(label)}</span></summary>
 <div class="grid">${tile(cards[0],'QQ',options.splitReview)}${tile(cards[1],'Discord',options.splitReview)}</div>
 </details>`).join('\n');
 return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
 <title>Rivule · ${esc(options.title??'双渠道状态回放')}</title><style>
 :root{color-scheme:dark;--surface:#15222c;--line:#314754;--text:#ecf4f7;--muted:#b7cbd5;--accent:#9adbd2}
 *{box-sizing:border-box}body{margin:0;background:#0d181f;color:var(--text);font:16px/1.55 system-ui,sans-serif}
 main{max-width:58rem;margin:auto;padding:clamp(1rem,4vw,3rem)}header{margin-bottom:1.5rem}
 .eyebrow{color:var(--accent);font-weight:700}h1{font-size:clamp(1.45rem,5vw,2.45rem);margin:.25rem 0}p{margin:.3rem 0;color:var(--muted)}
 details{margin:.65rem 0;border:1px solid var(--line);border-radius:.8rem;background:var(--surface)}
 summary{padding:.75rem;cursor:pointer;font-weight:650}summary:focus-visible{outline:.16rem solid var(--accent);outline-offset:.18rem;border-radius:.7rem}
 .step{display:inline-block;margin:0 .6rem 0 .3rem;color:var(--accent)}
 .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.65rem;padding:0 .65rem .65rem}
 .card{min-width:0;background:#101d25;border:1px solid var(--line);padding:.7rem;border-radius:.6rem}
 h3{margin:0;color:var(--accent);font-size:1rem}dl{margin:.55rem 0 0;display:grid;gap:.2rem}
 dt{color:var(--muted);font-size:.85rem}dd{margin:0 0 .25rem;overflow-wrap:anywhere}.previous{color:var(--muted)}
 @media(max-width:520px){.grid{grid-template-columns:1fr}}
 </style></head><body><main><header><div class="eyebrow">Rivule / 离线实验</div>
 <h1>${esc(options.title??'双渠道状态回放')}</h1><p>${esc(options.intro??'展开步骤，分别查看原单状态、工作区来源、产物和通知回执。')}</p></header>${rows}</main></body></html>`;
}
