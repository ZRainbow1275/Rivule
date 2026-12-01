import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeCozeDeploymentLifecycleFixture } from '../adapter/coze-ai-deployment-lifecycle-fixture.mjs';
const v={
 owner:'fixture-owner', seat:'fixture-seat',task:'fixture-task',remoteTask:'a'.repeat(32),
 deployment:'fixture-original',generation:1,endpoint:'fixture-endpoint',
 credentialRef:'fixture-token-ref',deadline:1000,region:'cn-fixture'
};
const intent='explicit_lookup_with_possible_keepalive';
const request=(d={})=>({owner:v.owner,seat:v.seat,task:v.task,intent,grant:{...v,nonce:'fixture-nonce',expires:900,intent},...d});
function setup(o={}){
 const seen={resolve:0,claim:0,probe:0}, ctl={bound:v,now:500,out:{status:'running'}};
 const api=makeCozeDeploymentLifecycleFixture({
  enabled:true,now:()=>ctl.now,resolveBinding:()=>{seen.resolve++;return ctl.bound;},
  claimOnce:()=>{seen.claim++;return true;},
  probeSynthetic:x=>{seen.probe++;seen.last=x;return ctl.out;},...o
 });return {api,seen,ctl};
}
test('default disabled; automatic polling, board refresh, schedule and silent reconnect never resolve or read',async()=>{
 assert.equal((await makeCozeDeploymentLifecycleFixture().inspect(request())).state,'disabled');
 const {api,seen}=setup();
 for(const mode of ['poll','board_refresh','background_schedule','reconnect',undefined])
  assert.equal((await api.inspect(request({intent:mode}))).state,'blocked_automatic_keepalive');
 assert.deepEqual(seen,{resolve:0,claim:0,probe:0});
});
test('exact old binding and short one-use explicit effect; no GET for another seat, expired grant, or local deadline',async()=>{
 const {api,seen,ctl}=setup();
 for(const d of [{generation:2},{remoteTask:'b'.repeat(32)},{expires:500},{expires:1001},{intent:'read-status'},{credentialRef:'fixture-other-token'}])
  assert.equal((await api.inspect(request({grant:{...request().grant,...d}}))).state,'needs_specific_lookup_consent');
 assert.equal((await api.inspect(request({seat:'fixture-other'}))).state,'not_visible');
 ctl.now=1000;
 assert.equal((await api.inspect(request())).state,'local_deadline_elapsed_unverified');
 assert.equal(seen.claim,0);assert.equal(seen.probe,0);
});
test('one compare-and-consume shared by concurrent and cold-restored tabs; pending never resubmits',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'rv-coze-once-'));
 const dbPath=join(dir,'permits.db');let a,b,c;
 try{
  a=new DatabaseSync(dbPath);a.exec('CREATE TABLE used(k TEXT PRIMARY KEY)');
  b=new DatabaseSync(dbPath);
  const claim=db=>key=>db.prepare('INSERT OR IGNORE INTO used VALUES(?)').run(key).changes===1;
  const left=setup({claimOnce:claim(a)}),right=setup({claimOnce:claim(b)});
  left.ctl.out=right.ctl.out={status:'pending'};
  const states=(await Promise.all([left.api.inspect(request()),right.api.inspect(request())])).map(x=>x.state).sort();
  assert.deepEqual(states,['lookup_grant_already_used','provider_pending_no_resubmit']);
  assert.equal(left.seen.probe+right.seen.probe,1);
  assert.deepEqual(left.seen.last??right.seen.last,{method:'GET',path:'/task/'+v.remoteTask,deployment:v.deployment,generation:v.generation,endpoint:v.endpoint,credentialRef:v.credentialRef});
  a.close();a=null;b.close();b=null;c=new DatabaseSync(dbPath);
  const reopen=setup({claimOnce:claim(c)});
  assert.equal((await reopen.api.inspect(request())).state,'lookup_grant_already_used');
  assert.equal(reopen.seen.probe,0);
 }finally{a?.close();b?.close();c?.close();rmSync(dir,{recursive:true,force:true});}
});
test('completed status maps to review only and does not read result/error',async()=>{
 const {api,ctl}=setup();
 ctl.out={status:'completed',get result(){assert.fail('must not touch');},get error(){assert.fail('must not touch');}};
 assert.deepEqual(await api.inspect(request()),{state:'provider_done_review_required'});
 for(const [s,state] of [['failed','provider_failed'],['timeout','provider_timeout'],['done','not_verified'],['running','provider_running']]){
  ctl.out.status=s;assert.deepEqual(await api.inspect(request()),{state});
 }
});
test('redeployment before/after probe invalidates the old result, including at the same endpoint',async()=>{
 let ctl,release,started;
 const probeStarted=new Promise(r=>started=r);
 const held=new Promise(r=>release=r);
 const fixture=setup({probeSynthetic:()=>{started();return held;}});
 ctl=fixture.ctl;
 const flight=fixture.api.inspect(request());await probeStarted;
 ctl.bound={...v,generation:2};release({status:'completed'});
 assert.equal((await flight).state,'old_deployment_not_verified');
 const next=setup({claimOnce:()=>{next.ctl.bound={...v,generation:2};return true;}});
 assert.equal((await next.api.inspect(request())).state,'old_deployment_not_verified');
 assert.equal(next.seen.probe,0);
});
test('transport ambiguity stays unverified and one-shot grant remains spent',async()=>{
 const spent=new Set();
 const {api}=setup({claimOnce:x=>spent.has(x)?false:(spent.add(x),true),probeSynthetic:()=>{throw Error('ambiguous');}});
 assert.equal((await api.inspect(request())).state,'not_verified');
 assert.equal((await api.inspect(request())).state,'lookup_grant_already_used');
});
