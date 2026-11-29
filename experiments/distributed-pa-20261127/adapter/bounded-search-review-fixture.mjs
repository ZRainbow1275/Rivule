// Offline research fixture: exact original attempt and bounded source snapshots.
// The trusted caller resolves plan/coverage from the test host, not the worker.
import {createHash} from 'node:crypto';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const key=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(s);
const tick=t=>Number.isSafeInteger(t)&&t>=0;
const state=s=>Object.freeze({state:s});
const MAX_BYTES=4096;
function validPlan(p){
 return p&&key(p.attempt)&&key(p.topic)&&tick(p.cutoff)&&Array.isArray(p.sources)&&p.sources.length===3&&
  p.sources.every(s=>key(s?.id)&&/^[0-9a-f]{64}$/.test(s.sha256))&&new Set(p.sources.map(s=>s.id)).size===3;
}
export function scanFixtureSources(plan,observed){
 if(!validPlan(plan))return state('scope_unproven');
 if(!Array.isArray(observed)||observed.length!==plan.sources.length)return state('search_incomplete');
 const findings=[];
 for(let i=0;i<plan.sources.length;i++){
  const prior=plan.sources[i],x=observed[i];
  if(x?.id!==prior.id||x?.attempt!==plan.attempt||x?.cutoff!==plan.cutoff)return state('scope_unproven');
  if(x.status!=='complete'||!(x.bytes instanceof Uint8Array)||x.bytes.byteLength===0||x.bytes.byteLength>MAX_BYTES)
   return state('search_incomplete');
  // Freeze a private copy for both digest and parsing.
  const bytes=Buffer.from(x.bytes);
  if(digest(bytes)!==prior.sha256)return state('scope_unproven');
  let rows;
  try{rows=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{return state('search_incomplete');}
  if(!Array.isArray(rows)||rows.length>100||!rows.every(row=>key(row?.topic)&&tick(row?.published)) )
   return state('search_incomplete');
  findings.push({source:prior.id,matches:rows.filter(row=>row.topic===plan.topic&&row.published<=plan.cutoff).length});
 }
 return Object.freeze({state:'scan_complete',findings});
}
export function reviewBoundedZeroFixture({enabled=false,plan,coverage,originalArtifact}={}){
 if(enabled!==true)return state('disabled');
 if(!validPlan(plan))return state('scope_unproven');
 if(!(originalArtifact instanceof Uint8Array)||originalArtifact.byteLength===0)return state('artifact_unavailable');
 if(originalArtifact.byteLength>MAX_BYTES)return state('scope_unproven');
 const result=scanFixtureSources(plan,coverage);
 if(result.state!=='scan_complete')return state(result.state);
 const count=result.findings.reduce((n,s)=>n+s.matches,0);
 if(count!==0)return state('not_zero');
 const expected=Buffer.from(JSON.stringify({
  format:'rivule.fixture.bounded-zero.v1',attempt:plan.attempt,topic:plan.topic,cutoff:plan.cutoff,findings:result.findings,count,
 }));
 const actual=Buffer.from(originalArtifact);
 if(!expected.equals(actual))return state('scope_unproven');
 // Ready for review, not accepted. The caller does not schedule anything here.
 return Object.freeze({state:'awaiting_coordinator_review',artifactDigest:digest(actual),coverageCount:result.findings.length,matchCount:count});
}
