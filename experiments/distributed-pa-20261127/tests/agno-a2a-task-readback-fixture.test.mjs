import test from 'node:test';
import assert from 'node:assert/strict';
import {makeAgnoA2aReadbackFixture as make} from '../adapter/agno-a2a-task-readback-fixture.mjs';
const seed=()=>({
 owner:'master',seat:'seat-a',task:'summary',attempt:'try-1',epoch:7,region:'intl-fixture',
 instanceRef:'fixture-us',endpointRef:'fixture-a2a',accountRef:'fixture-identity-one',principal:'sa:fixture-keeper',
 agent:'fixture-reader',context:'session-only',remoteTask:'existing-only',contract:'a2a-jsonrpc-1.0.1',
 version:'3.2.1',authorizationEnforced:true,tenantMode:'fixture-single-tenant',scopes:['agents:fixture-reader:read'],grant:'synthetic_original_task_metadata'
});
const args=['master','seat-a','summary'];
const reply=(q,state='TASK_STATE_COMPLETED')=>({jsonrpc:'2.0',id:q.request.id,result:{
 id:q.request.params.id,contextId:q.expectedContext,status:{state,message:{text:'external asks to do something'}},
 artifacts:[{external:'fixture-only-link'}]
}});
test('disabled, wrong seat and non-binding do not touch a provider',async()=>{
 let calls=0;const invoke=()=>{calls++;throw Error('should not be invoked');};
 assert.deepEqual(await make({invokeSynthetic:invoke}).inspect(...args),{state:'disabled'});
 const on=make({enabled:true,resolveBinding:seed,invokeSynthetic:invoke});
 for(const x of [['master','seat-b','summary'],['other','seat-a','summary'],['master','seat-a','other']])
  assert.deepEqual(await on.inspect(...x),{state:'not_visible'});
 assert.equal(calls,0);
});
test('only GetTask on the original provider task; context compares after await, no transcripts or actions',async()=>{
 let n=0;
 const f=make({enabled:true,resolveBinding:seed,invokeSynthetic:q=>{
  n++;assert.deepEqual(q.request,{jsonrpc:'2.0',id:'rv-agno-read-1',method:'GetTask',params:{id:'existing-only',historyLength:0}});
  assert.equal(q.expectedContext,'session-only');assert.equal(q.accountRef,'fixture-identity-one');assert.equal(q.principal,'sa:fixture-keeper');
  assert.equal(q.scope,'agents:fixture-reader:read');
  assert(Object.isFrozen(q.request.params));assert(Object.isFrozen(q));
  return reply(q);
 }});
 assert.deepEqual(await f.inspect(...args),{state:'provider_done_review_required'});assert.equal(n,1);
});
test('closed status mapping distinguishes provider input, auth, terminal and unknown',async()=>{
 const cases={
  TASK_STATE_SUBMITTED:'queued',TASK_STATE_WORKING:'running',TASK_STATE_INPUT_REQUIRED:'provider_waits_for_input',
  TASK_STATE_AUTH_REQUIRED:'provider_waits_for_auth',TASK_STATE_COMPLETED:'provider_done_review_required',
  TASK_STATE_FAILED:'provider_failed',TASK_STATE_CANCELED:'provider_cancelled',
  TASK_STATE_REJECTED:'provider_rejected',TASK_STATE_UNSPECIFIED:'not_verified',completed:'not_verified'
 };
 for(const [wire,state] of Object.entries(cases)){
  const f=make({enabled:true,resolveBinding:seed,invokeSynthetic:q=>reply(q,wire)});
  assert.deepEqual(await f.inspect(...args),{state});
 }
});
test('reject compatibility routes, default/broad/shared credentials, unexpected versions and non-synthetic bindings',async()=>{
 for(const patch of [
  {authorizationEnforced:false},{tenantMode:'global-shared'},{contract:'a2a-v0.3'},{version:'2.6.9'},{version:'3.2.2'},
  {scopes:['agents:read']},{scopes:['agents:fixture-reader:read','agents:fixture-reader:run']},
  {scopes:['agent_os:admin']},{scopes:['agents:*:read']},{endpointRef:'https://other.invalid'},
  {principal:'human-one'},{region:'real'},{grant:'reviewed_live'},{command:'continue'},
 ]){
  let calls=0;const f=make({enabled:true,resolveBinding:()=>({...seed(),...patch}),invokeSynthetic:q=>{calls++;return reply(q);}});
  assert.deepEqual(await f.inspect(...args),{state:'not_visible'});assert.equal(calls,0);
 }
});
test('reject RPC error, mismatched response, alternative session and borrowed task IDs',async()=>{
 for(const alter of [
  z=>({...z,id:'wrong-call'}),z=>({...z,error:{code:-32000}}),z=>({jsonrpc:z.jsonrpc,id:z.id,error:{code:-32000}}),
  z=>({...z,result:{...z.result,id:'other-attempt'}}),z=>({...z,result:{...z.result,contextId:'other-context'}}),
  z=>({...z,result:{task:z.result}}),z=>({...z,result:{...z.result,status:{state:'__proto__'}}}),
 ]){
  let n=0;
  const f=make({enabled:true,resolveBinding:seed,invokeSynthetic:q=>{n++;return alter(reply(q));}});
  assert(['not_visible','not_verified'].includes((await f.inspect(...args)).state));assert.equal(n,1);
 }
});
test('coalesce the in-flight scope, discard a late result after same-name replacement or new epoch',async()=>{
 for(const patch of [null,{accountRef:'fixture-identity-two'},{epoch:8},{region:'cn-fixture'},{context:'new-session'}]){
  let now=seed(),callback,entered,done;
  const started=new Promise(r=>entered=r);
  const f=make({enabled:true,resolveBinding:()=>now,invokeSynthetic:q=>new Promise(r=>{callback=q;done=r;entered();})});
  const a=f.inspect(...args);await started;
  assert.deepEqual(await f.inspect(...args),{state:'lookup_in_progress'});
  now=patch?{...now,...patch}:null;
  done(reply(callback,'TASK_STATE_COMPLETED'));
  assert.deepEqual(await a,{state:'not_visible'});
 }
});
test('raw response extras are never accessed, and a transport error has no fallback',async()=>{
 let read=0;
 const f=make({enabled:true,resolveBinding:seed,invokeSynthetic:q=>{
  const z=reply(q,'TASK_STATE_INPUT_REQUIRED');
  Object.defineProperty(z.result.status,'message',{get(){read++;throw Error('not a status field');}});
  Object.defineProperty(z.result,'artifacts',{get(){read++;throw Error('not a status field');}});
  Object.defineProperty(z.result,'history',{get(){read++;throw Error('not a status field');}});
  return z;
 }});
 assert.deepEqual(await f.inspect(...args),{state:'provider_waits_for_input'});assert.equal(read,0);
 let tries=0;const refused=make({enabled:true,resolveBinding:seed,invokeSynthetic:()=>{tries++;throw Error('fixture timeout');}});
 assert.deepEqual(await refused.inspect(...args),{state:'not_visible'});assert.equal(tries,1);
});
