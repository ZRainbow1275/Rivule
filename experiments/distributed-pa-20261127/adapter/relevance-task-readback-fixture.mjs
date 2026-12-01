// Offline rehearsal of scoped SDK metadata readback. No SDK, keys, network or writes.
const ids=['owner','seat','task','attempt','project','agent','remoteTask'];
const scopeKeys=[...ids,'region','epoch','phase','keyClass'];
const exact=(o,keys)=>o!==null&&typeof o==='object'&&
 [Object.prototype,null].includes(Object.getPrototypeOf(o))&&Reflect.ownKeys(o).length===keys.length&&
 keys.every(k=>{const d=Object.getOwnPropertyDescriptor(o,k);return d?.enumerable&&Object.hasOwn(d,'value');});
const id=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(x);
const states=Object.freeze({
 'not-started':'not_submitted',idle:'awaiting_input',paused:'provider_paused',
 queued:'queued',running:'running',action:'check_provider_for_action',
 completed:'provider_done_review_required',cancelled:'provider_cancelled',error:'provider_error'
});
const result=state=>Object.freeze({state});
const allowed=(s,owner,seat,task)=>exact(s,scopeKeys)&&ids.every(k=>id(s[k]))&&
 s.owner===owner&&s.seat===seat&&s.task===task&&
 Number.isSafeInteger(s.epoch)&&s.epoch>=1&&['US','EU','AU'].includes(s.region)&&
 s.phase==='synthetic_isolated_project'&&s.keyClass==='synthetic_server_project';
export function makeRelevanceTaskReadbackFixture({enabled=false,resolveScope,readPinnedMetadata}={}){
 if(enabled!==true)return Object.freeze({inspect:async()=>result('disabled')});
 if(typeof resolveScope!=='function'||typeof readPinnedMetadata!=='function')
  throw new TypeError('Synthetic host readers required');
 return Object.freeze({async inspect(owner,seat,task){
  if(![owner,seat,task].every(id))return result('not_visible');
  try{
   const grant=await resolveScope(owner,seat,task);
   if(!allowed(grant,owner,seat,task))return result('not_visible');
   const frozen=Object.freeze(Object.fromEntries(scopeKeys.map(k=>[k,grant[k]])));
   // A trusted host would resolve the project-bound client; it does not perform fallback discovery.
   const row=await readPinnedMetadata(Object.freeze({
    region:frozen.region,project:frozen.project,agent:frozen.agent,remoteTask:frozen.remoteTask
   }));
   const current=await resolveScope(owner,seat,task);
   if(!allowed(current,owner,seat,task)||scopeKeys.some(k=>current[k]!==frozen[k]))return result('not_visible');
   if(!exact(row,['source','region','project','agent','remoteTask','status'])||
    row.source!=='synthetic_sdk_exact_task_metadata'||
    ['region','project','agent','remoteTask'].some(k=>row[k]!==frozen[k])||
    typeof row.status!=='string'||!Object.hasOwn(states,row.status))return result('not_verified');
   return result(states[row.status]);
  }catch{return result('not_visible');}
 }});
}
