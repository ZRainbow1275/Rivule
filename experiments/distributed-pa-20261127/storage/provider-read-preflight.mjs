// Synthetic-only comparison of requested operation and independently checked credential reach.
// No credential values, environment readers, remote URLs, SDKs or provider actions.
const bindFields=['owner','seat','task','attempt','epoch','region','provider','resource','profile','operation'];
const record=(raw,fields)=>{
 if(!raw||Object.getPrototypeOf(raw)!==Object.prototype||Reflect.ownKeys(raw).length!==fields.length)return null;
 const data=Object.getOwnPropertyDescriptors(raw);
 if(!fields.every(k=>data[k]?.enumerable&&Object.hasOwn(data[k],'value')))return null;
 return Object.freeze(Object.fromEntries(fields.map(k=>[k,data[k].value])));
};
const aliased=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(v);
const windPath=v=>typeof v==='string'&&/^f\/fixture\/[a-z][a-z0-9_-]{0,45}$/.test(v);
const same=(a,b,fields)=>fields.every(k=>a[k]===b[k]);
const screen=state=>Object.freeze({state});
const unavailable=()=>screen('not_available');
const audience=(aliases,owner,seat,task)=>!!aliases&&aliases.owner===owner&&aliases.seat===seat&&aliases.task===task;
const routes=new Set(['windmill','relevance']);
function minimumWindmill(v){
 if(typeof v!=='string'||!/^([1-9]\d{0,2})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(v))return false;
 const [major,minor]=v.split('.').map(Number);
 // Keep this contract pinned to the documented major line; future major versions need review.
 return major===1&&minor>=825;
}
function binding(raw,owner,seat,task){
 const b=record(raw,bindFields);
 if(!audience(b,owner,seat,task)||!aliased(b.attempt)||!Number.isSafeInteger(b.epoch)||b.epoch<1||
    !aliased(b.profile)||!['cn-fixture','intl-fixture'].includes(b.region)||
    !routes.has(b.provider)||b.operation!=='original_status_metadata')return null;
 if(b.provider==='windmill'? !windPath(b.resource):!aliased(b.resource))return null;
 return b;
}
function proof(raw,b){
 const common=['provider','resource','region','profile','epoch','source','scopeClass'];
 if(b.provider==='relevance'){
  const f=record(raw,common);
  if(!f||f.source!=='synthetic_host_capability_check'||!same(f,b,['provider','resource','region','profile','epoch']))return unavailable();
  if(f.scopeClass==='full_project_key')return screen('provider_key_broader_than_read');
  if(f.scopeClass==='public_embed_key')return screen('would_require_public_agent');
  return unavailable();
 }
 const f=record(raw,[...common,'instanceVersion','scopes','pathAllowed','roleAllowed']);
 if(!f||f.source!=='synthetic_host_capability_check'||!same(f,b,['provider','resource','region','profile','epoch']))return unavailable();
 if(f.scopeClass==='unrestricted_user_token')return screen('provider_key_broader_than_read');
 if(f.scopeClass!=='exact_path_job_read'||!minimumWindmill(f.instanceVersion))return screen('provider_scope_not_verified');
 if(!Array.isArray(f.scopes)||Object.getPrototypeOf(f.scopes)!==Array.prototype||Reflect.ownKeys(f.scopes).length!==2||
    Object.getOwnPropertyDescriptor(f.scopes,'0')?.value!=='jobs:read:'+b.resource)
  return screen('provider_scope_not_verified');
 // Token scope acceptance is not the identity ACL. Neither bypasses the other.
 if(f.pathAllowed!==true||f.roleAllowed!==true)return screen('provider_scope_not_verified');
 return screen('scope_matches_rehearsal_only');
}
export function makeProviderReadPreflight({enabled=false,resolveBinding,verifyCapability}={}){
 if(enabled!==true)return Object.freeze({inspect:async()=>screen('disabled')});
 if(typeof resolveBinding!=='function'||typeof verifyCapability!=='function')throw TypeError('Synthetic host functions needed');
 return Object.freeze({async inspect(owner,seat,task){
  if(![owner,seat,task].every(aliased))return unavailable();
  try{
   const b=binding(await resolveBinding(owner,seat,task),owner,seat,task);
   if(!b)return unavailable();
   const checked=proof(await verifyCapability(Object.freeze({
    provider:b.provider,resource:b.resource,region:b.region,profile:b.profile,epoch:b.epoch
   })),b);
   const current=binding(await resolveBinding(owner,seat,task),owner,seat,task);
   if(!current||!same(b,current,bindFields))return unavailable();
   return checked;
  }catch{return unavailable();}
 }});
}
