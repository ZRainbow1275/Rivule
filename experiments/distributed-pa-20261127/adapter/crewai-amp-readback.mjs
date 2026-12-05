/** Offline adapter. Scope and sequence inputs come from the trusted Rivule journal,
 * not from remote JSON, notification payloads or user-supplied URLs. */
const scopeKeys=['provider','region','organization','deployment','board','attempt','binding','grantEpoch','kickoffId','contract'];
const strings=scopeKeys.filter(k=>k!=='grantEpoch');
const shapes=new Set(['amp-state','amp-legacy']);
const states=new Map([['PENDING','queued'],['STARTED','running'],['RUNNING','running'],
 ['SUCCESS','succeeded'],['FAILED','failed'],['PAUSED','paused'],['REVOKED','revoked']]);
const oldStates=new Map([['running','running'],['completed','succeeded'],['error','failed']]);
const ends=new Set(['succeeded','failed','revoked']);
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const valid=a=>a?.provider==='crewai-amp'&&shapes.has(a.contract)&&strings.every(k=>typeof a[k]==='string'&&a[k].length>0)
 &&uuid.test(a.kickoffId)&&Number.isSafeInteger(a.grantEpoch)&&a.grantEpoch>=1;
const same=(a,b)=>valid(a)&&valid(b)&&scopeKeys.every(k=>a[k]===b[k]);
const denied=(reason,prior=null,seq=prior?.seq??0)=>({observation:'unconfirmed',reason,prior,seq,actions:[]});
export function originalAmpStatusRead(pin,grant){
 if(!same(pin,grant)||grant.read!==true||grant.active!==true)return null;
 return {method:'GET',path:'/status/'+encodeURIComponent(pin.kickoffId)};
}
export function reduceAmpStatus({pin,grant,response,prior=null,seq,cursor=0}={}){
 const q=originalAmpStatusRead(pin,grant);
 if(!q)return denied('read-grant',null);
 if(prior&&!same(pin,prior.pin))return denied('prior-scope',null);
 if(!same(pin,response?.request)||response.method!==q.method||response.path!==q.path)return denied('original-only',prior);
 if(!Number.isSafeInteger(cursor)||cursor<0)return denied('invalid-cursor',prior);
 const highWater=Math.max(cursor,prior?.seq??0);
 if(!Number.isSafeInteger(seq)||seq<1||seq<=highWater)return denied('stale-read',prior,highWater);
 if(response.http!==200)return denied(response.http===404?'not-found':'read-unavailable',prior,seq);
 const b=response.body;
 if(!b||typeof b!=='object'||Array.isArray(b))return denied('unknown-shape',prior,seq);
 if(b.kickoff_id!==undefined&&b.kickoff_id!==pin.kickoffId)return denied('receipt-mismatch',prior,seq);
 // The public example's status is a human-readable string in the current contract.
 const current=pin.contract==='amp-state';
 const phase=(current?states:oldStates).get(current?b.state:b.status);
 if(!phase||!current&&b.state!==undefined)return denied('unknown-shape',prior,seq);
 if(b.execution_origin==='hitl-resume'&&prior?.phase==='paused'&&prior.flowId&&b.flow_id&&b.flow_id!==prior.flowId)
  return denied('review-lineage',prior,seq);
 if(prior&&ends.has(prior.phase)&&phase!==prior.phase)return denied('terminal-conflict',prior,seq);
 const flowId=typeof b.flow_id==='string'&&b.flow_id.length<=128&&b.flow_id?b.flow_id:null;
 const withinFlow=phase==='paused'&&Boolean(flowId);
 const attribution=b.triggered_by?.type;
 // Actor ID, debug output, progress events, result contents and HITL callbacks do not leave this reader.
 // PAUSED does not verify an individual approval request or reviewer receipt.
 return {observation:'observed',phase,seq,review:withinFlow?'native-flow-paused':phase==='paused'?'paused-unclassified':'not-asserted',
  attribution:['user','service_account'].includes(attribution)?attribution:'unknown',
  visibility:b.source==='application'?'stored':b.source==='memory'?'provider-memory':'unspecified',
  continuation:b.execution_origin==='hitl-resume'?'reported-by-provider':'not-asserted',
  canVerifyArtifact:false,canMarkHumanAccepted:false,actions:[],
  checkpoint:{pin:Object.fromEntries(scopeKeys.map(k=>[k,pin[k]])),seq,phase,flowId}};
}
