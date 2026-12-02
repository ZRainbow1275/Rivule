import test from 'node:test';
import assert from 'node:assert/strict';
import {createDustTurnReadbackFixture} from '../adapter/dust-turn-readback-fixture.mjs';
const source={seat:'fixture-seat',workspace:'fixture-ws',region:'fixture-intl',task:'fixture-task',attempt:'fixture-attempt',epoch:1,agent:'fixture-agent',conversation:'fixture-conv',userMessage:'fixture-message'};
const r=(kind,sourceType='stream')=>({...source,kind,source:sourceType,observedAt:849000});
const p=createDustTurnReadbackFixture({enabled:true,clock:()=>850000}).project;
test('disabled is inert; no return value authorizes submission',()=>{
 assert.deepEqual(createDustTurnReadbackFixture().project(new Proxy({}, {get(){throw Error('touched');}})),{state:'disabled',readback:'none'});
 assert.deepEqual(p({...source,conversation:null,userMessage:null}),{state:'post_uncertain',readback:'manual'});
 assert.equal(p({...source,userMessage:null},[r('agent_message_success')]).state,'insufficient_locator');
 assert.equal(p({...source,region:'fixture-foreign'},[]).state,'unbound');
});
test('action success and generation tokens show return pending',()=>{
 assert.deepEqual(p(source,[r('agent_action_success'),r('generation_tokens')]),{state:'posted_waiting',readback:'same_message_only'});
});
test('reconnect reads only same original turn; not found is inconclusive',()=>{
 assert.deepEqual(p(source,[r('not_found','history')]),{state:'readback_inconclusive',readback:'same_message_only'});
 assert.deepEqual(p(source,[r('not_found','history'),r('answer_observed','history')]),{state:'turn_answer_observed',readback:'none'});
 assert.deepEqual(p(source,[r('agent_message_success'),r('agent_message_success')]),{state:'turn_answer_observed',readback:'none'});
});
test('conversation success cannot stand for a different turn, seat or epoch',()=>{
 for(const k of ['seat','workspace','region','task','attempt','epoch','agent','conversation','userMessage'])
  assert.equal(p(source,[{...r('agent_message_success'),[k]:k==='epoch'?2:'fixture-other'}]).state,'posted_waiting',k);
});
test('stale, future, foreign or payload-bearing rows earn no board badge',()=>{
 for(const bad of [{observedAt:1},{observedAt:850001},{source:'fixture-webhook'},{body:'never read'},{kind:'pod_task_done'}])
  assert.equal(p(source,[{...r('agent_message_success'),...bad}]).state,'posted_waiting');
 const a=r('generation_tokens');Object.defineProperty(a,'kind',{get(){throw Error('read')}});
 assert.equal(p(source,[a]).state,'posted_waiting');
});
test('contradictory terminal evidence stays held in either ordering',()=>{
 const a=r('agent_message_success'),b=r('error_observed','history');
 assert.equal(p(source,[b]).state,'turn_error_observed');
 for (const v of [[a,b],[b,a]]) assert.deepEqual(p(source,v),{state:'conflicting_turn_evidence',readback:'same_message_only'});
});
test('over-cap and invalid time hold without examining payload',()=>{
 assert.deepEqual(p(source,new Array(33).fill(r('agent_message_success'))),{state:'observation_invalid',readback:'none'});
 assert.equal(createDustTurnReadbackFixture({enabled:true,clock:()=>NaN}).project(source,[r('agent_message_success')]).state,'observation_invalid');
});
