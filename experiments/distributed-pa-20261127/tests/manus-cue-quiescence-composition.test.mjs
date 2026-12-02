import test from 'node:test';
import A from 'node:assert/strict';
import {makeCueAdapter} from '../adapter/manus-cue.mjs';
import {createCueQuiescenceFixture} from '../adapter/manus-cue-quiescence-fixture.mjs';
const b={owner:'fixture-owner',seat:'fixture-east',task:'fixture-brief',attempt:'fixture-run',region:'fixture-intl',
 epoch:1,agent:'fixture-cue',main:'fixture-main',originMessage:'fixture-message'};
test('existing exact delivery lookup feeds task review states without any dispatch or sibling discovery',async()=>{
 const calls=[];
 const adapter=makeCueAdapter({credential:{kind:'trusted-oauth',value:'synthetic-no-valid-credential'},bindings:[
  {agentId:b.agent,threadId:b.main,dedicated:true,ownedByCredential:true,regionVerified:true}
 ],fetcher:async (url,init)=>{
  const u=new URL(url);calls.push({path:u.pathname,method:init.method});
  A.equal(u.pathname,'/v2/task.listMessages');A.equal(u.searchParams.get('task_id'),b.main);A.equal(init.method,'GET');
  return Response.json({ok:true,task_id:b.main,has_more:false,messages:[
   {id:'fixture-unrelated',type:'user_message',user_message:{content:'[rivule-attempt:fixture-wrong]\npublic brief'}},
   {id:b.originMessage,type:'user_message',user_message:{content:'[rivule-attempt:fixture-run]\npublic brief'}}]});
 }});
 const read=await adapter.observe({agentId:b.agent,attemptRef:b.attempt,approvedText:'public brief'});
 A.equal(read.nextCursor,null);
 // The previous adapter also emits a cursor. The readback bridge projects only the exact original receipt.
 const origin={state:read.state,messageId:read.messageId};
 const proof={...b,target:'fixture-child',correlation:'exact-child',observedAt:10};
 const s=createCueQuiescenceFixture({enabled:true,clock:()=>11,verifyCorrelation:(p,m,o)=>p.target===m.id&&o.messageId===b.originMessage});
 const detail={ok:true,task:{id:proof.target,task_type:'agent_subtask',status:'stopped',has_running_background_jobs:true}};
 A.equal(s.classify(b,proof,origin,detail).state,'provider_background_work_running');
 A.equal(s.classify(b,proof,origin,{...detail,task:{...detail.task,has_running_background_jobs:false}}).state,'exact_child_stopped_needs_review');
 A.deepEqual(calls,[{path:'/v2/task.listMessages',method:'GET'}]);
});
