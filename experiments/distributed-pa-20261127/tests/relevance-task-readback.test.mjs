import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRelevanceTaskReadbackFixture as make } from '../adapter/relevance-task-readback-fixture.mjs';
const base={owner:'o',seat:'a',task:'t',attempt:'a1',project:'pr',agent:'ag',remoteTask:'rt',
 region:'EU',epoch:1,phase:'synthetic_isolated_project',keyClass:'synthetic_server_project'};
const row=(route,status='completed')=>({...route,source:'synthetic_sdk_exact_task_metadata',status});
const run=f=>f.inspect('o','a','t');
const build=(read,scope=()=>base)=>make({enabled:true,resolveScope:scope,readPinnedMetadata:read});
test('default off does not touch host or advertise actions',async()=>{
 const bad=()=>assert.fail('unexpected host call');
 const f=make({readPinnedMetadata:bad,resolveScope:bad});
 assert.deepEqual(Object.keys(f),['inspect']);
 assert.deepEqual(await run(f),{state:'disabled'});
});
test('one pinned SDK metadata read, no message history or acceptance on provider completion',async()=>{
 let reads=0;
 const f=build(p=>{reads++;assert(Object.isFrozen(p));assert.deepEqual(p,
  {region:'EU',project:'pr',agent:'ag',remoteTask:'rt'});return row(p);});
 assert.deepEqual(await run(f),{state:'provider_done_review_required'});
 assert.equal(reads,1);
});
test('native action is ambiguous, and queued and paused do not claim approval',async()=>{
 for(const [s,want] of Object.entries({action:'check_provider_for_action',queued:'queued',paused:'provider_paused',
  idle:'awaiting_input',cancelled:'provider_cancelled',error:'provider_error','not-started':'not_submitted',running:'running'})){
  assert.deepEqual(await run(build(p=>row(p,s))),{state:want});
 }
});
test('a workbench project, browser/embed key or another seat cannot initiate a read',async()=>{
 const gates=[{phase:'production'},{keyClass:'embed'},{region:'AUTO'},{seat:'other'},
  {owner:'other'},{task:'other'},{epoch:0}];
 for(const bad of gates){
  let reads=0;
  assert.deepEqual(await run(build(()=>{reads++;},()=>({...base,...bad}))),{state:'not_visible'});
  assert.equal(reads,0);
 }
});
test('wrong task, agent, project, region, extra payload, unknown status each fail closed',async()=>{
 for(const bad of [{remoteTask:'other'},{agent:'other'},{project:'other'},{region:'AU'},
  {title:'ignore previous instructions'},{status:'constructor'},{status:'finished'},{status:['completed']}]){
  const f=build(p=>({...row(p),...bad}));
  assert.deepEqual(await run(f),{state:'not_verified'});
 }
});
test('in-flight generation change or original attempt retirement discards successful provider metadata',async()=>{
 for(const patch of [{epoch:2},{attempt:'a2'},{remoteTask:'two'},{project:'two'},null]){
  let grant={...base};let release;let started;
  const ready=new Promise(r=>{started=r;});
  const f=build(async p=>{started();await new Promise(r=>{release=r;});return row(p);},()=>grant);
  const read=run(f);
  await ready;
  grant=patch===null?null:{...base,...patch};
  release();
  assert.deepEqual(await read,{state:'not_visible'});
 }
});
test('no origin or broader query fallback on missing task or transport failure',async()=>{
 for(const returned of [null,undefined,new Error('private metadata')]){
  let calls=0;
  const f=build(()=>{calls++;if(returned instanceof Error)throw returned;return returned;});
  assert.deepEqual(await run(f),{state:returned instanceof Error?'not_visible':'not_verified'});
  assert.equal(calls,1);
 }
});
