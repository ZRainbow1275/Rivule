import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign,verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {artifactStatementBytes,createSyntheticDeliveryGate,reviewerAdmissionBytes} from '../storage/isolated-delivery-gate.mjs';
const digest=b=>createHash('sha256').update(b).digest('hex');
const a={owner:'fixture-owner',seat:'fixture-cn',task:'fixture-report',attempt:'fixture-first',epoch:1,region:'cn-fixture',statusProvider:'n8n',
 statusResource:'fixture-same-user-run',statusGrant:'fixture-status-cn',artifactLane:'fixture-vault-cn',artifactGrant:'fixture-artifact-cn'};
const b={...a,seat:'fixture-intl',region:'intl-fixture',statusProvider:'agno',statusGrant:'fixture-status-intl',artifactLane:'fixture-vault-intl',artifactGrant:'fixture-artifact-intl'};
const who=({owner,seat,task})=>({owner,seat,task});
const good=n=>n.statusProvider==='n8n'?'provider_done_artifact_required':'provider_done_review_required';
const text=Buffer.from('synthetic digest packet\n');
const statusKey=generateKeyPairSync('ed25519'),artifactKey=generateKeyPairSync('ed25519'),reviewerKey=generateKeyPairSync('ed25519');
const stamp=x=>Buffer.from(JSON.stringify(['tests-status-role/v1',Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)))]));
const proof=s=>sign(null,stamp(s),statusKey.privateKey);
function fixture(t,file=':memory:',review=false){
 let now=10_000,statusChecks=0,cb=()=>{};
 const wiring={enabled:true,...(review?{reviewerPublicKey:reviewerKey.publicKey}:{}),clock:()=>now,artifactPublicKey:artifactKey.publicKey,verifyStatusAttestation:(s,p)=>{
  statusChecks++;cb();return Buffer.isBuffer(p)&&verify(null,stamp(s),statusKey.publicKey,p);
 }};
 let db=new DatabaseSync(file),g=createSyntheticDeliveryGate(db,wiring);
 t.after(()=>db.close());
 const status=(n=a,sequence=1,state=good(n),fields={})=>{
  const x={...n,evidenceId:'fixture-status-'+sequence,sequence,state,observedAt:now,...fields};return g.recordStatus(x,proof(x));
 };
 const delivery=(n=a,sequence=1,bytes=text,fields={})=>{
  const x={...n,evidenceId:'fixture-artifact-'+sequence,sequence,observedAt:now,digest:digest(bytes),byteLength:bytes.length,...fields};
  return [x,sign(null,artifactStatementBytes(x),artifactKey.privateKey),bytes];
 };
 return {get g(){return g;},get db(){return db;},get checks(){return statusChecks;},status,delivery,now:x=>now=x,setHook:fn=>cb=fn,
  artifact:(...args)=>g.recordArtifact(...delivery(...args)),restart(){db.close();db=new DatabaseSync(file);g=createSyntheticDeliveryGate(db,wiring);}
 };
}
test('disabled cold path has no store or event writes',()=>assert.deepEqual(createSyntheticDeliveryGate().inspect({}),{state:'disabled'}));
test('both independent proofs in either order reach queue, never acceptance',t=>{
 const f=fixture(t),{g}=f;g.configure(a);g.configure(b);
 assert.equal(f.status(a).state,'recorded');assert.deepEqual(g.inspect(who(a)),{state:'artifact_required'});
 assert.equal(f.artifact(b).state,'recorded');assert.deepEqual(g.inspect(who(b)),{state:'status_not_current'});
 assert.equal(f.artifact(a).state,'recorded');assert.equal(f.status(b).state,'recorded');
 const av=g.inspect(who(a)),bv=g.inspect(who(b));assert.equal(av.state,'eligible_for_review');assert.equal(bv.state,av.state);assert.notEqual(av.ticket,bv.ticket);
 assert.equal(g.requestReview(who(a),bv.ticket).state,'not_visible');assert.equal(g.requestReview(who(b),av.ticket).state,'not_visible');
 assert.equal(g.requestReview(who(a),av.ticket).state,'coordinator_review_pending');assert.equal(g.requestReview(who(a),av.ticket).state,'already_queued');
 assert.equal(g.inspect(who(a)).state,'coordinator_review_pending');assert.equal(g.inspect(who(b)).state,'eligible_for_review');
 assert.equal(g.accept,undefined);
});
test('same provider resource alias or same bytes never shares tickets between seats and region',t=>{
 const f=fixture(t),{g}=f;g.configure(a);g.configure({...b,statusProvider:'n8n'});
 const wrong=[...f.delivery(a)];wrong[0]={...wrong[0],...b,statusProvider:'n8n'};
 assert.deepEqual(g.recordArtifact(...wrong),{state:'not_visible'});
 const before=f.checks;assert.deepEqual(f.status({...b,statusProvider:'n8n',region:'cn-fixture'}),{state:'not_visible'});assert.equal(f.checks,before);
 assert.deepEqual(g.inspect(who(a)),{state:'status_not_current'});assert.deepEqual(g.inspect(who(b)),{state:'status_not_current'});
});
test('matching bytes are insufficient without the artifact-lane key, and altered originals fail',t=>{
 const f=fixture(t),{g}=f;g.configure(a);f.status();
 const [x,signature,bytes]=f.delivery();
 const changed=Buffer.from(bytes);changed[0]=33;
 assert.equal(g.recordArtifact(x,signature,changed).state,'not_visible');
 assert.equal(g.recordArtifact(x,proof(x),bytes).state,'not_visible');
 assert.equal(g.inspect(who(a)).state,'artifact_required');
 assert.equal(g.recordArtifact(x,signature,bytes).state,'recorded');
});
test('a payload or getter is rejected without invoking either trusted port',t=>{
 const f=fixture(t),{g}=f;g.configure(a);
 const raw={...a,evidenceId:'fixture-status-a',sequence:1,observedAt:10_000,state:good(a),data:'never log'};
 assert.equal(g.recordStatus(raw,proof(raw)).state,'not_visible');
 const args=f.delivery();let touches=0;
 Object.defineProperty(args[0],'digest',{enumerable:true,get(){touches++;return digest(text);}});
 assert.equal(g.recordArtifact(...args).state,'not_visible');assert.equal(touches,0);assert.equal(f.checks,0);
});
test('a new owner-scoped epoch or explicit revoke cannot borrow cold receipts',t=>{
 const f=fixture(t),{g}=f;g.configure(a);f.status();f.artifact();const old=g.inspect(who(a)).ticket;
 assert.equal(g.revoke(who(a),1).state,'revoked');assert.equal(g.inspect(who(a)).state,'not_visible');
 assert.equal(g.configure(a).state,'not_visible');const current={...a,epoch:2,attempt:'fixture-revised'};
 assert.equal(g.configure(current).state,'bound');assert.equal(g.requestReview(who(a),old).state,'not_visible');
 assert.equal(f.status(a).state,'not_visible');assert.equal(f.artifact(a).state,'not_visible');
 f.artifact(current);f.status(current);assert.notEqual(g.inspect(who(current)).ticket,old);
});
test('revoking inside status-verification cannot commit an in-flight observation',t=>{
 const f=fixture(t),{g}=f;g.configure(a);f.setHook(()=>g.revoke(who(a),1));
 assert.equal(f.status().state,'not_visible');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM rv_dual_versions').get().n,0);
});
test('older or changed same-sequence/ID never overrides latest status',t=>{
 const f=fixture(t),{g}=f;g.configure(a);f.status(a,10);
 assert.equal(f.status(a,10).state,'duplicate');assert.equal(f.status(a,10,'provider_running').state,'conflicting_evidence');
 assert.equal(f.status(a,10,good(a),{evidenceId:'fixture-other'}).state,'conflicting_evidence');
 assert.equal(f.status(a,9,'provider_waiting_do_not_resume').state,'superseded');
 assert.equal(f.status(a,11,'provider_waiting_do_not_resume',{observedAt:9999}).state,'superseded');
 assert.equal(f.status(a,11,'provider_waiting_do_not_resume').state,'recorded');
 assert.equal(g.inspect(who(a)).state,'provider_waiting');
});
test('new successful poll or re-attestation of unchanged bytes does not enqueue again',t=>{
 const f=fixture(t),{g}=f;g.configure(a);f.status();f.artifact();const ticket=g.inspect(who(a)).ticket;
 g.requestReview(who(a),ticket);f.now(14_000);f.status(a,2);f.artifact(a,2);
 assert.deepEqual(g.inspect(who(a)),{state:'coordinator_review_pending',ticket});
 assert.equal(g.requestReview(who(a),ticket).state,'already_queued');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM rv_dual_review').get().n,1);
});
test('contradictory observation or changed bytes retire queued review and retry token',t=>{
 const f=fixture(t),{g}=f;g.configure(a);f.status();f.artifact();const old=g.inspect(who(a)).ticket;
 g.requestReview(who(a),old);f.now(11_000);f.status(a,2,'provider_failed');assert.equal(g.inspect(who(a)).state,'provider_failed');
 f.now(12_000);f.status(a,3);assert.equal(g.inspect(who(a)).state,'artifact_required');assert.equal(g.requestReview(who(a),old).state,'not_visible');
 f.artifact(a,2);const mid=g.inspect(who(a));assert.notEqual(mid.ticket,old);g.requestReview(who(a),mid.ticket);
 f.now(13_000);f.artifact(a,3,Buffer.from('v2'));assert.equal(g.requestReview(who(a),mid.ticket).state,'not_visible');
 f.now(14_000);f.artifact(a,4);assert.notEqual(g.inspect(who(a)).ticket,mid.ticket);
});
test('reject future witnesses and require both bounded freshness; hidden success cannot queue',t=>{
 const f=fixture(t),{g}=f;g.configure(a);
 assert.equal(f.status(a,1,good(a),{observedAt:10_001}).state,'not_visible');
 f.status();f.artifact();const t0=g.inspect(who(a)).ticket;f.now(131_000);
 assert.equal(g.inspect(who(a)).state,'status_not_current');assert.equal(g.requestReview(who(a),t0).state,'not_visible');
 f.status(a,2);assert.equal(g.inspect(who(a)).state,'artifact_required');
 f.artifact(a,2);assert.equal(g.inspect(who(a)).ticket,t0);
});
test('files survive process-like facade reopen; second database handle still deduplicates',t=>{
 const dir=mkdtempSync(join(tmpdir(),'dual-evidence-')),file=join(dir,'lab.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));const f=fixture(t,file);
 f.g.configure(a);f.status();f.artifact();const ticket=f.g.inspect(who(a)).ticket;
 assert.equal(f.g.requestReview(who(a),ticket).state,'coordinator_review_pending');
 f.restart();assert.deepEqual(f.g.inspect(who(a)),{state:'coordinator_review_pending',ticket});
 const second=new DatabaseSync(file);try{
  const clone=createSyntheticDeliveryGate(second,{enabled:true,clock:()=>10_000,artifactPublicKey:artifactKey.publicKey,verifyStatusAttestation:()=>false});
  assert.equal(clone.requestReview(who(a),ticket).state,'already_queued');
 }finally{second.close();}
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM rv_dual_review').get().n,1);
});

test('same projected label with different raw proof is a conflict, not a duplicate',t=>{
 const f=fixture(t),{g}=f;g.configure(a);
 assert.equal(f.status(a,1,'provider_failed').state,'recorded');
 assert.equal(f.status(a,1,'provider_cancelled').state,'conflicting_evidence');
});
test('authorized preflight denial retires old review without resuming or sending work',t=>{
 const f=fixture(t),{g}=f;g.configure(a);f.status();f.artifact();const ticket=g.inspect(who(a)).ticket;
 assert.equal(g.requestReview(who(a),ticket).state,'coordinator_review_pending');
 f.now(12_000);assert.equal(f.status(a,2,'scope_not_verified').state,'recorded');
 assert.deepEqual(g.inspect(who(a)),{state:'status_not_current'});
 assert.equal(g.requestReview(who(a),ticket).state,'not_visible');
 assert.equal(g.send,undefined);assert.equal(g.resume,undefined);
});

const invisible={state:'not_visible'},opened={state:'coordinator_review_opened'};
const admission=(challenge,fields={})=>({...challenge,reviewer:'fixture-reviewer',expiresAt:15_000,...fields});
const approval=(a,key=reviewerKey)=>sign(null,reviewerAdmissionBytes(a),key.privateKey);
function earn(f,binding=a){
 f.g.configure(binding);f.status(binding);f.artifact(binding);
 const scope=who(binding),ticket=f.g.inspect(scope).ticket;
 return {scope,ticket,queue(){return f.g.requestReview(scope,ticket);},current(){return f.g.reviewChallenge(scope,ticket);}};
}
test('review wiring is explicitly opt-in with a key distinct from artifact',t=>{
 const f=fixture(t);assert.equal(f.g.reviewChallenge,undefined);assert.equal(f.g.claimReview,undefined);
 assert.throws(()=>createSyntheticDeliveryGate(f.db,{enabled:true,clock:()=>1,
  artifactPublicKey:artifactKey.publicKey,reviewerPublicKey:artifactKey.publicKey,verifyStatusAttestation:()=>false}),/separate/);
});
test('an eligible ticket can be queued without an admission; no author or provider proof opens it',t=>{
 const f=fixture(t,':memory:',true),{g}=f,k=earn(f);
 assert.deepEqual(k.current(),invisible);
 assert.equal(k.queue().state,'coordinator_review_pending');
 const c=k.current();assert.equal(c.state,'review_admission_required');
 const good=admission(c.challenge);
 for(const label of [a.statusGrant,a.artifactGrant]){
  const r=admission(c.challenge,{reviewer:label});assert.deepEqual(g.claimReview(r,approval(r)),invisible);
 }
 for(const key of [artifactKey,statusKey])assert.deepEqual(g.claimReview(good,approval(good,key)),invisible);
 assert.deepEqual(g.claimReview(good,approval(good)),opened);
 assert.deepEqual(g.claimReview(good,approval(good)),invisible);
 assert.deepEqual(g.inspect(k.scope),{...opened,ticket:k.ticket});
 assert.deepEqual(k.current(),invisible);
 assert.equal(g.accept,undefined);assert.equal(g.openArtifact,undefined);assert.equal(g.dispatch,undefined);
});
test('a repeat preserves queue but stale signed cut must be regenerated from current metadata',t=>{
 const f=fixture(t,':memory:',true),{g}=f,k=earn(f);k.queue();
 const before=admission(k.current().challenge);
 f.now(11_000);f.status(a,2);f.artifact(a,2);
 assert.equal(k.queue().state,'already_queued');
 assert.notEqual(k.current().challenge.cut,before.cut);
 assert.deepEqual(g.claimReview(before,approval(before)),invisible);
 const after=admission(k.current().challenge);assert.deepEqual(g.claimReview(after,approval(after)),opened);
 f.now(12_000);f.status(a,3);f.artifact(a,3);
 assert.deepEqual(g.inspect(k.scope),{...opened,ticket:k.ticket});
 assert.deepEqual(k.current(),invisible);
});
test('cross-seat claims, revoked attempts and superseded work never inherit admissions',t=>{
 const f=fixture(t,':memory:',true),{g}=f,e=earn(f,a),w=earn(f,b);e.queue();w.queue();
 const east=admission(e.current().challenge),west=admission(w.current().challenge);
 assert.deepEqual(g.claimReview(west,approval(east)),invisible);
 g.revoke(e.scope,a.epoch);
 assert.deepEqual(g.claimReview(east,approval(east)),invisible);
 const w2=Buffer.from('changed independent bytes');f.now(11_000);f.artifact(b,2,w2);
 assert.deepEqual(g.claimReview(west,approval(west)),invisible);
 const replacement=g.inspect(w.scope);assert.notEqual(replacement.ticket,w.ticket);
 assert.equal(replacement.state,'eligible_for_review');
 assert.deepEqual(g.reviewChallenge(w.scope,replacement.ticket),invisible);
});
test('status reversal hides a prior opening; recovered original requires new evidence and a new claim',t=>{
 const f=fixture(t,':memory:',true),{g}=f,k=earn(f);k.queue();
 const r=admission(k.current().challenge);assert.deepEqual(g.claimReview(r,approval(r)),opened);
 f.now(11_000);f.status(a,2,'provider_waiting_do_not_resume');
 assert.equal(g.inspect(k.scope).state,'provider_waiting');
 f.now(12_000);f.status(a,3);assert.equal(g.inspect(k.scope).state,'artifact_required');
 f.artifact(a,2);const current=g.inspect(k.scope);assert.notEqual(current.ticket,k.ticket);
 assert.deepEqual(g.claimReview(r,approval(r)),invisible);
 g.requestReview(k.scope,current.ticket);
 const r2=admission(g.reviewChallenge(k.scope,current.ticket).challenge);assert.deepEqual(g.claimReview(r2,approval(r2)),opened);
});
test('claims expire at the exact boundary; window above 30 seconds is rejected',t=>{
 const f=fixture(t,':memory:',true),{g}=f,k=earn(f);k.queue();const c=k.current().challenge;
 for(const expiresAt of [10_000,40_001]){
  const r=admission(c,{expiresAt});assert.deepEqual(g.claimReview(r,approval(r)),invisible);
 }
 const timely=admission(c,{expiresAt:40_000});assert.deepEqual(g.claimReview(timely,approval(timely)),opened);
});
test('claims are single use across cold SQLite connections and are not exposed with reviewer IDs',t=>{
 const dir=mkdtempSync(join(tmpdir(),'rivule-claim-')),file=join(dir,'lab.sqlite');
 const f=fixture(t,file,true);t.after(()=>rmSync(dir,{recursive:true,force:true}));const k=earn(f);k.queue();
 const ready=admission(k.current().challenge),signature=approval(ready);f.restart();
 const second=new DatabaseSync(file);try{
  const copy=createSyntheticDeliveryGate(second,{enabled:true,clock:()=>10_000,
   artifactPublicKey:artifactKey.publicKey,reviewerPublicKey:reviewerKey.publicKey,verifyStatusAttestation:()=>false});
  assert.deepEqual(copy.claimReview(ready,signature),opened);
  assert.deepEqual(f.g.claimReview(ready,signature),invisible);
  assert.deepEqual(f.g.inspect(k.scope),{...opened,ticket:k.ticket});
  const saved=f.db.prepare('SELECT * FROM rv_dual_review_claim').all();
  assert.equal(saved.length,1);assert.deepEqual(Object.keys(saved[0]).sort(),['admitted_at','fence','snapshot','ticket']);
  assert.equal(saved[0].snapshot,ready.cut);
 }finally{second.close();}
});
test('admission extras and getters do not run; outdated proofs cannot be claimed by waiting',t=>{
 const f=fixture(t,':memory:',true),{g}=f,k=earn(f);k.queue();
 const r=admission(k.current().challenge),signature=approval(r);
 assert.deepEqual(g.claimReview({...r,data:'fixture-extra'},signature),invisible);
 let read=0;const extra={...r};Object.defineProperty(extra,'reviewer',{enumerable:true,get(){read++;return r.reviewer;}});
 assert.deepEqual(g.claimReview(extra,signature),invisible);assert.equal(read,0);
 f.now(135_000);assert.equal(g.inspect(k.scope).state,'status_not_current');
 assert.deepEqual(g.claimReview(r,signature),invisible);
});
