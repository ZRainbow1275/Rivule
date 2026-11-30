import test from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyDifyWorkflowFixture as classify} from '../adapter/dify-workflow-readback-fixture.mjs';

const h=x=>createHash('sha256').update(x).digest('hex');
const run='197cad49-87cd-42af-9d68-40734b9139c2',workflow='16be5769-afc9-4f67-885c-2fdcc4889db5',input='Read these fictional project cards.';
function f(){
 return {enabled:true,binding:{source:'original_dispatch_receipt',appKey:'app-one',instanceKey:'instance-one',
  runId:run,workflowId:workflow,version:'2026.11.30-r1',attemptTag:'work-1-attempt-1',inputDigest:h(input)},
 read:{httpStatus:200,audit:{fixtureVerified:true,policyCurrent:true,exclusiveApp:true,noExternalTools:true,
  currentMode:'workflow',appKey:'app-one',instanceKey:'instance-one',pinnedVersion:'2026.11.30-r1',requestedRunId:run},
 body:{id:run,workflow_id:workflow,status:'succeeded',
  inputs:{rivule_version:'2026.11.30-r1',rivule_text:input,rivule_attempt:'work-1-attempt-1','sys.workflow_run_id':run},
  outputs:{rivule_result:'One fictional work item.'},error:null,created_at:50,finished_at:54}}};
}
test('default off and a lost original run ID do not lead to discovery or another send',()=>{
 A.deepEqual(classify(),{state:'disabled'});
 for(const b of [{runId:''},{source:'log_candidate'},{inputDigest:'guess'}]){
  const x=f();Object.assign(x.binding,b);
  A.deepEqual(classify(x),{state:'awaiting_original_dispatch_receipt'});
 }
});
test('read needs independently verified dedicated app and same binding, even with a legitimate app response',()=>{
 for(const b of [{appKey:'neighbor'},{instanceKey:'sibling'},{exclusiveApp:false},{noExternalTools:false},
  {policyCurrent:false},{fixtureVerified:false},{pinnedVersion:'r2'},{currentMode:'chatflow'},{requestedRunId:workflow}]){
  const x=f();Object.assign(x.read.audit,b);
  A.deepEqual(classify(x),{state:'scope_unproven'});
 }
});
test('wrong run, version, HTTP result or attempt data never supplies original evidence',()=>{
 for(const b of [{id:workflow},{workflow_id:run},{finished_at:23},{error:'failed'}]){
  const x=f();Object.assign(x.read.body,b);
  A.deepEqual(classify(x),{state:'original_run_unproven'});
 }
 for(const b of [{rivule_version:'r2'},{rivule_attempt:'neighbor'},{rivule_text:'another prompt'},{rivule_text:'字'.repeat(1500)}]){
  const x=f();Object.assign(x.read.body.inputs,b);
  A.deepEqual(classify(x),{state:'original_input_unproven'});
 }
 for(const code of [401,404,429,503]){const x=f();x.read.httpStatus=code;A.equal(classify(x).state,'original_run_unproven');}
});
test('pause is human-owned, partial is incomplete, success alone still is not an artifact',()=>{
 const map={paused:'waiting_for_human_input',running:'in_progress',failed:'original_run_ended_without_result',
  stopped:'original_run_ended_without_result','partial-succeeded':'original_run_incomplete'};
 for(const [k,state] of Object.entries(map)){const x=f();x.read.body.status=k;A.deepEqual(classify(x),{state});}
 for(const outputs of [{},{rivule_result:''},{rivule_result:' '},{rivule_result:'字'.repeat(5400)},
  {rivule_result:{file:'fake'}},{rivule_result:'subresult',second:'also present'}]){
  const x=f();x.read.body.outputs=outputs;A.deepEqual(classify(x),{state:'awaiting_expected_artifact'});
 }
});
test('bounded original text stays pending review; no IDs, input, text or authority returned',()=>{
 const x=f();A.deepEqual(classify(x),{state:'awaiting_coordinator_review',artifactDigest:h('One fictional work item.')});
 A.doesNotMatch(JSON.stringify(classify(x)),/app-one|197cad|fictional|accept|retry|pay/i);
});
