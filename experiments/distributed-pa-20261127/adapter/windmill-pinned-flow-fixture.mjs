// Synthetic Windmill contract. Pure reduction; no credentials, transport,
// provider calls, retry, acceptance or source-of-truth writes.
import {createHash} from 'node:crypto';

const hash=text=>createHash('sha256').update(text,'utf8').digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const label=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const flow=x=>typeof x==='string'&&/^f\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(x)&&x.length<=125;
const job=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const version=x=>typeof x==='string'&&/^[1-9][0-9]{0,18}$/.test(x)&&BigInt(x)<=9223372036854775807n;
const record=x=>!!x&&typeof x==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
const text=(x,max)=>typeof x==='string'&&x.trim()!==''&&Buffer.byteLength(x,'utf8')<=max;
const state=x=>Object.freeze({state:x});
const exact=(items,want)=>Array.isArray(items)&&items.length===1&&items[0]===want;

export function classifyWindmillPinnedFlowFixture({enabled=false,binding,read}={}){
 if(enabled!==true)return state('disabled');
 const {instance,workspace,flowPath,versionId,attemptTag,inputDigest,jobId,dispatch}=binding??{};
 if(![instance,workspace,attemptTag].every(label)||!flow(flowPath)||!version(versionId)||!job(jobId)||!digest(inputDigest)||
  dispatch?.source!=='original_async_receipt'||dispatch?.verified!==true||dispatch?.httpStatus!==201||
  dispatch?.jobId!==jobId||dispatch?.method!=='POST'||dispatch?.route!=='/api/w/'+workspace+'/jobs/run/fv/'+versionId)
  return state('awaiting_original_async_receipt');
 const {audit,httpStatus,body}=read??{};
 const {runGrantTag,readGrantTag,runScopes,readScopes}=audit??{};
 if(audit?.fixtureVerified!==true||audit?.currentPolicy!==true||audit?.privateInstance!==true||
  audit?.embeddedAgentPinned!==true||audit?.managedMemoryOff!==true||audit?.onlyApprovedModelEgress!==true||
  audit?.readVisibilityVerified!==true||audit?.retentionWindowVerified!==true||audit?.instance!==instance||audit?.workspace!==workspace||
  audit?.approvedFlowPath!==flowPath||audit?.approvedVersionId!==versionId||!label(runGrantTag)||
  !label(readGrantTag)||readGrantTag===runGrantTag||audit?.method!=='GET'||
  audit?.route!=='/api/w/'+workspace+'/jobs_u/get/'+jobId||audit?.noLogs!==true||audit?.noCode!==true||
  !exact(runScopes,'jobs:run:flows:'+flowPath)||!exact(readScopes,'jobs:read:'+flowPath))
  return state('read_scope_unproven');
 if(httpStatus===403||httpStatus===401)return state('read_not_authorized');
 // Path-scoped reads return 404 for unrelated jobs; retention can also
 // remove a previously observed run. Neither says the POST did not run.
 if(httpStatus===404||httpStatus===410)return state('original_job_unavailable');
 if(httpStatus!==200||!record(body)||body.id!==jobId||body.workspace_id!==workspace||
  body.script_path!==flowPath||body.job_kind!=='flow'||body.parent_job!=null||body.is_flow_step!==false)
  return state('original_job_unproven');
 const args=body.args;
 // Exact arguments in our owned fixture; version is bound to the send path,
 // not guessed from the human-readable provider path or an optional hash.
 if(!record(args)||Object.keys(args).length!==3||args.rivule_version!==versionId||
  args.rivule_attempt!==attemptTag||!text(args.rivule_text,4096)||hash(args.rivule_text)!==inputDigest)
  return state('original_input_unproven');
 if(body.deleted===true)return state('original_job_unavailable');
 if(body.type==='QueuedJob'){
  if(body.canceled===true)return state('original_job_ended_without_result');
  if(body.canceled!==false||typeof body.running!=='boolean'||
   (body.suspend!=null&&(!Number.isSafeInteger(body.suspend)||body.suspend<0)))
   return state('original_job_unproven');
  if((body.suspend??0)>0)return state('waiting_for_human_input');
  return state(body.running?'in_progress':'queued');
 }
 if(body.type!=='CompletedJob'||typeof body.success!=='boolean'||typeof body.canceled!=='boolean')
  return state('original_job_unproven');
 if(!body.success||body.canceled||body.is_skipped===true||body.is_retry===true)return state('original_job_ended_without_result');
 if(!Number.isSafeInteger(body.duration_ms)||body.duration_ms<0)return state('original_job_unproven');
 const out=body.result;
 // Do not implicitly switch to result-only retrieval, or expose even a valid
 // artifact until the owning coordinator performs its separate acceptance.
 if(!record(out)||Object.keys(out).length!==1||!text(out.rivule_result,16000))
  return state('awaiting_expected_artifact');
 return Object.freeze({state:'awaiting_coordinator_review',artifactDigest:hash(out.rivule_result)});
}
