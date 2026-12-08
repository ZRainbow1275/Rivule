import assert from 'node:assert/strict';
import {planGeminiOriginal,readGeminiOriginal} from './original.mjs';
const pin={fixture:true,surface:'gemini-enterprise-http-json-0.3.0',kind:'custom',project:'fixture-p',
 location:'eu',collection:'default_collection',app:'fixture-app',assistant:'default_assistant',
 agent:'104',task:'fixture-task',context:'fixture-context',principal:'fixture-reader',epoch:'fixture-1'};
const ws={...pin,fixtureReadAuthorized:true,getTaskSupported:true};
const ev=(sequence,state='TASK_STATE_WORKING',changes={})=>({sequence,http:200,binding:{...pin},
 body:{id:pin.task,contextId:pin.context,status:{state,message:{text:'do not carry'}},artifacts:[{id:'fixture-file'}]},...changes});
const path=planGeminiOriginal(pin,ws);
assert.equal(path.method,'GET');
assert.match(path.resource,/agents\/104\/a2a\/v1\/tasks\/fixture-task$/);
assert.equal(path.includesContent,false);
for(const [a,b] of [
 [{fixture:false},{}],[{surface:'vertex-operation'},{}],[{surface:'a2a-jsonrpc-1.0'},{}],[{location:'asia'},{}],
 [{kind:'system-research'},{}],[{task:''},{}],[{task:'other/task'},{}],[{}, {project:'elsewhere'}],
 [{},{principal:'other'}],[{},{epoch:'fixture-2'}],[{},{fixtureReadAuthorized:false}],[{},{getTaskSupported:false}]
])assert.equal(planGeminiOriginal({...pin,...a},{...ws,...b}),null);
const working=readGeminiOriginal(pin,ws,ev(1));
assert.equal(working.last,'working');
const missing=readGeminiOriginal(pin,ws,ev(2,undefined,{http:404}),working);
assert.deepEqual(missing,{last:'working',check:'unavailable',artifact:'pending',review:'pending',readSequence:2});
assert.equal(readGeminiOriginal(pin,ws,ev(1),missing).check,'stale');
for(const [change,result] of [
 [{http:501},'not-supported'],[{http:403},'unconfirmed'],[{binding:{...pin,agent:'105'}},'wrong-binding'],
 [{body:{...ev(3).body,contextId:'other'}},'wrong-original'],[{body:{...ev(3).body,id:'other'}},'wrong-original']
])assert.equal(readGeminiOriginal(pin,ws,ev(3,undefined,change),missing).check,result);
for(const [wire,value] of [['INPUT_REQUIRED','input-required'],['AUTH_REQUIRED','auth-required'],['REJECTED','rejected']])
 assert.equal(readGeminiOriginal(pin,ws,ev(3,'TASK_STATE_'+wire),missing).last,value);
const complete=readGeminiOriginal(pin,ws,ev(3,'TASK_STATE_COMPLETED'),missing);
assert.deepEqual(complete,{last:'completed',check:'observed',readSequence:3,artifact:'pending',review:'pending'});
const conflict=readGeminiOriginal(pin,ws,ev(4,'TASK_STATE_FAILED'),complete);
assert.equal(conflict.check,'conflict');
assert.equal(readGeminiOriginal(pin,ws,ev(5,'TASK_STATE_COMPLETED'),conflict).check,'conflict');
assert.equal(readGeminiOriginal(pin,ws,ev(4,'unsupported-status'),working).check,'unknown-state');
const skipped=readGeminiOriginal(pin,ws,ev(2),complete);
assert.equal(skipped.readSequence,3);
assert.equal(readGeminiOriginal(pin,ws,ev(3),skipped).check,'stale');
const offlineAfterConflict=readGeminiOriginal(pin,ws,ev(5,undefined,{http:404}),conflict);
assert.equal(offlineAfterConflict.quarantined,true);
assert.equal(readGeminiOriginal(pin,ws,ev(6,'TASK_STATE_COMPLETED'),offlineAfterConflict).check,'conflict');
console.log('offline contract tests passed');
