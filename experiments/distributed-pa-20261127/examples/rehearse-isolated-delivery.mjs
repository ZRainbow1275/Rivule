import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign,verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeN8nExecutionReadbackFixture} from '../adapter/n8n-execution-readback-fixture.mjs';
import {makeAgnoA2aReadbackFixture} from '../adapter/agno-a2a-task-readback-fixture.mjs';
import {artifactStatementBytes,createSyntheticDeliveryGate,reviewerAdmissionBytes} from '../storage/isolated-delivery-gate.mjs';
const shared={owner:'fixture-owner',task:'fixture-digest',attempt:'fixture-first',epoch:1,statusResource:'fixture-run-188'};
let east={...shared,seat:'fixture-east',region:'cn-fixture',statusProvider:'n8n',statusGrant:'fixture-status-east',artifactLane:'fixture-vault-east',artifactGrant:'fixture-artifact-east'};
let west={...shared,seat:'fixture-west',region:'intl-fixture',statusProvider:'agno',statusGrant:'fixture-status-west',artifactLane:'fixture-vault-west',artifactGrant:'fixture-artifact-west'};
let n8nPresent=true,n8nState='success',agnoState='TASK_STATE_INPUT_REQUIRED',n=10_000;
const calls=[],networkBlocked=()=>{throw Error('Not a network test');};
globalThis.fetch=networkBlocked;
const match=(o,s,t,b)=>o===b.owner&&s===b.seat&&t===b.task;
const n8n=makeN8nExecutionReadbackFixture({enabled:true,
 resolveBinding:(o,s,t)=>match(o,s,t,east)?{owner:o,seat:s,task:t,attempt:east.attempt,epoch:east.epoch,region:east.region,instance:'fixture-n8n-cn',
  profile:'fixture-status-east',workflowId:'fixture-summary',executionId:'188'}:null,
 verifyCapability:q=>({...q,source:'synthetic_host_scope_check',keyClass:'scoped_api_key',version:'2.14.0',scopes:n8nPresent?['execution:read']:['execution:read','execution:retry'],
  projectRoleRead:true,workflowAllowed:true}),
 invokeSynthetic:async q=>{assert.equal(q.request.method,'GET');assert.equal(q.request.query.includeData,false);
  calls.push(['n8n',q.region,'metadata']);return {statusCode:200,body:{id:'188',workflowId:'fixture-summary',status:n8nState}};}
});
const agno=makeAgnoA2aReadbackFixture({enabled:true,
 resolveBinding:(o,s,t)=>match(o,s,t,west)?{owner:o,seat:s,task:t,attempt:west.attempt,epoch:west.epoch,region:west.region,
  instanceRef:'fixture-agno-intl',endpointRef:'fixture-a2a-intl',accountRef:'fixture-agno-acct',principal:'sa:fixture-reader-intl',agent:'fixture-summary',
  context:'fixture-west-ctx',remoteTask:'188',contract:'a2a-jsonrpc-1.0.1',version:'3.2.1',authorizationEnforced:true,
  tenantMode:'fixture-single-tenant',scopes:['agents:fixture-summary:read'],grant:'synthetic_original_task_metadata'}:null,
 invokeSynthetic:async q=>{assert.equal(q.request.method,'GetTask');assert.deepEqual(q.request.params,{id:'188',historyLength:0});
  calls.push(['agno',q.region,'metadata']);return {jsonrpc:'2.0',id:q.request.id,result:{id:'188',contextId:'fixture-west-ctx',
   status:{state:agnoState,message:{never_project:'provider message'}},artifacts:[{name:'Not an approved artifact lane'}]}};
 }
});
const control=generateKeyPairSync('ed25519'),vault=generateKeyPairSync('ed25519'),reviewer=generateKeyPairSync('ed25519');
const statusBytes=x=>Buffer.from(JSON.stringify(['synthetic-status-host/v1',Object.fromEntries(Object.entries(x).sort(([k],[q])=>k.localeCompare(q)))]));
const signed=x=>sign(null,statusBytes(x),control.privateKey);
const auth=(r,s)=>verify(null,statusBytes(r),control.publicKey,s);
const wiring={enabled:true,clock:()=>n,artifactPublicKey:vault.publicKey,reviewerPublicKey:reviewer.publicKey,verifyStatusAttestation:auth};
const folder=mkdtempSync(join(tmpdir(),'rivule-independent-proof-'));
const name=join(folder,'rehearsal.sqlite');
let db=new DatabaseSync(name),g=createSyntheticDeliveryGate(db,wiring);const scope=({owner,seat,task})=>({owner,seat,task});
const out=()=>[g.inspect(scope(east)).state,g.inspect(scope(west)).state];
const timeline=[];
const read=(label,wanted)=>{const state=out();assert.deepEqual(state,wanted);timeline.push({label,state});};
const poll=async(b,seqNum)=>{
 const statusPort=b.statusProvider==='n8n'?n8n:agno;
 const {state}=await statusPort.inspect(b.owner,b.seat,b.task);
 const observation={...b,evidenceId:'fixture-status-'+seqNum,sequence:seqNum,observedAt:n,state};
 assert.equal(g.recordStatus(observation,signed(observation)).state,'recorded');
};
const body=Buffer.from('Same template bytes, separate scoped material receipts.\n');
const attest=(b,s)=>{
 const envelope={...b,evidenceId:'fixture-artifact-'+s,sequence:s,observedAt:n,digest:createHash('sha256').update(body).digest('hex'),byteLength:body.length};
 return [envelope,sign(null,artifactStatementBytes(envelope),vault.privateKey),body];
};
try{
 g.configure(east);g.configure(west);
 await poll(east,1);await poll(west,1);
 read('东席原单成功，西席原单仍等输入；都未交稿',['artifact_required','provider_waiting']);
 const receipt=attest(east,1);
 const retarget=[{...receipt[0],...west},receipt[1],receipt[2]];
 assert.equal(g.recordArtifact(...retarget).state,'not_visible');
 assert.equal(g.recordArtifact(...attest(west,1)).state,'recorded');
 read('独立西席交稿先到；东席的签名改成西席被隔离',['artifact_required','provider_waiting']);
 assert.equal(g.recordArtifact(...receipt).state,'recorded');
 read('东席有两路证据，可以请主 Agent 复核',['eligible_for_review','provider_waiting']);
 const eastTicket=g.inspect(scope(east)).ticket;
 assert.equal(g.requestReview(scope(east),eastTicket).state,'coordinator_review_pending');
 const draft=(scope,ticket)=>({...g.reviewChallenge(scope,ticket).challenge,reviewer:'fixture-main-reviewer',expiresAt:n+15_000});
 const reviewerSign=d=>sign(null,reviewerAdmissionBytes(d),reviewer.privateKey);
 const before=draft(scope(east),eastTicket);
 db.close();db=new DatabaseSync(name);g=createSyntheticDeliveryGate(db,wiring);n+=1000;
 await poll(east,2);g.recordArtifact(...attest(east,2));
 assert.equal(g.requestReview(scope(east),eastTicket).state,'already_queued');
 read('冷启动和状态刷新，不重复入队',['coordinator_review_pending','provider_waiting']);
 assert.equal(g.claimReview(before,reviewerSign(before)).state,'not_visible');
 const now=draft(scope(east),eastTicket);
 assert.equal(g.claimReview(now,sign(null,reviewerAdmissionBytes(now),vault.privateKey)).state,'not_visible');
 const permit=reviewerSign(now);
 assert.equal(g.claimReview(now,permit).state,'coordinator_review_opened');
 assert.equal(g.claimReview(now,permit).state,'not_visible');
 read('主 Agent 只领取当前版本一次；打开复核不等于验收',['coordinator_review_opened','provider_waiting']);
 n+=1000;n8nPresent=false;agnoState='TASK_STATE_COMPLETED';await poll(east,3);await poll(west,2);
 assert.equal(g.requestReview(scope(east),eastTicket).state,'not_visible');
 read('东席读权限改变，旧复核票失效；西席双证齐全',['status_not_current','eligible_for_review']);
 const westTicket=g.inspect(scope(west)).ticket;
 assert.equal(g.requestReview(scope(west),westTicket).state,'coordinator_review_pending');
 const pendingWest=draft(scope(west),westTicket);
 assert.equal(g.revoke(scope(west),west.epoch).state,'revoked');
 west={...west,attempt:'fixture-second',epoch:2};
 g.configure(west);
 assert.equal(g.requestReview(scope(west),westTicket).state,'not_visible');
 assert.equal(g.claimReview(pendingWest,reviewerSign(pendingWest)).state,'not_visible');
 read('西席换一轮，新任务不能沿用上一轮成果',['status_not_current','status_not_current']);
 const counts=db.prepare('SELECT COUNT(*) AS n FROM rv_dual_review').get().n;
 const historicalOpenings=db.prepare('SELECT COUNT(*) AS n FROM rv_dual_review_claim').get().n;
 assert.equal(counts,2);assert.equal(historicalOpenings,1);assert.equal(calls.length,4);assert.equal(g.accept,undefined);
 console.log(JSON.stringify({synthetic:true,timeline,readCount:calls.length,reviewQueueRows:counts,historicalReviewOpenings:historicalOpenings,liveReviewTickets:0,acceptances:0,providerNetworkCalls:0},null,2));
}finally{db.close();rmSync(folder,{recursive:true,force:true});}
