// Offline contract reducer. No network, keys, provider writes or retries.
import {createHash} from 'node:crypto';
const HASH=s=>createHash('sha256').update(s,'utf8').digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const alias=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const obj=x=>!!x&&typeof x==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
const keys=(x,arr)=>obj(x)&&Object.keys(x).length===arr.length&&arr.every(k=>Object.hasOwn(x,k));
const empty=a=>Array.isArray(a)&&a.length===0;
const boundedText=(x,n)=>typeof x==='string'&&x.trim()!==''&&Buffer.byteLength(x,'utf8')<=n;
const out=state=>Object.freeze({state});
const endpoint='/api/v2/workflows';

export function classifyLangflowBackgroundFixture({enabled=false,binding,read}={}){
 if(enabled!==true)return out('disabled');
 const {instance,principal,graphDigest,inputDigest,sessionId,flowId,jobId,component,dispatch}=binding??{};
 const {method,path,httpStatus,request,receipt,verifiedOriginal}=dispatch??{};
 if(![instance,principal,sessionId,component].every(alias)||!uuid(flowId)||!uuid(jobId)||!hex(graphDigest)||!hex(inputDigest)||
    verifiedOriginal!==true||method!=='POST'||path!==endpoint||httpStatus!==200||
    !keys(request,['flow_id','session_id','input_value','mode'])||request.flow_id!==flowId||request.session_id!==sessionId||
    request.mode!=='background'||!boundedText(request.input_value,4096)||HASH(request.input_value)!==inputDigest||
    !obj(receipt)||receipt.object!=='job'||receipt.status!=='queued'||receipt.job_id!==jobId||receipt.flow_id!==flowId)
  return out('awaiting_original_background_receipt');
 const {audit,status,body}=read??{};
 // Supplied by the isolated host, not by Langflow's body or a browser caller.
 if(audit?.verified!==true||audit?.currentPolicy!==true||audit?.dedicatedRuntime!==true||
    audit?.separateStorage!==true||audit?.authEnabled!==true||audit?.restrictedEgress!==true||
    audit?.noToolsOrHostedFallback!==true||audit?.singleUseSession!==true||audit?.knownRetention!==true||
    audit?.instance!==instance||audit?.principal!==principal||audit?.pinnedGraphDigest!==graphDigest||
    audit?.method!=='GET'||audit?.path!==endpoint+'?job_id='+jobId)
  return out('read_scope_unproven');
 if(status===401||status===403)return out('read_not_authorized');
 if(status===404||status===410)return out('original_job_unavailable');
 // HTTP errors are observations, not confirmation of failure of this exact run.
 if(status!==200||!obj(body)||body.job_id!==jobId||body.flow_id!==flowId)return out('original_job_unproven');
 if(body.session_id!=null&&body.session_id!==sessionId)return out('original_job_unproven');
 if(body.status==='suspended'&&['job','response'].includes(body.object))return out('waiting_for_human_input');
 if(body.object==='job'){
    if(body.status==='queued'||body.status==='in_progress')return out(body.status);
    if(body.status==='cancelled')return out('original_job_ended_without_result');
    return out('original_job_unproven');
 }
 if(body.object!=='response'||body.status!=='completed'||body.session_id!==sessionId)return out('original_job_unproven');
 if(body.has_errors!==false||!empty(body.errors)||!empty(body.warnings)||!keys(body.globals,[]))
  return out('execution_review_required');
 const value=body.output,parts=body.outputs;
 // Background ignores output_ids. A top-level summary alone is insufficient.
 if(!keys(value,['reason','text','source'])||value.reason!=='single'||value.source!==component||!boundedText(value.text,16000)||
    !keys(parts,[component]))return out('awaiting_expected_artifact');
 const actual=parts[component];
 if(!obj(actual)||actual.type!=='message'||actual.status!=='completed'||actual.content!==value.text)
  return out('awaiting_expected_artifact');
 return Object.freeze({state:'awaiting_coordinator_review',artifactDigest:HASH(value.text)});
}
