import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyWindmillPinnedFlowFixture as check} from '../adapter/windmill-pinned-flow-fixture.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const id='37bae182-e258-4def-b111-3ba7141f09e9', input='公开摘要示例', output='已有发布摘要，无需附加素材。', path='f/rivule/public_summary';
function fixture(){
 const version='9223372036854775807', workspace='private_lab';
 return {enabled:true,binding:{instance:'fixture_a',workspace,flowPath:path,versionId:version,attemptTag:'attempt_a',inputDigest:hash(input),jobId:id,
  dispatch:{source:'original_async_receipt',verified:true,httpStatus:201,jobId:id,method:'POST',route:'/api/w/private_lab/jobs/run/fv/'+version}},
 read:{httpStatus:200,
 audit:{fixtureVerified:true,currentPolicy:true,privateInstance:true,embeddedAgentPinned:true,managedMemoryOff:true,onlyApprovedModelEgress:true,readVisibilityVerified:true,retentionWindowVerified:true,
   instance:'fixture_a',workspace,approvedFlowPath:path,approvedVersionId:version,runGrantTag:'send_fixture',readGrantTag:'read_fixture',
   method:'GET',route:'/api/w/private_lab/jobs_u/get/'+id,noLogs:true,noCode:true,runScopes:['jobs:run:flows:'+path],readScopes:['jobs:read:'+path]},
 body:{type:'CompletedJob',id,workspace_id:workspace,script_path:path,job_kind:'flow',is_flow_step:false,parent_job:null,canceled:false,success:true,duration_ms:12,
  args:{rivule_version:version,rivule_attempt:'attempt_a',rivule_text:input},result:{rivule_result:output}}}};
}
function state(expect,...variations){
 for(const mutate of variations){const f=fixture();mutate(f);assert.deepEqual(check(f),{state:expect});}
}
test('off by default; original pinned version POST/201 and exact UUID are mandatory',()=>{
 assert.deepEqual(check(),{state:'disabled'});
 state('awaiting_original_async_receipt',
  f=>delete f.binding.jobId,f=>f.binding.dispatch.httpStatus=202,f=>f.binding.dispatch.source='workspace_log',
  f=>f.binding.dispatch.route='/api/w/private_lab/jobs/run/f/'+path,f=>f.binding.dispatch.jobId='aaaaaaaa-1111-4444-bbbb-000000000001',
  f=>f.binding.versionId='9223372036854775808',f=>f.binding.versionId='0001');
});
test('private settings and separately scoped run/read identities are checked on every original read',()=>{
 state('read_scope_unproven',
  f=>f.read.audit.readGrantTag=f.read.audit.runGrantTag,
  f=>f.read.audit.readScopes.push('jobs:write'),f=>f.read.audit.readScopes=['jobs:read:f/rivule/*'],
  f=>f.read.audit.runScopes.push('jobs:read'),f=>f.read.audit.currentPolicy=false,
  f=>f.read.audit.embeddedAgentPinned=false,f=>f.read.audit.managedMemoryOff=false,
  f=>f.read.audit.readVisibilityVerified=false,f=>f.read.audit.retentionWindowVerified=false,f=>f.read.audit.onlyApprovedModelEgress=false,
  f=>f.read.audit.noLogs=false,f=>f.read.audit.noCode=false,f=>f.read.audit.instance='different',
  f=>f.read.audit.route='/api/w/private_lab/jobs_u/completed/get_result/'+id,
  f=>f.read.audit.approvedVersionId='42');
 state('read_not_authorized',f=>f.read.httpStatus=401,f=>f.read.httpStatus=403);
});
test('unavailable original remains unknown; no alternate list, resend or result recovery is returned',()=>{
 state('original_job_unavailable',f=>f.read.httpStatus=404,f=>f.read.httpStatus=410,f=>f.read.body.deleted=true);
 state('original_job_unproven',f=>f.read.httpStatus=502,f=>f.read.body.id='another',f=>f.read.body.workspace_id='other',
  f=>f.read.body.script_path='f/rivule/other',f=>f.read.body.parent_job=id,f=>f.read.body.is_flow_step=true,f=>f.read.body.job_kind='flowpreview');
 state('original_input_unproven',f=>f.read.body.args.rivule_text='same length not enough',
  f=>f.read.body.args.rivule_version='17',f=>f.read.body.args.rivule_attempt='another',f=>f.read.body.args.extra='bad',
  f=>f.read.body.args.rivule_text='界'.repeat(1366));
});
test('in-progress and human pauses never consume provider result; failure and cancel stay closed',()=>{
 const q=(f,p)=>Object.assign(f.read.body,{type:'QueuedJob',running:false,...p});
 state('queued',f=>q(f,{}));
 state('in_progress',f=>q(f,{running:true}));
 state('waiting_for_human_input',f=>q(f,{suspend:1,running:true}));
 state('original_job_unproven',f=>q(f,{suspend:'2'}),f=>delete f.read.body.success,f=>f.read.body.duration_ms=-1);
 state('original_job_ended_without_result',f=>q(f,{canceled:true}),f=>f.read.body.success=false,
  f=>f.read.body.canceled=true,f=>f.read.body.is_skipped=true,f=>f.read.body.is_retry=true);
});
test('only bounded output from the original job is submitted for review; no payload or final acceptance',()=>{
 state('awaiting_expected_artifact',f=>f.read.body.result='WINDMILL_TOO_BIG',f=>f.read.body.result={rivule_result:'   '},
  f=>f.read.body.result={rivule_result:'界'.repeat(5334)},f=>f.read.body.result={rivule_result:output,attachment:'file'});
 const f=fixture(),expected={state:'awaiting_coordinator_review',artifactDigest:hash(output)};
 assert.deepEqual(check(f),expected);assert.deepEqual(check(structuredClone(f)),expected);
 assert(Object.isFrozen(check(f)));
 assert(!JSON.stringify(check(f)).includes(output));
});
