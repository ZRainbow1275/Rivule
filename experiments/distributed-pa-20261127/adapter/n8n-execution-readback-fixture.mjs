// Offline contract rehearsal. No URL, API key, SDK, provider transport, or workflow writes.
const fields=['owner','seat','task','attempt','epoch','region','instance','profile','workflowId','executionId'];
const scopeFields=['instance','profile','region','workflowId','epoch'];
const admissionFields=[...scopeFields,'source','keyClass','version','scopes','projectRoleRead','workflowAllowed'];
const status=state=>Object.freeze({state});
const hidden=()=>status('not_visible');
const token=v=>typeof v==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,40}$/.test(v);
const numberId=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v);
const own=(o,k)=>Object.getOwnPropertyDescriptor(o,k);
const plain=o=>o!==null&&typeof o==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(o));
const value=(o,k)=>{const d=plain(o)?own(o,k):undefined;return d?.enumerable&&Object.hasOwn(d,'value')?d.value:undefined};
const exact=(raw,keys)=>{
 if(!plain(raw)||Reflect.ownKeys(raw).length!==keys.length)return null;
 if(!keys.every(k=>{const d=own(raw,k);return d?.enumerable&&Object.hasOwn(d,'value')}))return null;
 return Object.freeze(Object.fromEntries(keys.map(k=>[k,own(raw,k).value])));
};
const eq=(a,b,keys)=>keys.every(k=>a[k]===b[k]);
const anyPayload=['data','workflowData','customData','annotation'];
const states=new Map([
 ['new','provider_queued'],['running','provider_running'],['waiting','provider_waiting_do_not_resume'],
 ['success','provider_done_artifact_required'],['error','provider_failed'],['crashed','provider_crashed'],['canceled','provider_cancelled']
]);
function versionSupported(v){
 if(typeof v!=='string'||!/^2\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(v))return false;
 return +v.split('.')[1]>=14; // Conservative Rivule fixture line, not a product compatibility assertion.
}
function bind(raw,owner,seat,task) {
 const b=exact(raw,fields);
 if(!b||b.owner!==owner||b.seat!==seat||b.task!==task||
   !['owner','seat','task','attempt','instance','profile','workflowId'].every(k=>token(b[k]))||
   !Number.isSafeInteger(b.epoch)||b.epoch<1||!numberId(b.executionId)||
   !['cn-fixture','intl-fixture'].includes(b.region))return null;
 return b;
}
function cap(raw,scope){
 const p=exact(raw,admissionFields);
 if(!p||!eq(p,scope,scopeFields)||p.source!=='synthetic_host_scope_check')return null;
 const a=p.scopes;
 const single=Array.isArray(a)&&Object.getPrototypeOf(a)===Array.prototype&&
  Reflect.ownKeys(a).length===2&&own(a,'0')?.enumerable&&own(a,'0')?.value==='execution:read';
 if(!single||p.keyClass!=='scoped_api_key'||!versionSupported(p.version)||
   p.projectRoleRead!==true||p.workflowAllowed!==true)return null;
 return p.version;
}
export function makeN8nExecutionReadbackFixture({enabled=false,resolveBinding,verifyCapability,invokeSynthetic}={}){
 if(enabled!==true)return Object.freeze({inspect:async()=>status('disabled')});
 if([resolveBinding,verifyCapability,invokeSynthetic].some(x=>typeof x!=='function'))throw TypeError('Synthetic host functions required');
 const inflight=new Set();
 return Object.freeze({async inspect(owner,seat,task){
  if(![owner,seat,task].every(token))return hidden();
  let key;
  try{
   const load=async()=>bind(await resolveBinding(owner,seat,task),owner,seat,task);
   const b=await load();if(!b)return hidden();
   const k=JSON.stringify([owner,seat,task,b.attempt,b.epoch]);
   if(inflight.has(k))return status('lookup_in_progress');
   inflight.add(k);key=k;
   const queryScope=Object.freeze({instance:b.instance,profile:b.profile,region:b.region,workflowId:b.workflowId,epoch:b.epoch});
   const capability=async()=>cap(await verifyCapability(queryScope),queryScope);
   const v=await capability();
   if(!v)return status('scope_not_verified');
   const before=await load();if(!before||!eq(b,before,fields))return hidden();
   const request=Object.freeze({method:'GET',path:'/api/v1/executions/'+b.executionId,
    query:Object.freeze({includeData:false}),redirect:'reject'});
   const raw=await invokeSynthetic(Object.freeze({
    source:'synthetic_n8n_execution_metadata',...queryScope,version:v,request
   }));
   if(await capability()!==v)return hidden();
   const after=await load();if(!after||!eq(b,after,fields))return hidden();
   const code=value(raw,'statusCode');
   if(code===429)return status('provider_rate_limited');
   if(code!==200)return code===401||code===403||code===404?hidden():status('not_verified');
   const body=value(raw,'body');
   if(!plain(body)||value(body,'id')!==b.executionId||value(body,'workflowId')!==b.workflowId)return hidden();
   // Unexpected provider output never goes to the board, even if absent or redacted fields
   // are represented by properties with null values. No getter reads or result logging.
   if(anyPayload.some(k=>Object.hasOwn(body,k)))return status('unexpected_execution_details');
   return status(states.get(value(body,'status'))??'not_verified');
  }catch{return hidden()}finally{if(key)inflight.delete(key)}
 }});
}
