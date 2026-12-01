// Offline contract model. No provider URL, secret, network client, or scheduler.
const publicState=state=>Object.freeze({state});
const alias=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,45}$/.test(x);
const get=(o,k)=>{
 if(o===null||typeof o!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(o)))return undefined;
 const p=Object.getOwnPropertyDescriptor(o,k);
 return p?.enumerable&&Object.hasOwn(p,'value')?p.value:undefined;
};
const keys=['owner','seat','task','remoteTask','deployment','generation','endpoint','credentialRef','deadline','region'];
const statuses=new Map([
 ['pending','provider_pending_no_resubmit'],['running','provider_running'],
 ['completed','provider_done_review_required'],['failed','provider_failed'],['timeout','provider_timeout']
]);
function snapshot(raw,owner,seat,task){
 const b=Object.fromEntries(keys.map(k=>[k,get(raw,k)]));
 if(!keys.slice(0,3).every(k=>alias(b[k]))||b.owner!==owner||b.seat!==seat||b.task!==task||
    !['deployment','endpoint','credentialRef'].every(k=>alias(b[k]))||
    typeof b.remoteTask!=='string'||! /^[a-f0-9]{32}$/.test(b.remoteTask)||
    !Number.isSafeInteger(b.generation)||b.generation<1||
    !Number.isSafeInteger(b.deadline)||b.deadline<1||b.region!=='cn-fixture')return null;
 return Object.freeze(b);
}
export function makeCozeDeploymentLifecycleFixture({enabled=false,now,resolveBinding,claimOnce,probeSynthetic}={}){
 if(enabled!==true)return Object.freeze({inspect:async()=>publicState('disabled')});
 if([now,resolveBinding,claimOnce,probeSynthetic].some(x=>typeof x!=='function'))throw TypeError('Synthetic functions required');
 return Object.freeze({async inspect({owner,seat,task,intent,grant}={}){
  // Check intent before even resolving the old deployment. A GET here may keep its sandbox alive.
  if(intent!=='explicit_lookup_with_possible_keepalive')
   return publicState('blocked_automatic_keepalive');
  try{
   const b=snapshot(await resolveBinding(owner,seat,task),owner,seat,task);
   if(!b)return publicState('not_visible');
   const t=now();
   if(!Number.isSafeInteger(t))return publicState('not_verified');
   if(t>=b.deadline)return publicState('local_deadline_elapsed_unverified');
   const nonce=get(grant,'nonce'),expires=get(grant,'expires');
   if(!alias(nonce)||get(grant,'intent')!==intent||!keys.every(k=>get(grant,k)===b[k])||
      !Number.isSafeInteger(expires)||expires<=t||expires>b.deadline)
    return publicState('needs_specific_lookup_consent');
   // Shared synthetic CAS burns the once grant before attempting a probe. An ambiguous lookup never reuses it.
   if(await claimOnce(JSON.stringify([scenarioKey(b),nonce]))!==true)
    return publicState('lookup_grant_already_used');
   const matches=async()=>{
    const current=snapshot(await resolveBinding(owner,seat,task),owner,seat,task);
    return current&&keys.every(k=>b[k]===current[k]);
   };
   if(!await matches())return publicState('old_deployment_not_verified');
   if(now()>=expires)return publicState('lookup_grant_elapsed');
   const raw=await probeSynthetic(Object.freeze({
    method:'GET',path:'/task/'+b.remoteTask,deployment:b.deployment,generation:b.generation,
    endpoint:b.endpoint,credentialRef:b.credentialRef
   }));
   if(!await matches())return publicState('old_deployment_not_verified');
   // Official body has no task id; the original held binding and correlated request are the only anchors.
   // Never parse, forward, or log arbitrary result/error fields. Completion is not an acceptance receipt.
   return publicState(statuses.get(get(raw,'status'))??'not_verified');
  }catch{return publicState('not_verified');}
 }});
}
function scenarioKey(b){return JSON.stringify(keys.map(k=>b[k]));}
