import test from 'node:test';
import assert from 'node:assert/strict';
import {makeN8nExecutionReadbackFixture} from '../adapter/n8n-execution-readback-fixture.mjs';
const fixture={
 owner:'fixture-owner',seat:'fixture-east',task:'fixture-report',attempt:'fixture-attempt',epoch:2,
 region:'cn-fixture',instance:'fixture-instance-cn',profile:'fixture-key-read',workflowId:'fixture-workflow',executionId:'9187'
};
const prove=q=>({...q,source:'synthetic_host_scope_check',keyClass:'scoped_api_key',version:'2.14.0',scopes:['execution:read'],projectRoleRead:true,workflowAllowed:true});
const response=(id='9187',workflowId='fixture-workflow',status='success')=>({statusCode:200,body:{id,workflowId,status}});
function make(o={}){
 let state={calls:[],loads:0,proofs:0,binding:{...fixture}};
 const f=makeN8nExecutionReadbackFixture({enabled:o.enabled!==false,
   resolveBinding:(...args)=>{state.loads++;return o.load?o.load(state,...args):state.binding},
   verifyCapability:q=>{state.proofs++;return o.cap?o.cap(q,state):prove(q)},
   invokeSynthetic:q=>{state.calls.push(q);return o.run?o.run(q,state):response()}
 });
 state.inspect=(owner=fixture.owner,seat=fixture.seat,task=fixture.task)=>f.inspect(owner,seat,task);
 return state;
}
const result=(x,state)=>assert.deepEqual(x,{state});
test('disabled by default; enabled is explicit and does not resolve credentials',async()=>{
 const r=makeN8nExecutionReadbackFixture();result(await r.inspect(), 'disabled');
 const m=make({enabled:false});result(await m.inspect(),'disabled');
 assert.deepEqual([m.loads,m.proofs,m.calls.length],[0,0,0]);
});
test('known success uses exactly one metadata GET; never acceptance or output',async()=>{
 const m=make();const x=await m.inspect();result(x,'provider_done_artifact_required');
 assert(Object.isFrozen(x));
 assert.deepEqual(m.calls,[{
  source:'synthetic_n8n_execution_metadata',instance:fixture.instance,profile:fixture.profile,region:fixture.region,
  workflowId:fixture.workflowId,epoch:fixture.epoch,version:'2.14.0',
  request:{method:'GET',path:'/api/v1/executions/9187',query:{includeData:false},redirect:'reject'}
 }]);
 assert.equal(m.proofs,2);
});
test('matches eight exact status enums; deprecated finished and waitTill never authorize',async()=>{
 const states={
  new:'provider_queued',running:'provider_running',waiting:'provider_waiting_do_not_resume',
  success:'provider_done_artifact_required',error:'provider_failed',crashed:'provider_crashed',
  canceled:'provider_cancelled',unknown:'not_verified',cancelled:'not_verified'
 };
 for(const [raw,label]of Object.entries(states)){
  const m=make({run:()=>{const o=response(fixture.executionId,fixture.workflowId,raw);return {...o,body:{...o.body,finished:true,waitTill:'ignore'}}}});
  result(await m.inspect(),label);assert.equal(m.calls.length,1);
 }
});
test('same ID from a different workflow is not visible; no other account discovered',async()=>{
 for(const r of [response('9188'),response('9187','fixture-other'),response(9187),response('9187',null)]){
  const m=make({run:()=>r});result(await m.inspect(),'not_visible');assert.equal(m.calls.length,1);
 }
 const m=make();result(await m.inspect(fixture.owner,'fixture-west'),'not_visible');
 result(await m.inspect('fixture-other'),'not_visible');result(await m.inspect(fixture.owner,fixture.seat,'fixture-other'),'not_visible');
 assert.equal(m.calls.length,0);assert.equal(m.proofs,0);
});
test('fails before GET on wrong/overbroad scopes, version, or ACL',async()=>{
 for(const diff of [{scopes:['execution:read','execution:retry']},{scopes:['execution:list']},{scopes:['execution:*']},
    {scopes:['execution:read','workflow:read']},{keyClass:'unrestricted'},{version:'2.13.9'},
    {version:'3.0.0'},{version:'2.14.0-beta'},{projectRoleRead:false},{workflowAllowed:false},{epoch:99},
    {instance:'fixture-other'},{region:'intl-fixture'},{profile:'fixture-other'},{workflowId:'fixture-other'}]){
  const m=make({cap:q=>({...prove(q),...diff})});
  result(await m.inspect(),'scope_not_verified');assert.equal(m.calls.length,0);
 }
});
test('permission and assignment are rechecked beyond the first read',async()=>{
 const before=make({cap:(q,s)=>{s.binding={...s.binding,epoch:3};return prove(q)}});
 result(await before.inspect(),'not_visible');assert.equal(before.calls.length,0);
 const after=make({run:(q,s)=>{s.binding={...s.binding,region:'intl-fixture'};return response()}});
 result(await after.inspect(),'not_visible');assert.equal(after.calls.length,1);
 const revoke=make({cap:(q,s)=>({...prove(q),workflowAllowed:s.calls.length===0})});
 result(await revoke.inspect(),'not_visible');assert.equal(revoke.calls.length,1);
});
test('missing/pruned/forbidden do not expose a new selector; throttling never retries',async()=>{
 for(const [code,expected]of [[401,'not_visible'],[403,'not_visible'],[404,'not_visible'],[429,'provider_rate_limited'],[302,'not_verified'],[500,'not_verified']]){
   const m=make({run:()=>({statusCode:code,body:{problem:'sensitive'}})});
   result(await m.inspect(),expected);assert.equal(m.calls.length,1);
 }
});
test('strips payload even if other fields look like a successful artifact',async()=>{
 for(const k of ['data','workflowData','customData','annotation']){
  const m=make({run:()=>{const r=response();Object.defineProperty(r.body,k,{get(){assert.fail('do not touch payload')}});return r}});
  result(await m.inspect(),'unexpected_execution_details');
 }
 const m=make({run:()=>{const r=response();Object.defineProperty(r.body,'note',{get(){assert.fail('do not read arbitrary field')}});return r}});
 result(await m.inspect(),'provider_done_artifact_required');
});
test('never invokes tampered bindings, forced mode, or path fragments',async()=>{
 for(const extra of [{executionId:'../other'},{executionId:'00001'},{executionId:'300/stop'},
  {instance:'https://one.invalid'},{endpoint:'fixture-extra'},{includeData:true},{epoch:-1}]){
  const m=make({load:()=>({...fixture,...extra})});result(await m.inspect(),'not_visible');assert.equal(m.calls.length,0);
 }
});
test('concurrent read on same attempt does not open a second request; later authorized read still works',async()=>{
 let finish,start;
 const began=new Promise(r=>start=r);
 const m=make({run:()=>new Promise(r=>{finish=r;start()})});
 const first=m.inspect();await began;
 result(await m.inspect(),'lookup_in_progress');assert.equal(m.calls.length,1);
 finish(response());result(await first,'provider_done_artifact_required');
 const later=m.inspect();while(m.calls.length<2)await new Promise(r=>setImmediate(r));
 finish(response(fixture.executionId,fixture.workflowId,'waiting'));result(await later,'provider_waiting_do_not_resume');
});
test('no process-local admission state is required for cold read and read errors leave no permit',async()=>{
 const failure=make({run:()=>{throw Error('request failed')}});
 result(await failure.inspect(),'not_visible');result(await failure.inspect(),'not_visible');
 assert.equal(failure.calls.length,2);
 const fresh=make();result(await fresh.inspect(),'provider_done_artifact_required');
 assert.equal(fresh.calls.length,1);
});
