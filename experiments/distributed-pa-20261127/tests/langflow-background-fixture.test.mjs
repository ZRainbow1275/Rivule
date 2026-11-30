import test from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyLangflowBackgroundFixture as check} from '../adapter/langflow-background-fixture.mjs';
const flowId='3d82fd41-1234-4d25-8a24-61dd3cf6508e',jobId='a98d9753-9859-47ca-9783-69a9d8d26889',sessionId='synthetic-one-run';
const endpoint='/api/v2/workflows',component='ChatOutput-fixed';
const instance='langflow-isolated-lab',principal='synthetic-dedicated-user',graphDigest='a'.repeat(64),input='Synthetic facts, public topic.';
const sha=x=>createHash('sha256').update(x).digest('hex');
const binding={instance,principal,graphDigest,inputDigest:sha(input),sessionId,flowId,jobId,component,dispatch:{
 verifiedOriginal:true,method:'POST',path:endpoint,httpStatus:200,request:{flow_id:flowId,session_id:sessionId,input_value:input,mode:'background'},
 receipt:{flow_id:flowId,job_id:jobId,status:'queued',object:'job',links:{status:'ignore-this-untrusted-link'}}
}};
const audit={verified:true,currentPolicy:true,dedicatedRuntime:true,separateStorage:true,authEnabled:true,restrictedEgress:true,noToolsOrHostedFallback:true,singleUseSession:true,knownRetention:true,
 instance,principal,pinnedGraphDigest:graphDigest,method:'GET',path:endpoint+'?job_id='+jobId};
const body={object:'response',job_id:jobId,flow_id:flowId,session_id:sessionId,status:'completed',has_errors:false,errors:[],warnings:[],globals:{},inputs:{fixture:'not exported'},
 output:{reason:'single',source:component,text:'A short synthetic answer.'},
 outputs:{[component]:{type:'message',status:'completed',content:'A short synthetic answer.',display_name:'Answer'}}
};
const v=(options={})=>check({enabled:true,binding,read:{audit,status:200,body},...options});
const state=(name,options={})=>A.deepEqual(v(options),{state:name});
test('Langflow opt-in, actual original background receipt, fixed POST shape and single-use session',()=>{
 A.deepEqual(check({binding,read:{audit,status:200,body}}),{state:'disabled'});
 for(const patch of [{httpStatus:201},{verifiedOriginal:false},{receipt:{...binding.dispatch.receipt,job_id:flowId}},
  {request:{...binding.dispatch.request,tweaks:{}}},{request:{...binding.dispatch.request,output_ids:[component]}},
  {request:{...binding.dispatch.request,input_value:'another'}},{request:{...binding.dispatch.request,session_id:'other'}},
  {request:{...binding.dispatch.request,mode:'stream'}}]){
    state('awaiting_original_background_receipt',{binding:{...binding,dispatch:{...binding.dispatch,...patch}}});
 }
});
test('Langflow policy binds instance, session isolation, fixed graph and exact original-job GET',()=>{
 for(const patch of [{principal:'other'},{instance:'other'},{pinnedGraphDigest:'b'.repeat(64)},{currentPolicy:false},{dedicatedRuntime:false},{separateStorage:false},{restrictedEgress:false},
   {noToolsOrHostedFallback:false},{singleUseSession:false},{knownRetention:false},{method:'POST'},{path:endpoint+'/pending'},{path:endpoint+'?job_id='+flowId}]){
  state('read_scope_unproven',{read:{audit:{...audit,...patch},status:200,body}});
 }
 for(const patch of [{flow_id:jobId},{job_id:flowId},{session_id:'shared'},{session_id:null}])
  state('original_job_unproven',{read:{audit,status:200,body:{...body,...patch}}});
});
test('Langflow wait, deny, missing and timeout do not release or infer a retry',()=>{
 for(const [status,expected] of [[401,'read_not_authorized'],[403,'read_not_authorized'],[404,'original_job_unavailable'],[410,'original_job_unavailable'],[408,'original_job_unproven'],[500,'original_job_unproven']])
  state(expected,{read:{audit,status,body}});
 for(const [status,expected] of [['queued','queued'],['in_progress','in_progress'],['cancelled','original_job_ended_without_result'],['suspended','waiting_for_human_input']]){
  state(expected,{read:{audit,status:200,body:{object:'job',flow_id:flowId,job_id:jobId,status,
   human_request:{request_id:'not exported',value:'not accepted or shown'}}}});
 }
});
test('Langflow rejects changed execution, ambiguous or mismatching outputs, and unrelated metadata',()=>{
 for(const patch of [{warnings:[{replacement:true}]},{globals:{unexpected:'not exported'}},{has_errors:true},{errors:[{}]}])
  state('execution_review_required',{read:{audit,status:200,body:{...body,...patch}}});
 for(const patch of [{output:{...body.output,reason:'multiple',text:null}},{output:{...body.output,source:'other'}},
  {outputs:{...body.outputs,extra:body.outputs[component]}},{outputs:{[component]:{...body.outputs[component],content:'other'}}},
  {outputs:{[component]:{...body.outputs[component],type:'file'}}},{output:{...body.output,text:'中'.repeat(6000)}}])
  state('awaiting_expected_artifact',{read:{audit,status:200,body:{...body,...patch}}});
});
test('Langflow returns only one matching synthetic text fingerprint, awaiting separate acceptance',()=>{
 const want={state:'awaiting_coordinator_review',artifactDigest:sha(body.output.text)};
 A.deepEqual(v(),want);A.deepEqual(v(),want);
 A(!JSON.stringify(v()).includes(body.output.text));A(!JSON.stringify(v()).includes(jobId));
});
