import test from 'node:test';
import A from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
import {openDurableArtifactLedger} from '../workspace/durable-artifact-readback.mjs';

const digest=b=>createHash('sha256').update(b).digest('hex');
const b1=Buffer.from('isolated fixture draft');
const b2=Buffer.from('isolated fixture revision');
const qq={lane:'fixture-qq',owner:'fixture-owner',work:'fixture-work',epoch:1,region:'domestic',destRegion:'domestic',label:'research',channel:'qq',room:'fixture-qq-room',scope:'fixture-scope',grant:1,project:'fixture-project'};
const dc={...qq,lane:'fixture-dc',channel:'discord',room:'fixture-dc-room',region:'intl',destRegion:'intl'};
const pin=(r,n=1,bytes=b1)=>({...r,session:'fixture-session-'+r.channel,workspace:'fixture-workspace-'+r.channel,outputRevision:n,checkpoint:'fixture-save-'+n,digest:digest(bytes)});
const asBytes=(p,bytes=b1)=>({state:'bytes',bytes,checkpoint:p.checkpoint,checkpointCommitted:true});
const lineage=ps=>({bindings:ps,observations:ps.map(({session,workspace,project,region})=>({session,workspace,project,region:'fixture-'+region,kind:'root',verified:true}))});
const card=(ledger,p,n=100)=>ledger.view([p],n,lineage([p])).cards[0];
const temp=t=>{
 const folder=mkdtempSync(join(tmpdir(),'fixture-artifact-')), connections=new Set;
 t.after(()=>{for(const db of connections)db.close();rmSync(folder,{recursive:true,force:true});});
 return ()=>{
  const db=new DatabaseSync(join(folder,'board.db'));connections.add(db);
  const f=openStatusFence(db),ledger=openDurableArtifactLedger(db,f);
  return {db,f,l:ledger,close(){db.close();connections.delete(db);}};
 };
};
const register=(f,r)=>A.equal(f.register(r),'registered');
const verify=(l,p,n=100,bytes=b1)=>{
 A.equal(l.pin(p,n),'pinned');
 const ticket=l.beginRead(p,n);A.ok(ticket);
 A.equal(l.finishRead(p,ticket,asBytes(p,bytes),n),'verified');
};
test('cold reopen verifies original bytes once, never stores bytes or usable ticket, and ages from read start',t=>{
 const open=temp(t);let {db,f,l,close}=open();const p=pin(qq);
 register(f,qq);A.equal(l.pin(p,100),'pinned');
 const claim=l.beginRead(p,100);close();
 ({db,f,l,close}=open());
 A.equal(l.finishRead(p,claim,asBytes(p),109),'verified');
 A.equal(l.finishRead(p,claim,asBytes(p),109),'older_read');close();
 ({db,l}=open());
 const changes=db.prepare('select total_changes() as n').get().n;
 A.deepEqual(card(l,p,220).artifact,{status:'artifact_verified'});
 A.deepEqual(card(l,p,221).artifact,{status:'artifact_unconfirmed'});
 A.equal(db.prepare('select total_changes() as n').get().n,changes);
 const row=JSON.stringify(db.prepare('select * from fixture_artifact_ledger').get());
 A.ok(!row.includes(b1.toString())&&!row.includes(claim.nonce));
 A.doesNotMatch(JSON.stringify(card(l,p,220)),/fixture-|[a-f0-9]{64}/);
});
test('reader born before a new version or newer read cannot overwrite the new result',t=>{
 const open=temp(t),a=open(),b=open();const one=pin(qq),two=pin(qq,2,b2);register(a.f,qq);
 A.equal(a.l.pin(one,100),'pinned');const old=a.l.beginRead(one,100);
 A.equal(b.l.pin(two,101),'pinned');const pre=b.l.beginRead(two,101);
 const latest=a.l.beginRead(two,102);
 A.equal(b.l.finishRead(two,latest,asBytes(two,b2),103),'verified');
 A.equal(a.l.finishRead(one,old,asBytes(one),104),'older_read');
 A.equal(b.l.finishRead(two,pre,{state:'forbidden'},104),'older_read');
 A.equal(b.l.pin(one,105),'stale');
 A.equal(b.l.pin({...two,digest:digest(b1)},105),'conflict');
 A.deepEqual(card(a.l,two,105).artifact,{status:'artifact_verified'});
});
test('artifact refusal survives reopen, next manifest, wrong bytes, expired read, and duplicate callbacks',t=>{
 const open=temp(t);let {f,l,close}=open();const p=pin(qq),p2=pin(qq,2,b2);
 register(f,qq);verify(l,p);
 const earlier=l.beginRead(p,101);const last=l.beginRead(p,102);
 A.equal(l.finishRead(p,last,{state:'forbidden'},103),'held');close();
 ({l,close}=open());
 A.equal(l.finishRead(p,earlier,asBytes(p),104),'older_read');
 A.equal(l.finishRead(p,last,asBytes(p),104),'older_read');
 A.equal(l.pin(p2,105),'pinned');
 A.equal(l.finishRead(p2,l.beginRead(p2,105),asBytes(p2,b1),106),'unconfirmed');
 A.equal(l.finishRead(p2,l.beginRead(p2,106),asBytes(p2,b2),230),'expired');
 A.equal(card(l,p2,230).artifact,undefined);
 A.equal(l.finishRead(p2,l.beginRead(p2,231),asBytes(p2,b2),232),'verified');close();
 ({l}=open());A.deepEqual(card(l,p2,233).artifact,{status:'artifact_verified'});
});
test('revoke and re-register does not import previous manifest, or cross room, project, and channel',t=>{
 const open=temp(t),a=open(),b=open(),p=pin(qq),d=pin(dc);register(a.f,qq);register(a.f,dc);
 verify(a.l,p);verify(b.l,d);
 A.equal(b.l.pin({...p,room:dc.room},101),'not_authorized');
 A.equal(b.l.pin({...p,project:'fixture-project-other',outputRevision:2},101),'conflict');
 const old=a.l.beginRead(p,101);A.equal(b.f.revoke(qq.lane,qq.owner,1),'revoked');
 A.equal(a.l.finishRead(p,old,asBytes(p),102),'not_authorized');
 const q2={...qq,grant:2,epoch:2},next=pin(q2);register(b.f,q2);
 A.deepEqual(card(a.l,p,102),{status:'not_authorized'});
 A.equal(card(b.l,next,102).artifact,undefined);
 A.equal(card(a.l,d,102).artifact.status,'artifact_verified');
 verify(b.l,next,103);
 A.equal(a.l.finishRead(p,old,asBytes(p),104),'not_authorized');
 A.equal(a.db.prepare('select count(*) as n from fixture_artifact_ledger').get().n,2);
});
test('provider refusal suppresses artifact without settling its original notification after cold reopen',t=>{
 const open=temp(t);let {f,l,close}=open();
 const p=pin(qq),d=pin(dc);register(f,qq);register(f,dc);verify(l,p);verify(l,d);
 const remotePin=digest('original source task');
 const first=f.reserveRead(qq,100,remotePin);
 A.equal(f.settleRead(qq,first,100,()=>({stage:'running_record_only'}),remotePin),'stored');
 const out=f.claim(qq,100);A.equal(out.status,'claimed');
 f.take(qq,out.ticket,100);
 const held=f.reserveRead(qq,101,remotePin);
 A.equal(f.settleRead(qq,held,101,()=>({stage:null,authorizationRequired:true}),remotePin),'held_without_source');close();
 ({l}=open());
 const [a,b]=l.view([p,d],102,lineage([p,d])).cards;
 A.equal(a.status,'source_authorization_required');A.equal(a.receipt,'awaiting_receipt');
 A.equal(a.artifact,undefined);A.equal(l.beginRead(p,102),null);
 A.equal(b.artifact.status,'artifact_verified');A.equal(b.receipt,null);
});
test('caller cannot substitute an artifact snapshot, nor replace the exact workspace or bytes',t=>{
 const {f,l}=temp(t)();const p=pin(qq);register(f,qq);A.equal(l.pin(p,100),'pinned');
 const forged={...lineage([p]),manifests:[p],artifactReads:[{...p,state:'verified_bytes',seen:100,matchedBytes:true,checkpointCommitted:true}]};
 A.equal(l.view([p],100,forged).cards[0].artifact.status,'artifact_unconfirmed');
 for(const fault of [
  {...asBytes(p),checkpoint:'fixture-other'},
  {...asBytes(p),checkpointCommitted:false},
  asBytes(p,Buffer.alloc(65537)),asBytes(p,b2)
 ]) A.equal(l.finishRead(p,l.beginRead(p,100),fault,100),'unconfirmed');
 A.equal(l.finishRead(p,l.beginRead(p,100),asBytes(p),100),'verified');
 const other={...p,workspace:'fixture-other'};
 A.equal(l.view([p],100,lineage([other])).cards[0].artifact.status,'artifact_unconfirmed');
});
