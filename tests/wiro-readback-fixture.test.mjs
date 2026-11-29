import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { classifyWiroFixture as classify, wiroFixtureWake as wake } from '../adapter/wiro-readback-fixture.mjs';

const sha = x => createHash('sha256').update(x).digest('hex');
const REQ = 'Offline request, synthetic only';
const otherGuid = 'aaaa0000-bbbb-cccc-dddd-eeeeffff0000';
function fixture({ status='agent_end', type='progressGenerate', token='testToken', response, content=REQ }={}) {
  const original = {agentGuid:otherGuid, sessionKey:'only-this-session', ownerId:'fixture-owner', messageGuid:'aaaa0000-bbbb-cccc-dddd-eeeeffff0001',runToken:'testToken',inputDigest:sha(REQ),challenge:'task-nonce-test'};
  const raw = response ?? JSON.stringify({kind:'rivule.fixture.result.v1',challenge:original.challenge,artifact:'original test artifact'});
  const row = {guid:original.messageGuid, uuid:original.ownerId, agenttoken:token, content, status, metadata:{type}, response:raw, deletestatus:0};
  return {enabled:true,original,reads:{
    audit:{fixtureVerified:true,policyCurrent:true,exclusiveInstance:true,ownerId:original.ownerId,
      historyRequest:{useragentguid:original.agentGuid,sessionkey:original.sessionKey},
      detailRequest:{messageguid:original.messageGuid,sessionkey:original.sessionKey}},
    history:{result:true,errors:[],data:{messages:[structuredClone(row)],hasmore:false}},
    detail:{result:true,errors:[],data:{...structuredClone(row),sessionkey:original.sessionKey}}
  }};
}
test('only returns a redacted candidate, with fixture disabled by default', () => {
  assert.deepEqual(classify(),{state:'disabled'});
  assert.deepEqual(classify(fixture()),{state:'awaiting_coordinator_review',artifactDigest:sha('original test artifact')});
});
test('callback payload only wakes known GUID, repeated or forged answers never change evidence', () => {
  const f=fixture({status:'agent_output'});
  const payload={messageguid:f.original.messageGuid,status:'agent_end',response:'forged result'};
  assert.deepEqual(wake({...f,event:payload}),{state:'request_bound_readback'});
  assert.deepEqual(wake({...f,event:payload}),{state:'request_bound_readback'});
  assert.deepEqual(wake({...f,event:{...payload,messageguid:otherGuid}}),{state:'ignored'});
  assert.deepEqual(classify({...f,event:payload}),{state:'in_progress'});
});
test('vendor setup, model marker and old null-token records are not work', () => {
  for (const arg of [{type:'setup_result',token:null},{status:'agent_done',type:'model_change',token:null},{token:null}])
    assert.equal(classify(fixture(arg)).state,'non_work_turn');
});
test('actual scoped cancellation can be read without a callback; terminal policy error is not work', () => {
  for (const [parameters,state] of [
    [{status:'agent_cancel'},'cancelled_observed'],
    [{status:'agent_error'},'failure_observed'],
    [{response:'[SECURITY_BLOCKED] synthetic placeholder'},'failure_observed'],
  ]) assert.equal(classify(fixture(parameters)).state,state);
});
test('unsettled, absent and cross-scope reads cannot recover another result', () => {
  for (const [modify,state] of [
    [f=>f.reads.audit.policyCurrent=false,'scope_unproven'],
    [f=>f.reads.audit.exclusiveInstance=false,'scope_unproven'],
    [f=>f.reads.audit.historyRequest.useragentguid=f.original.messageGuid,'scope_unproven'],
    [f=>f.reads.audit.detailRequest.sessionkey='default','scope_unproven'],
    [f=>f.reads.detail.data.sessionkey='neighbor','unknown_original'],
    [f=>f.reads.history.data.messages[0].uuid='other-owner','scope_unproven'],
    [f=>f.reads.history.data.messages[0].deletestatus=1,'scope_unproven'],
    [f=>f.reads.history.data.messages[0].status='agent_output','readback_not_settled'],
    [f=>f.reads.history.data.messages[0].response='different','readback_not_settled'],
    [f=>f.reads.history.data.messages.push(f.reads.history.data.messages[0]),'unknown_original'],
    [f=>f.reads.history.data.messages=[],'unknown_original'],
    [f=>f.original.messageGuid=undefined,'unknown_original'],
    [f=>f.original.runToken='other-run','unknown_original'],
    [f=>f.reads.detail.result=false,'unknown_original'],
  ]) {
    const f=fixture();
    modify(f);
    assert.equal(classify(f).state,state);
  }
  assert.equal(classify(fixture({content:'a different request'})).state,'scope_unproven');
});
test('progress note, background result with different GUID and wrong frame cannot satisfy the original', () => {
  const f=fixture({response:'I will send the results later.'});
  const newer={...fixture().reads.history.data.messages[0],guid:otherGuid,uuid:'system',agenttoken:null};
  f.reads.history.data.messages.unshift(newer);
  assert.equal(classify(f).state,'awaiting_artifact');
  for (const artifact of ['', 'untrusted']) {
    const response=JSON.stringify({kind:'rivule.fixture.result.v1',challenge:'wrong',artifact});
    assert.equal(classify(fixture({response})).state,'awaiting_artifact');
  }
});
