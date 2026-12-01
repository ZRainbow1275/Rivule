// Synthetic only. No URL, token, network transport, dispatch, approval or cancellation.
const ids=['owner','seat','task','attempt','instanceRef','endpointRef','accountRef','principal','agent','context','remoteTask'];
const keys=[...ids,'epoch','region','contract','version','authorizationEnforced','tenantMode','scopes','grant'];
const field=(o,k)=>{
 if(!o||![Object.prototype,null].includes(Object.getPrototypeOf(o)))return undefined;
 const p=Object.getOwnPropertyDescriptor(o,k);
 return p?.enumerable&&Object.hasOwn(p,'value')?p.value:undefined;
};
const id=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9._:-]{0,95}$/i.test(x);
const alias=x=>typeof x==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,36}$/.test(x);
const status=state=>Object.freeze({state});
const notVisible=()=>status('not_visible');
const states=new Map([
 ['TASK_STATE_SUBMITTED','queued'],
 ['TASK_STATE_WORKING','running'],
 ['TASK_STATE_INPUT_REQUIRED','provider_waits_for_input'],
 ['TASK_STATE_AUTH_REQUIRED','provider_waits_for_auth'],
 ['TASK_STATE_COMPLETED','provider_done_review_required'],
 ['TASK_STATE_CANCELED','provider_cancelled'],
 ['TASK_STATE_FAILED','provider_failed'],
 ['TASK_STATE_REJECTED','provider_rejected']
]);
function binding(raw,owner,seat,task){
 if(!raw||Reflect.ownKeys(raw).length!==keys.length)return null;
 const x=Object.fromEntries(keys.map(k=>[k,field(raw,k)]));
 if(!ids.every(k=>id(x[k]))||x.owner!==owner||x.seat!==seat||x.task!==task||
    !['instanceRef','endpointRef','accountRef','agent'].every(k=>alias(x[k]))||
    !/^sa:fixture-[a-z0-9][a-z0-9-]{0,35}$/.test(x.principal)||
    !Number.isSafeInteger(x.epoch)||x.epoch<1||!['cn-fixture','intl-fixture'].includes(x.region)||
    x.tenantMode!=='fixture-single-tenant'||x.contract!=='a2a-jsonrpc-1.0.1'||x.version!=='3.2.1'||x.authorizationEnforced!==true||
    x.grant!=='synthetic_original_task_metadata')return null;
 const s=x.scopes;
 // An exact component read grant, not a default PAT, broad namespace or admin.
 if(!Array.isArray(s)||Object.getPrototypeOf(s)!==Array.prototype||
    Reflect.ownKeys(s).length!==2||Object.getOwnPropertyDescriptor(s,'0')?.value!=='agents:'+x.agent+':read')
  return null;
 x.scopes='agents:'+x.agent+':read';
 return Object.freeze(x);
}
function project(raw,b,n){
 if(field(raw,'jsonrpc')!=='2.0'||field(raw,'id')!==n||Object.hasOwn(raw,'error'))return notVisible();
 const t=field(raw,'result'),s=field(t,'status');
 if(field(t,'id')!==b.remoteTask||field(t,'contextId')!==b.context)return notVisible();
 // historyLength=0 limits history, not status.message/artifacts. Do not inspect,
 // stringify, log, forward, or act on any provider payload outside these fields.
 return status(states.get(field(s,'state'))??'not_verified');
}
export function makeAgnoA2aReadbackFixture({enabled=false,resolveBinding,invokeSynthetic}={}){
 if(enabled!==true)return Object.freeze({inspect:async()=>status('disabled')});
 if(typeof resolveBinding!=='function'||typeof invokeSynthetic!=='function')throw TypeError('Synthetic host functions required');
 const active=new Set();let seq=0;
 return Object.freeze({async inspect(owner,seat,task){
  if(![owner,seat,task].every(id))return notVisible();
  let key;
  try {
   const b=binding(await resolveBinding(owner,seat,task),owner,seat,task);
   if(!b)return notVisible();
   const k=JSON.stringify([b.owner,b.seat,b.task,b.attempt,b.epoch]);
   if(active.has(k))return status('lookup_in_progress');
   active.add(k);key=k;
   const requestId='rv-agno-read-'+(++seq);
   const params=Object.freeze({id:b.remoteTask,historyLength:0});
   const request=Object.freeze({jsonrpc:'2.0',id:requestId,method:'GetTask',params});
   // Injected host receives the pinned synthetic caller and context. No
   // contextId is added to the standard 1.0.1 GetTask params above.
   const raw=await invokeSynthetic(Object.freeze({
    source:'synthetic_a2a_get_task',version:b.version,region:b.region,instanceRef:b.instanceRef,
    endpointRef:b.endpointRef,accountRef:b.accountRef,principal:b.principal,agent:b.agent,
    expectedContext:b.context,scope:b.scopes,request
   }));
   const now=binding(await resolveBinding(owner,seat,task),owner,seat,task);
   if(!now||keys.some(k=>b[k]!==now[k]))return notVisible();
   return project(raw,b,requestId);
  }catch{return notVisible();}finally{if(key)active.delete(key);}
 }});
}
