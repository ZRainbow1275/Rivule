// Offline readback projection. No sender, HTTP client, credentials, or polling timer.
const fields=['instance','peer','task','context','region','epoch'];
const fixture=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,40}$/.test(x);
function own(o,k){
 if(!o||typeof o!=='object'||![null,Object.prototype].includes(Object.getPrototypeOf(o)))return undefined;
 return Object.getOwnPropertyDescriptor(o,k)?.value;
}
const native=new Map([
 ['TASK_STATE_SUBMITTED','queued'],
 ['TASK_STATE_WORKING','running_record_only'],
 ['TASK_STATE_COMPLETED','provider_done_review_required'],
 ['TASK_STATE_FAILED','provider_failed'],
 ['TASK_STATE_CANCELED','provider_cancelled'],
 ['TASK_STATE_REJECTED','provider_rejected'],
]);
const terminal=new Set([...native.values()].slice(2));
const same=(a,b)=>fields.every(k=>own(a,k)===own(b,k));
const asBinding=o=>{
 const x=Object.fromEntries(fields.map(k=>[k,own(o,k)]));
 if(!fields.slice(0,-1).every(k=>fixture(x[k]))||!Number.isSafeInteger(x.epoch)||x.epoch<1)throw TypeError('invalid fixture binding');
 return Object.freeze(x);
};
const instant=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v?Date.parse(v):null;
// In the durable board composition, the adapter authenticates each response
// separately. Its transaction owns lifecycle ordering, not a provider wall clock.
export function openRetainedTaskFixture(b,{observeOnly=false}={}){
 const bind=asBinding(b);
 let issued=0,pending=null,record=null,connection='not_checked';
 const view=()=>Object.freeze({
  connection, lastProviderState:record?.state??null,
  lastRecordAt:record?.at??null,
  verifyDeliverable:record?.state==='provider_done_review_required',
  canResend:false,canCancel:false
 });
 const end=c=>{connection=c;return view();};
 return Object.freeze({
  issue(){
   pending=Object.freeze({binding:bind,requestId:'fixture-openclaw-read-'+(++issued)});
   connection='checking';
   return pending;
  },
  accept(ticket,expectedBinding,raw,transport=200){
   if(!pending||ticket!==pending||!same(bind,expectedBinding))return view();
   pending=null;
   if(transport===401||transport===403){record=null;return end('authorization_required');}
   if(transport!==200||own(raw,'jsonrpc')!=='2.0'||own(raw,'id')!==ticket.requestId)return end('unverified');
   const e=own(raw,'error');
   if(e!==undefined){
    if(Object.hasOwn(raw,'result'))return end('unverified');
    const code=own(e,'code');
    if(code===-32001)return end('original_task_unavailable');
    if(code===-32000)return end('provider_busy_or_unavailable');
    return end('unverified');
   }
   // GetTask returns result directly; SendMessage wraps task in result.task.
   const r=own(raw,'result'),status=own(r,'status');
   if(own(r,'id')!==bind.task||own(r,'contextId')!==bind.context)return end('unverified');
   const state=native.get(own(status,'state')),at=own(status,'timestamp'),clock=instant(at);
   if(!state||clock===null)return end('unverified');
   if(!observeOnly&&record&&(clock<record.clock||clock===record.clock&&state!==record.state||
      terminal.has(record.state)&&state!==record.state||record.state==='running_record_only'&&state==='queued'))
    return end('conflicting_or_stale_record');
   // Documented wire may include artifact bodies and status.message even when
   // historyLength is zero. This fixture does not read or keep these values.
   record=Object.freeze({state,at,clock});
   return end('original_task_read');
  },
  revoke(){pending=null;record=null;return end('authorization_required');},
  view
 });
}
