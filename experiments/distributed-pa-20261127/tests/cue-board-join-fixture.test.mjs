import test from 'node:test';
import A from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign,verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeCueAdapter} from '../adapter/manus-cue.mjs';
import {createCueBoardJoinFixture} from '../adapter/cue-board-join-fixture.mjs';
import {artifactStatementBytes,createSyntheticDeliveryGate} from '../storage/isolated-delivery-gate.mjs';
const region='intl';
const b={owner:'fixture-owner',seat:'fixture-east',task:'fixture-brief',attempt:'fixture-run',epoch:1,
 region:region+'-fixture',statusProvider:'manus-cue',statusResource:'fixture-main',statusGrant:'fixture-cue-role',
 artifactLane:'fixture-vault',artifactGrant:'fixture-vault-role'};
const cb={owner:b.owner,seat:b.seat,task:b.task,attempt:b.attempt,epoch:1,region:'fixture-'+region,
 agent:'fixture-agent',main:b.statusResource,originMessage:'fixture-origin'};
const child='fixture-child',body=Buffer.from('public synthetic source brief');
const arrival={state:'observed_delivery',messageId:cb.originMessage};
const scope=({owner,seat,task})=>({owner,seat,task});
const sig=(p,key)=>sign(null,p,key.privateKey);
const key=generateKeyPairSync('ed25519'),statusKey=generateKeyPairSync('ed25519'),reviewer=generateKeyPairSync('ed25519');
const data=p=>Buffer.from(JSON.stringify(['cue-lab-status/v1',Object.fromEntries(Object.entries(p).sort(([a],[b])=>a.localeCompare(b)))]));
const meta=(id,background,status='stopped',task_type='agent_subtask')=>({ok:true,task:{id,status,task_type,...(background!==undefined?{has_running_background_jobs:background}:{}),title:'local-only synthetic unset'}});
const normal={state:'not_visible'};
function rig(t,file=':memory:'){
 let now=40_000,db,gate;
 const restart=()=>{
  db?.close();db=new DatabaseSync(file);
  gate=createSyntheticDeliveryGate(db,{enabled:true,clock:()=>now,artifactPublicKey:key.publicKey,reviewerPublicKey:reviewer.publicKey,
   verifyStatusAttestation:(o,p)=>Buffer.isBuffer(p)&&verify(null,data(o),statusKey.publicKey,p)});
 };
 restart();t.after(()=>db.close());
 const project=createCueBoardJoinFixture({enabled:true,clock:()=>now,verifyCorrelation:(p,m,o)=>p.target===m.id&&
  (p.target===child&&p.correlation==='exact-child'||p.target===cb.main&&p.correlation==='main-only')&&o.messageId===p.originMessage});
 const status=(n=1,m=meta(child,false),rest={},binding=b,cue=cb,d=arrival)=>{
  const seen={target:child,correlation:'exact-child',observedAt:now,sequence:n,evidenceId:'fixture-status-'+n,...rest};
  const x=project.project(binding,cue,seen,d,m);
  if(x.state!=='status_projection')return x;
  return gate.recordStatus(x.status,sig(data(x.status),statusKey));
 };
 const artifact=(n=1,bind=b,bytes=body)=>{
  const a={...bind,sequence:n,observedAt:now,evidenceId:'fixture-artifact-'+n,
   digest:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.length};
  return gate.recordArtifact(a,sig(artifactStatementBytes(a),key),bytes);
 };
 return {get g(){return gate},get db(){return db},tick:(step=100)=>{now+=step},project,status,artifact,restart};
}
test('disabled projection rejects all work without installing a host',()=>A.deepEqual(createCueBoardJoinFixture().project(),{state:'disabled'}));
test('exact original read from real connector code through a mock GET can only annotate a later quiet child',async t=>{
 const f=rig(t);f.g.configure(b);const calls=[];
 const upstream=makeCueAdapter({credential:{kind:'trusted-oauth',value:'synthetic-not-a-key'},bindings:[{
  agentId:cb.agent,threadId:cb.main,dedicated:true,ownedByCredential:true,regionVerified:true}],fetcher:async (uri,opt)=>{
   const u=new URL(uri);calls.push([opt.method,u.pathname]);A.equal(u.searchParams.get('task_id'),cb.main);
   return Response.json({ok:true,task_id:cb.main,has_more:false,messages:[{id:cb.originMessage,type:'user_message',
    user_message:{content:'[rivule-attempt:fixture-run]\npublic synthetic source brief'}}]});
  }});
 const r=await upstream.observe({agentId:cb.agent,attemptRef:cb.attempt,approvedText:'public synthetic source brief'});
 A.equal(r.state,'observed_delivery');
 A.deepEqual(f.status(1,meta(child,false),{},b,cb,{state:r.state,messageId:r.messageId}),{state:'recorded'});
 A.deepEqual(f.g.inspect(scope(b)),{state:'cue_quiet_artifact_required'});
 A.deepEqual(calls,[['GET','/v2/task.listMessages']]);
});
test('verified file plus quiescence is an informational board stage and has no review ticket',t=>{
 const f=rig(t);f.g.configure(b);A.equal(f.artifact().state,'recorded');f.status();
 const q=f.g.inspect(scope(b));
 A.deepEqual(q,{state:'cue_quiet_artifact_received_manual_check'});
 A.deepEqual(f.g.requestReview(scope(b),'0'.repeat(64)),normal);
 A.deepEqual(f.g.reviewChallenge(scope(b),'0'.repeat(64)),normal);
 A.equal(f.db.prepare('SELECT count(*) n FROM rv_dual_review').get().n,0);
 A.equal(f.db.prepare('SELECT count(*) n FROM rv_dual_review_claim').get().n,0);
 A.equal(f.g.accept,undefined);A.equal(f.g.send,undefined);A.equal(f.g.resume,undefined);
});
test('stopped main with file, and child with omitted flag, never reach quiet stage',t=>{
 const f=rig(t);f.g.configure(b);f.artifact();
 f.status(1,meta(cb.main,false,'stopped','agent_main'),{target:cb.main,correlation:'main-only'});
 A.deepEqual(f.g.inspect(scope(b)),{state:'status_not_current'});
 f.tick();f.status(2,meta(child,undefined));
 A.deepEqual(f.g.inspect(scope(b)),{state:'status_not_current'});
 f.tick();f.status(3,meta(child,true));
 A.deepEqual(f.g.inspect(scope(b)),{state:'provider_running'});
});
test('new running/unknown observation revokes prior badge, old file is not resurrected',t=>{
 const f=rig(t);f.g.configure(b);f.status();f.artifact();f.tick();
 f.status(2,meta(child,true));A.deepEqual(f.g.inspect(scope(b)),{state:'provider_running'});
 f.tick();f.status(3);A.deepEqual(f.g.inspect(scope(b)),{state:'cue_quiet_artifact_required'});
 f.artifact(2);A.deepEqual(f.g.inspect(scope(b)),{state:'cue_quiet_artifact_received_manual_check'});
 f.tick(120_001);A.deepEqual(f.g.inspect(scope(b)),{state:'status_not_current'});
});
test('projection rejects cross-seat, region, grant-provider, stale and failed child linkage',t=>{
 const f=rig(t);f.g.configure(b);f.artifact();
 const denied={state:'not_projected'};
 A.deepEqual(f.status(1,meta(child,false),{},b,{...cb,seat:'fixture-west'}),denied);
 A.deepEqual(f.status(1,meta(child,false),{},b,{...cb,region:'fixture-cn'}),denied);
 A.deepEqual(f.status(1,meta(child,false),{},{...b,statusProvider:'agno'},cb),denied);
 f.status(1,meta('fixture-wrong',false));A.deepEqual(f.g.inspect(scope(b)),{state:'status_not_current'});
 f.status(2,meta(child,false),{},b,cb,{...arrival,messageId:'fixture-other'});A.deepEqual(f.g.inspect(scope(b)),{state:'status_not_current'});
 f.tick(120_001);A.equal(f.status(3,meta(child,false),{observedAt:40_000}).state,'not_visible');
});
test('second independent seat still enters its own coordinator review queue',t=>{
 const f=rig(t),agn={...b,seat:'fixture-west',region:'cn-fixture',statusProvider:'agno',statusGrant:'fixture-ago-role'};
 f.g.configure(b);f.g.configure(agn);f.status();f.artifact();f.artifact(1,agn);
 const done={...agn,evidenceId:'fixture-west-result',observedAt:40_000,sequence:1,state:'provider_done_review_required'};
 A.equal(f.g.recordStatus(done,sig(data(done),statusKey)).state,'recorded');
 const other=f.g.inspect(scope(agn));A.equal(other.state,'eligible_for_review');
 A.deepEqual(f.g.requestReview(scope(b),other.ticket),normal);
 A.equal(f.g.requestReview(scope(agn),other.ticket).state,'coordinator_review_pending');
 A.deepEqual(f.g.inspect(scope(b)),{state:'cue_quiet_artifact_received_manual_check'});
});
test('cold SQLite preserves the badge, rejects relabelled status, and cannot cross a rotated attempt',t=>{
 const root=mkdtempSync(join(tmpdir(),'rivule-cue-')); const f=rig(t,join(root,'check.sqlite'));
 t.after(()=>rmSync(root,{force:true,recursive:true}));
 f.g.configure(b);f.status();f.artifact();f.restart();
 A.deepEqual(f.g.inspect(scope(b)),{state:'cue_quiet_artifact_received_manual_check'});
 const bad={...b,sequence:2,evidenceId:'fixture-forged-label',observedAt:40_000,state:'provider_done_review_required'};
 A.equal(f.g.recordStatus(bad,sig(data(bad),statusKey)).state,'not_visible');
 A.equal(f.g.revoke(scope(b),1).state,'revoked');
 const next={...b,epoch:2,attempt:'fixture-new'};
 A.equal(f.g.configure(next).state,'bound');A.equal(f.status(2).state,'not_visible');
 A.deepEqual(f.g.inspect(scope(next)),{state:'status_not_current'});
 A.equal(f.artifact(2).state,'not_visible');A.deepEqual(f.g.inspect(scope(b)),{state:'status_not_current'});
});
test('unsafe extra fields or getters on envelope cannot reach verifier or leak content',t=>{
 let touched=0;
 const project=createCueBoardJoinFixture({enabled:true,clock:()=>40_000,verifyCorrelation:()=>{touched++;return true;}});
 const seen={target:child,correlation:'exact-child',observedAt:40_000,sequence:1,evidenceId:'fixture-state'};
 const unsafe={...seen};Object.defineProperty(unsafe,'target',{enumerable:true,get(){touched++;return child;}});
 A.deepEqual(project.project(b,cb,unsafe,arrival,meta(child,false)),{state:'not_projected'});
 A.deepEqual(project.project({...b,payload:'local-only source'},cb,seen,arrival,meta(child,false)),{state:'not_projected'});
 A.equal(touched,0);
 const v=project.project(b,cb,seen,arrival,{...meta(child,false),payload:'local-only source'});
 A.equal(v.state,'status_projection');A.equal(touched,1);
 for(const no of [cb.originMessage,child,'local-only source','local-only synthetic unset'])A(!JSON.stringify(v).includes(no));
});
