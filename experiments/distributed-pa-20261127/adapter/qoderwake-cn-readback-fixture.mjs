// Synthetic offline readback, not an implementation of the Qoder API or a sender.
const fields=['owner','seat','task','attempt','epoch','region','account','automation','conversation','dispatchWitness'];
const proofFields=[...fields,'runId','waker','authority'];
const readFields=['runId','waker','source','status'];
const validEpoch=n=>Number.isSafeInteger(n)&&n>=1;
const id=v=>typeof v==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,39}$/.test(v);
function exact(o,keys){
 if(!o||![null,Object.prototype].includes(Object.getPrototypeOf(o))||Reflect.ownKeys(o).length!==keys.length)return null;
 const value={};for(const k of keys){const p=Object.getOwnPropertyDescriptor(o,k);if(!p?.enumerable||!Object.hasOwn(p,'value'))return null;value[k]=p.value;}
 return Object.freeze(value);
}
const state=s=>Object.freeze({state:s});
const same=(a,b,keys)=>!!a&&!!b&&keys.every(k=>a[k]===b[k]);
const states=new Map([['queued','provider_queued'],['dispatching','provider_queued'],['running','provider_running'],['success','provider_done_artifact_required'],['failed','provider_failed'],['cancelled','provider_cancelled'],['timeout','provider_timeout']]);
export function createQoderWakeCnReadback({enabled=false,bindingFor,originalWitness,readRun}={}){
 if(enabled!==true)return Object.freeze({inspect:async()=>state('disabled')});
 if([bindingFor,originalWitness,readRun].some(x=>typeof x!=='function'))throw TypeError('Explicit synthetic ports required');
 const held=new Set();
 const visible=async(owner,seat,task)=>{
  const x=exact(await bindingFor(owner,seat,task),fields);
  return x&&x.owner===owner&&x.seat===seat&&x.task===task&&x.region==='cn-fixture'&&validEpoch(x.epoch)
   &&fields.filter(k=>!['epoch','region'].includes(k)).every(k=>id(x[k]))?x:null;
 };
 const proof=async b=>{
  const x=exact(await originalWitness(b),proofFields);
  return same(x,b,fields)&&x.authority==='fixture-verified-invoke-to-run'&&id(x.runId)&&id(x.waker)?x:null;
 };
 return Object.freeze({async inspect(owner,seat,task){
  if(![owner,seat,task].every(id))return state('unavailable');
  let k;
  try{
   const b=await visible(owner,seat,task);if(!b)return state('unavailable');
   const key=JSON.stringify(fields.map(f=>b[f]));if(held.has(key))return state('lookup_in_progress');
   held.add(key);k=key;
   // A dispatch acknowledgement, a conversation identifier and a newest row
   // never constitute the missing invoke-to-exact-run correlation.
   const p=await proof(b);if(!p)return state('original_run_unmapped_keep_dispatch');
   if(!same(await visible(owner,seat,task),b,fields))return state('unavailable');
   const row=exact(await readRun(Object.freeze({runId:p.runId,waker:p.waker,automation:b.automation,account:b.account,region:b.region})),readFields);
   if(!same(await visible(owner,seat,task),b,fields)||!same(await proof(b),p,proofFields))return state('unavailable');
   if(!row||row.runId!==p.runId||row.waker!==p.waker||row.source!=='api')return state('original_run_unavailable_keep_dispatch');
   return state(states.get(row.status)??'original_run_unavailable_keep_dispatch');
  }catch{return state('unavailable')}finally{if(k)held.delete(k)}
 }});
}

const receiptFields=['notification','channel','actor','actualDelivery'];
// Pure offline projection of already received confirmations. No queue or send.
// Actor label is a fixed app label chosen by the verified execution route here.
export function projectQoderWakeCnNotification({notification,connection,receipts}){
 if(!id(notification)||!Array.isArray(receipts)||receipts.length>8)throw TypeError('Invalid synthetic notification fixture');
 const out={};
 for(const channel of ['qq','discord']){
  const received=receipts.map(r=>exact(r,receiptFields)).some(r=>r?.notification===notification&&r.channel===channel&&r.actor==='qoderwake-cn'&&r.actualDelivery===true);
  out[channel]=Object.freeze({connected:connection?.[channel]===true,received,
   firstLine:'来源：QoderWake CN',body:'任务状态已更新'});
 }
 return Object.freeze(out);
}
