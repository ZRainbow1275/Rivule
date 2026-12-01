// Rivule lab representation, not a Nod API or an adapter that executes work.
const record=(value,fields)=>value!==null&&typeof value==='object'&&
 [Object.prototype,null].includes(Object.getPrototypeOf(value))&&
 Reflect.ownKeys(value).length===fields.length&&fields.every(k=>{
  const d=Object.getOwnPropertyDescriptor(value,k);
  return d!==undefined&&Object.hasOwn(d,'value')&&d.enumerable;
 });
const id=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const gen=x=>Number.isSafeInteger(x)&&x>=0;
const keys=['owner','task','instance','grantEpoch','attempt','localTask','session'];
const binding=[...keys,'active'];
const turnFields=['id','session','phase'];
const taskFields=['source','localTask','session','ownerRevision','deliveredRevision','status','lastTurn','waiting','result'];
const statuses=['open','done','stopped'];
const phases=['running','succeeded','waiting','interrupted'];
const view=state=>Object.freeze({state});
const fresh=(b,owner,task)=>record(b,binding)&&b.active===true&&keys.every(k=>id(b[k]))&&b.owner===owner&&b.task===task;
export function makeNodTaskSessionFixture({enabled=false,resolveBinding,readLedger}={}){
 if(enabled!==true)return Object.freeze({inspect:()=>view('disabled')});
 if(typeof resolveBinding!=='function'||typeof readLedger!=='function')throw TypeError('Missing synthetic host readers');
 return Object.freeze({inspect(owner,task){
  if(!id(owner)||!id(task))return view('scope_unavailable');
  try{
   const b=resolveBinding(owner,task);
   if(!fresh(b,owner,task))return view('scope_unavailable');
   const frozen=Object.freeze(Object.fromEntries(keys.map(k=>[k,b[k]])));
   const row=readLedger(frozen);
   const after=resolveBinding(owner,task);
   if(!fresh(after,owner,task)||keys.some(k=>after[k]!==frozen[k]))return view('binding_changed');
   if(!record(row,taskFields)||row.source!=='synthetic-local-task-ledger'||
    row.localTask!==frozen.localTask||row.session!==frozen.session||!statuses.includes(row.status)||
    !gen(row.ownerRevision)||!gen(row.deliveredRevision)||row.deliveredRevision>row.ownerRevision)
    return view('original_task_unproven');
   if(!record(row.lastTurn,turnFields)||row.lastTurn.session!==frozen.session||
    !id(row.lastTurn.id)||!phases.includes(row.lastTurn.phase))return view('original_task_unproven');
   // Stop closes local work; does not imply an already-started outside action never ran.
   if(row.status==='stopped')return view('stopped_external_effect_unknown');
   if(row.ownerRevision!==row.deliveredRevision)return view('owner_update_queued');
   if(row.waiting!==null){
    const w=row.waiting;
    if(!record(w,['kind','turn','ownerRevision'])||!id(w.turn)||!gen(w.ownerRevision)||
     !['decision','approval'].includes(w.kind))return view('original_task_unproven');
    if(w.turn!==row.lastTurn.id||w.ownerRevision!==row.ownerRevision)return view('superseded_wait');
    if(row.status!=='open'||row.lastTurn.phase!=='waiting')return view('original_task_unproven');
    return view(w.kind==='approval'?'owner_approval_in_native_session':'owner_decision_in_native_session');
   }
   if(row.lastTurn.phase==='waiting')return view('wait_not_proven');
   if(row.status==='open')return view(row.lastTurn.phase==='succeeded'?'turn_succeeded_task_still_open':'task_still_open');
   const p=row.result;
   if(row.lastTurn.phase!=='succeeded'||!record(p,['digest','ownerRevision','turn'])||!digest(p.digest)||
    p.ownerRevision!==row.ownerRevision||p.turn!==row.lastTurn.id)return view('completion_not_proven');
   return view('original_result_pending_rivule_review');
  }catch{return view('local_ledger_unavailable');}
 }});
}
