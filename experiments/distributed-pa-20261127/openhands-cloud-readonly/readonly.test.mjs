import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { observeOriginal, planOriginalRead } from './readonly.mjs';

const original={accountKey:'fixture-account',workspaceKey:'fixture-workspace',grantRevision:2,
  conversationId:'fixture-conversation-41',surface:'openhands-cloud-conversation'};
const current={...original,allowMetadataRead:true};
const meta={conversation_id:original.conversationId, status:'RUNNING',runtime_status:'STATUS$READY'};
const observe=(response,getCurrent=()=>current)=>observeOriginal({original,getCurrent,fixtureTransport:async()=>response});

test('one fixed read, no listing, trajectory or supplied URL',async()=>{
  let calls=0;
  const got=await observeOriginal({original:{...original,url:'https://fixture.invalid'},
    getCurrent:()=>current,fixtureTransport:async plan=>{
    calls++;
    assert.deepEqual(plan,{method:'GET',url:'https://app.all-hands.dev/api/conversations/fixture-conversation-41',
        redirect:'error',credentialSlot:'verified-session-key',transport:'fixture-only'});
    return {status:200,body:meta};
  }});
  assert.equal(calls,1);
  assert.equal(got.observation.agentExecution,'unconfirmed');
});
test('wrong account, partition, grant revision, surface, or unsafe original ID stays closed',()=>{
  for (const x of [{accountKey:'other'},{workspaceKey:'other'},{grantRevision:3},{surface:'self-hosted'},
    {allowMetadataRead:false},{conversationId:'other'}]) assert.equal(planOriginalRead(original,{...current,...x}),null);
  const unsafe={...current,conversationId:'a/../settings'};
  assert.equal(planOriginalRead(unsafe,unsafe),null);
});
test('original ID in the body must match even for a same-scope request',async()=>{
  const v=await observe({status:200,body:{...meta,conversation_id:'fixture-other'}});
  assert.deepEqual(v,{outcome:'wrong-original',observation:null});
});
test('403, 404, redirect, limit and null are separate; unused bodies never leave the boundary',async()=>{
  const expected=[[403,'authorization-required'],[404,'not-observed'],[307,'redirect-refused'],[429,'rate-limited'],[500,'unavailable']];
  for (const [status,outcome] of expected) assert.deepEqual(await observe({
    status,get body(){ throw new Error('body must not be accessed'); },
  }),{outcome,observation:null});
  assert.equal((await observe({status:200,body:null})).outcome,'not-observed');
});
test('revocation during read drops the prior response',async()=>{
  let authorized=true;
  const got=await observeOriginal({original,getCurrent:()=>({...current,allowMetadataRead:authorized}),
    fixtureTransport:async()=>{authorized=false;return {status:200,body:meta};}});
  assert.deepEqual(got,{outcome:'scope-changed',observation:null});
});
test('read errors are generic and do not write a replacement action',async()=>{
  let calls=0;
  const got=await observeOriginal({original,getCurrent:()=>current,fixtureTransport:async()=>{
    calls++;throw new Error('fixture-secret-error-body');
  }});
  assert.deepEqual(got,{outcome:'unavailable',observation:null});
  assert.equal(calls,1);
});
test('runtime stopped or ready, dangling PR or unknown states never turn into accepted task',async()=>{
  for (const [status,runtime_status] of [['STOPPED','STATUS$STOPPED'],['RUNNING','STATUS$ERROR_RUNTIME_DISCONNECTED'],
    ['STARTING','STATUS$READY'],['fixture-token-like-string','STATUS$READY']]) {
      const {observation:o}=await observe({status:200,body:{...meta,status,runtime_status,pr_number:[1]}});
      assert.equal(o.agentExecution,'unconfirmed'); assert.equal(o.artifact,'unverified');
      assert.equal(o.humanAcceptance,'unchanged'); assert.equal(o.delivery,'unchanged');
      if (!['STOPPED','RUNNING','STARTING'].includes(status)) assert.equal(o.conversationState,null);
    }
  assert.equal((await observe({status:200,body:{...meta,status:'unknown',runtime_status:'unknown'}})).outcome,'unrecognized-state');
});
test('body credentials, titles, repo/PR and arbitrary strings are absent from display and cold persisted bytes',async()=>{
  const fixtureMarker='SYNTHETIC-SHOULD-NEVER-APPEAR-c3f961';
  const dir=mkdtempSync(join(tmpdir(),'rivule-openhands-fixture-')); const path=join(dir,'observed.sqlite');
  try {
    const snapshot=await observe({status:200,body:{...meta,session_api_key:fixtureMarker,title:fixtureMarker,
      selected_repository:fixtureMarker,url:fixtureMarker,last_updated_at:fixtureMarker,pr_number:[1942],
      unknown:{nested:fixtureMarker}}});
    assert.deepEqual(snapshot.observation,{conversationState:'RUNNING',runtimeState:'STATUS$READY',
      agentExecution:'unconfirmed',artifact:'unverified',humanAcceptance:'unchanged',delivery:'unchanged'});
    const journal=new DatabaseSync(path); journal.exec('CREATE TABLE mocked_metadata(snapshot TEXT NOT NULL)');
    journal.prepare('INSERT INTO mocked_metadata VALUES (?)').run(JSON.stringify(snapshot));journal.close();
    assert.equal(readFileSync(path).includes(fixtureMarker),false);
    const reopened=new DatabaseSync(path,{readOnly:true});
    assert.deepEqual(JSON.parse(reopened.prepare('SELECT snapshot FROM mocked_metadata').get().snapshot),snapshot);
    reopened.close();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('late result cannot follow a mutable selection to a different conversation',async()=>{
  const moving={...original};
  let now=current;
  const v=await observeOriginal({original:moving,getCurrent:()=>now,fixtureTransport:async()=>{
    moving.conversationId='fixture-conversation-42';
    now={...current,conversationId:moving.conversationId};
    return {status:200,body:{...meta,conversation_id:moving.conversationId}};
  }});
  assert.equal(v.outcome,'scope-changed');
  assert.equal(planOriginalRead({...original,conversationId:'fixture\n'},{...current,conversationId:'fixture\n'}),null);
});
