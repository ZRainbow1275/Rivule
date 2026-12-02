// Offline projection only. No transport, polling, send, resume, confirmation or artifact fetch.
const profileKeys=['owner','seat','task','attempt','region','epoch','agent','main','originMessage'];
const proofKeys=[...profileKeys,'target','correlation','observedAt'];
const cueId=s=>typeof s==='string'&&/^fixture-[a-z0-9][a-z0-9-]{1,30}$/.test(s);
const stamp=n=>Number.isSafeInteger(n)&&n>=0;
const view=state=>Object.freeze({state});
const no=()=>view('not_verified');
function copy(o,fields,exact=false){
 if(!o||typeof o!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(o))||
    exact&&Reflect.ownKeys(o).length!==fields.length)return null;
 const r=Object.create(null);
 for(const x of fields){const d=Object.getOwnPropertyDescriptor(o,x);if(!d?.enumerable||!Object.hasOwn(d,'value'))return null;r[x]=d.value;}
 return Object.freeze(r);
}
function get(o,k){
 const d=o&&(Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null)&&Object.getOwnPropertyDescriptor(o,k);
 return d?.enumerable&&Object.hasOwn(d,'value')?d.value:undefined;
}
const keysEqual=(a,b)=>profileKeys.every(k=>a[k]===b[k]);
export function createCueQuiescenceFixture({enabled=false,clock,verifyCorrelation}={}){
 if(enabled!==true)return Object.freeze({classify:()=>view('disabled')});
 if(typeof clock!=='function'||typeof verifyCorrelation!=='function')throw TypeError('trusted synthetic correlation host required');
 return Object.freeze({classify(binding,proof,originDelivery,metadata){
  const b=copy(binding,profileKeys,true),p=copy(proof,proofKeys,true);
  const original=copy(originDelivery,['state','messageId'],true);
  if(!b||!p||!keysEqual(b,p)||!profileKeys.filter(k=>!['epoch','region'].includes(k)).every(k=>cueId(b[k]))||
     !['fixture-cn','fixture-intl'].includes(b.region)||!Number.isSafeInteger(b.epoch)||b.epoch<1||
     !cueId(p.target)||!stamp(p.observedAt)||!['main-only','exact-child'].includes(p.correlation)||
     (p.correlation==='main-only')!==(p.target===b.main))return no();
  if(!original||original.state!=='observed_delivery'||original.messageId!==b.originMessage)return view('original_delivery_unverified');
  const t=clock();if(!stamp(t)||p.observedAt>t||t-p.observedAt>120_000)return no();
  const descriptor=get(metadata,'task');
  const task=copy(descriptor,['id','status','task_type']);
  if(get(metadata,'ok')!==true||!task||task.id!==p.target)return no();
  if(p.correlation==='exact-child'&&task.task_type!=='agent_subtask')return no();
  if(p.correlation==='main-only'&&task.task_type==='agent_subtask')return no();
  const bg=get(descriptor,'has_running_background_jobs');
  const evidence=Object.freeze({...task,background:typeof bg==='boolean'?bg:null});
  try{if(verifyCorrelation(p,evidence,original)!==true)return no();}catch{return no();}
  if(task.status==='running')return view('provider_running');
  if(task.status==='waiting')return view('provider_waiting_no_action');
  if(task.status==='error')return view(p.correlation==='exact-child'?'provider_error_exact_child':'main_status_only');
  if(task.status!=='stopped')return no();
  if(bg===true)return view('provider_background_work_running');
  if(bg!==false)return view('provider_background_state_unverified');
  // Even exact quiescence belongs on the status side of the gate. It is not
  // successful execution, file authenticity or permission to open a report.
  return view(p.correlation==='exact-child'?'exact_child_stopped_needs_review':'main_stopped_attempt_not_closed');
 }});
}
