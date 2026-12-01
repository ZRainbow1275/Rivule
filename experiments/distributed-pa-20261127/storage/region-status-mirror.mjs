// Opt-in local rehearsal. It neither connects to a provider nor grants egress.
const keyFields=['active','attempt','bindingEpoch','originZone','scope','statusOnly','task','viewer','viewerZone'];
const rowFields=['attempt','kind','originZone','scope','task'];
const validId=x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(x);
const zones=new Set(['cn-fixture','international-fixture']);
const kinds=Object.freeze({
 waiting_owner:'owner_input_at_origin',
 running:'original_work_running',
 reported:'origin_review_pending',
});
const reply=status=>Object.freeze({status});
const hidden=()=>reply('status_not_visible');
function plainFields(input,names) {
 if (!input||Object.getPrototypeOf(input)!==Object.prototype||
     Reflect.ownKeys(input).sort((a,b)=>String(a).localeCompare(String(b))).join(',')!==names.join(',')) return null;
 const data=Object.getOwnPropertyDescriptors(input);
 if(!names.every(k=>Object.hasOwn(data[k]??{},'value')))return null;
 return Object.freeze(Object.fromEntries(names.map(k=>[k,data[k].value])));
}
function grant(raw,scope,viewer,task){
 const p=plainFields(raw,keyFields);
 if(!p||p.scope!==scope||p.viewer!==viewer||p.task!==task||p.active!==true||p.statusOnly!==true||
    !validId(p.bindingEpoch)||!validId(p.attempt)||!zones.has(p.originZone)||!zones.has(p.viewerZone)||
    p.originZone===p.viewerZone)return null;
 return p;
}
export function makeRegionStatusMirror({enabled=false,resolveGrant,readOriginStatus}={}){
 async function inspect(scope,viewer,task){
  if(!enabled)return reply('disabled');
  if(![scope,viewer,task].every(validId))return hidden();
  try{
   const before=grant(await resolveGrant(scope,viewer,task),scope,viewer,task);
   if(!before)return hidden();
   // readOriginStatus is a host-controlled status lookup, not a provider bridge.
   const candidate=plainFields(await readOriginStatus(Object.freeze({
    scope:before.scope,task:before.task,attempt:before.attempt,originZone:before.originZone
   })),rowFields);
   const after=grant(await resolveGrant(scope,viewer,task),scope,viewer,task);
   if(!after||!keyFields.every(k=>before[k]===after[k]))return hidden();
   if(!candidate||!['scope','task','attempt','originZone'].every(k=>before[k]===candidate[k])||
      typeof candidate.kind!=='string'||!Object.hasOwn(kinds,candidate.kind))return hidden();
   return reply(kinds[candidate.kind]);
  }catch{return hidden();}
 }
 return Object.freeze({inspect});
}
