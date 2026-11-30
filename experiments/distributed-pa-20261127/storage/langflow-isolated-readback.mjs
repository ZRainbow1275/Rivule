// Offline pilot preflight: only trusted local host callbacks supply deployment
// evidence, canonical dispatch/read receipts and the current grant. No transport.
import {classifyLangflowBackgroundFixture} from '../adapter/langflow-background-fixture.mjs';
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const eq=(a,b,keys)=>!!a&&!!b&&keys.every(k=>a[k]===b[k]&&a[k]!==undefined);
const safeInt=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const state=(value,reason)=>Object.freeze(reason?{state:value,reason}:{state:value});
const boundary=['instance','principal','deployment','epoch','imageDigest','graphDigest','storage','networkPolicy','region'];
const probeNames=['local-model-only','unrelated-runtime-denied','shared-storage-denied','external-egress-denied','public-editor-denied','unrelated-job-denied'];
const limit=120_000;
function validGrant(g){
 return g?.active===true&&g.right==='langflow:fixture:inspect-original'&&g.role==='coordinator'&&g.publicTextOnly===true&&
  [g.subject,g.workspace,g.task,g.attempt,g.epoch,g.instance,g.principal].every(id);
}
function evaluate(d,p,now){
 if(d?.kind!=='offline-langflow-isolation'||
    ![d.instance,d.principal,d.deployment,d.epoch,d.storage,d.networkPolicy,d.region].every(id)||
    !hash(d.imageDigest)||!hash(d.graphDigest))return 'deployment_unpinned';
 if(d.runtimeShared!==false||d.storageShared!==false||d.credentialShared!==false||
    d.gatewayDefaultDeny!==true||d.hostEgressDefaultDeny!==true||d.autoLogin!==false||
    d.tools!==0||d.hostedFallback!==false||d.customComponents!==false||
    d.graphWriteFromExecutionIdentity!==false||!safeInt(d.retentionHours,1,24)||
    d.region!==d.approvedRegion||d.inputClass!=='published-text')
   return 'deployment_boundary_mismatch';
 if(d.modelRoute!=='fixture-loopback-model'||!id(d.outputComponent)||
    !Array.isArray(d.outputComponents)||d.outputComponents.length!==1||d.outputComponents[0]!==d.outputComponent)
   return 'execution_shape_mismatch';
 if(!eq(d,p,boundary)||!safeInt(p.observedAt,0,Number.MAX_SAFE_INTEGER)||
    !safeInt(now,0,Number.MAX_SAFE_INTEGER)||now<p.observedAt||now-p.observedAt>limit||
    p.origin!=='offline-host-probes'||!Array.isArray(p.checks)||p.checks.length!==probeNames.length||
    new Set(p.checks.map(x=>x?.name)).size!==probeNames.length||
    !probeNames.every(name=>p.checks.some(c=>c?.name===name&&c.result===(name==='local-model-only'?'allowed':'denied'))))
   return 'host_probe_missing_or_stale';
 return null;
}
export function makeLangflowIsolatedReadback({enabled=false,readTransaction,resolveGrant,resolveOriginal,readDeployment,readProbes,readClock,readOriginal}={}){
 if(enabled!==true)return Object.freeze({inspect:()=>state('disabled')});
 if(![readTransaction,resolveGrant,resolveOriginal,readDeployment,readProbes,readClock,readOriginal].every(x=>typeof x==='function'))
   throw TypeError('offline host callbacks required');
 function inspect(request){
  const first=readTransaction(()=>{
   const g=resolveGrant(request);
   if(!validGrant(g))return state('read_not_authorized');
   // Only the host's original attempt lookup can select an artifact.
   const found=resolveOriginal(g);
   if(!eq(found,g,['workspace','task','attempt','instance','principal'])||found?.dataClass!=='published-text'||
      !hash(found.binding?.inputDigest)||!hash(found.binding?.graphDigest)||
      !eq(found.binding,g,['instance','principal']))return state('awaiting_original_background_receipt');
   if(classifyLangflowBackgroundFixture({enabled:true,binding:found.binding}).state!=='read_scope_unproven')
     return state('awaiting_original_background_receipt');
   const d=readDeployment(g),p=readProbes(g);
   if(!eq(d,g,['instance','principal','epoch'])||!eq(d,found.binding,['instance','principal','graphDigest'])||
      d.deployment!==found.deployment||d.imageDigest!==found.imageDigest||d.outputComponent!==found.binding.component)
    return state('isolation_preflight_held','original_deployment_changed');
   if(found.singleUseSession!==true)return state('isolation_preflight_held','original_session_unproven');
   const reason=evaluate(d,p,readClock());
   if(reason)return state('isolation_preflight_held',reason);
   return {g,found,d};
  });
  if(first.state)return first;
  const {g,found,d}=first;
  // No network; observation is a host-local recorded sample. The second
  // transaction is a fresh snapshot, not a re-read of the first SQLite view.
  const observed=readOriginal(found);
  return readTransaction(()=>{
   const still=resolveGrant(request);
   if(!validGrant(still)||!eq(g,still,['subject','workspace','task','attempt','epoch','instance','principal']))
     return state('read_not_authorized');
   const sameOriginal=resolveOriginal(still);
   if(!eq(found,sameOriginal,['workspace','task','attempt','instance','principal','deployment','imageDigest','dataClass','singleUseSession'])||
      !eq(found.binding,sameOriginal.binding,['graphDigest','inputDigest','jobId','flowId','sessionId','component','instance','principal'])||
      classifyLangflowBackgroundFixture({enabled:true,binding:sameOriginal.binding}).state!=='read_scope_unproven')
     return state('awaiting_original_background_receipt');
   const d2=readDeployment(still),p2=readProbes(still);
   if(!eq(d,d2,boundary)||evaluate(d2,p2,readClock()))
     return state('isolation_preflight_held','boundary_changed_during_read');
   const binding=found.binding;
   // Derive each old pure-fixture audit field from this authority, never
   // use attestations inside an untrusted Langflow response or UI request.
   const audit={verified:true,currentPolicy:true,dedicatedRuntime:true,separateStorage:true,authEnabled:true,
     restrictedEgress:true,noToolsOrHostedFallback:true,singleUseSession:found.singleUseSession===true,
     knownRetention:true,instance:g.instance,principal:g.principal,pinnedGraphDigest:d.graphDigest,method:'GET',
     path:'/api/v2/workflows?job_id='+binding.jobId};
   return classifyLangflowBackgroundFixture({enabled:true,binding,read:{audit,status:observed?.status,body:observed?.body}});
  });
 }
 return Object.freeze({inspect});
}
