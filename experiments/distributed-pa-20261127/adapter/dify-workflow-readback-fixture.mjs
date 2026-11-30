// Offline only. A trusted fixture supplies the binding and prechecked read;
// no network, keys, form actions, task creation, acceptance or writes.
import {createHash} from 'node:crypto';
const sha=x=>createHash('sha256').update(x,'utf8').digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const identifier=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const record=x=>!!x&&typeof x==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
const text=(x,max)=>typeof x==='string'&&x.trim()!==''&&Buffer.byteLength(x,'utf8')<=max;
const result=state=>Object.freeze({state});

export function classifyDifyWorkflowFixture({enabled=false,binding,read}={}){
 if(enabled!==true)return result('disabled');
 const {appKey,instanceKey,workflowId,version,runId,attemptTag,inputDigest}=binding??{};
 // The run ID must come from this POST's verified response, not from a log
 // search or any same-app candidate chosen after an unacknowledged POST.
 if(binding?.source!=='original_dispatch_receipt'||![appKey,instanceKey,version,attemptTag].every(identifier)||
  !uuid(runId)||!uuid(workflowId)||!digest(inputDigest))return result('awaiting_original_dispatch_receipt');
 const {audit,body,httpStatus}=read??{};
 if(audit?.fixtureVerified!==true||audit.policyCurrent!==true||audit.exclusiveApp!==true||
  audit.noExternalTools!==true||audit.currentMode!=='workflow'||audit.instanceKey!==instanceKey||
  audit.appKey!==appKey||audit.pinnedVersion!==version||audit.requestedRunId!==runId)return result('scope_unproven');
 if(httpStatus!==200||!record(body)||body.id!==runId||
  body.workflow_id!==workflowId)return result('original_run_unproven');
 const inputs=body.inputs;
 // Detail does not return a workflow version or end-user identity.
 // The pinned workflow ID and our own declared input binding do that work.
 if(!record(inputs)||inputs.rivule_version!==version||inputs.rivule_attempt!==attemptTag||!text(inputs.rivule_text,4096)||
  sha(inputs.rivule_text)!==inputDigest)return result('original_input_unproven');
 if(body.status==='paused')return result('waiting_for_human_input');
 if(body.status==='running')return result('in_progress');
 if(body.status==='failed'||body.status==='stopped')return result('original_run_ended_without_result');
 if(body.status==='partial-succeeded')return result('original_run_incomplete');
 if(body.status!=='succeeded'||body.error!==null||
  !Number.isSafeInteger(body.created_at)||body.created_at<1||!Number.isSafeInteger(body.finished_at)||
  body.finished_at<body.created_at)return result('original_run_unproven');
 const out=body.outputs;
 // This is the one privately pinned prototype Output schema, not all Dify
 // output formats. Links/files/multiple branches need separate review.
 if(!record(out)||Object.keys(out).length!==1||!text(out.rivule_result,16000))
  return result('awaiting_expected_artifact');
 return Object.freeze({state:'awaiting_coordinator_review',artifactDigest:sha(out.rivule_result)});
}
