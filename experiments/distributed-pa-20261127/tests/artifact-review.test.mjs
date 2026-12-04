import test from 'node:test';
import A from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
import {openDurableArtifactLedger} from '../workspace/durable-artifact-readback.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const qq={lane:'fixture-a',owner:'fixture-owner',work:'fixture-work',epoch:1,grant:1,channel:'qq',room:'fixture-qq-room',label:'review',region:'domestic',destRegion:'domestic',scope:'fixture-scope',project:'fixture-project'};
const dc={...qq,lane:'fixture-b',channel:'discord',room:'fixture-dc-room',region:'intl',destRegion:'intl'};
const byte=Buffer.from('isolated fixture text');
function pin(r,revision=1){
 return {...r,session:'fixture-session-'+r.lane,workspace:'fixture-workspace-'+r.lane,outputRevision:revision,checkpoint:'fixture-save-'+revision,digest:hash(byte)};
}
const qs=pin(qq),ds=pin(dc);
const evidence=ps=>({bindings:ps,observations:ps.map(({session,workspace,project,region})=>({session,workspace,project,region:'fixture-'+region,kind:'root',verified:true}))});
const choice=(verdict='accepted')=>({actor:'fixture-human-reviewer',verdict});
const read=(l,p,n)=>A.equal(l.finishRead(p,l.beginRead(p,n),{state:'bytes',bytes:byte,checkpoint:p.checkpoint,checkpointCommitted:true},n),'verified');
const prove=(l,p,n)=>{A.equal(l.pin(p,n),'pinned');read(l,p,n);};
const observe=(f,r,stage,n=100,revision=1)=>A.equal(f.observe({...r,revision,stage,seen:n,proof:'own_source_read'},n),'stored');
const done='provider_done_review_required';
const card=(l,p,n=100)=>l.view([p],n,evidence([p])).cards[0];
const select=(l,p,n=100,decision=choice())=>l.recordMockReview(p,decision,n,evidence([p]));
const temp=t=>{
 const folder=mkdtempSync(join(tmpdir(),'fixture-review-')),connections=new Set();
 t.after(()=>{for(const db of connections)db.close();rmSync(folder,{recursive:true,force:true});});
 return ()=>{
  const db=new DatabaseSync(join(folder,'board.db'));connections.add(db);
  const f=openStatusFence(db),l=openDurableArtifactLedger(db,f);
  return {db,f,l,close(){db.close();connections.delete(db);}};
 };
};
const initialize=f=>[qq,dc].forEach(r=>A.equal(f.register(r),'registered'));

test('a verified output is not yet selectable until the executing provider has finished',t=>{
 const {f,l}=temp(t)();initialize(f);
 observe(f,qq,'running_record_only');prove(l,qs,100);
 A.equal(card(l,qs).artifact.status,'artifact_verified');
 A.equal(card(l,qs).review,undefined);
 A.equal(select(l,qs),'not_ready_for_review');
 observe(f,qq,done,102,2);
 A.equal(card(l,qs,102).review.status,'review_available');
 A.equal(select(l,qs,102,{actor:'fixture-worker',verdict:'accepted'}),'not_authorized');
 A.equal(select(l,qs,102),'recorded');
 A.equal(card(l,qs,102).stage,done);
 A.equal(card(l,qs,102).review.status,'accepted');
});
test('two SQLite connections and a cold restart yield one immutable decision without touching notification',t=>{
 const open=temp(t);let a=open(),b=open();initialize(a.f);
 for(const [r,p] of [[qq,qs],[dc,ds]]){observe(a.f,r,done);prove(a.l,p,100);}
 const sending=a.f.claim(qq,100);
 A.equal(sending.status,'claimed');A.equal(a.f.take(qq,sending.ticket,100).status,'offline_handoff');
 const baseline=card(a.l,qs);A.equal(baseline.receipt,'awaiting_receipt');
 A.equal(select(a.l,qs,102,choice('changes_requested')),'recorded');
 A.equal(select(b.l,qs,103,choice()),'review_conflict');
 A.equal(select(b.l,qs,104,choice('changes_requested')),'already_recorded');
 a.close();b.close();a=open();
 const x=card(a.l,qs,106);
 A.equal(x.review.status,'changes_requested');A.equal(x.stage,baseline.stage);A.equal(x.receipt,baseline.receipt);
 A.equal(card(a.l,ds,106).review.status,'review_available');
 A.equal(a.db.prepare('select count(*) n from fixture_artifact_review').get().n,1);
 A.doesNotMatch(JSON.stringify(x),/fixture-|[0-9a-f]{64}|decided_at/);
});
test('the next output version, even with identical bytes, starts over and rejects delayed clicks',t=>{
 const open=temp(t),a=open(),b=open();initialize(a.f);observe(a.f,qq,done);
 prove(a.l,qs,100);A.equal(select(a.l,qs),'recorded');
 const q2=pin(qq,2);prove(b.l,q2,101);
 A.equal(a.db.prepare('select count(*) n from fixture_artifact_review').get().n,0);
 A.equal(select(a.l,qs,102),'output_changed');
 A.equal(card(a.l,q2,102).review.status,'review_available');
 A.equal(select(a.l,q2,102),'recorded');
 A.equal(select(b.l,{...q2,room:dc.room},103),'not_authorized');
 A.equal(select(b.l,{...q2,project:'fixture-other'},103),'output_changed');
 A.equal(select(b.l,{...q2,checkpoint:'fixture-wrong'},103),'output_changed');
});
test('fresh read, independent workspace, refusal and expiry gate the visit and the selection',t=>{
 const {f,l}=temp(t)();initialize(f);observe(f,qq,done);prove(l,qs,100);
 const checking=l.beginRead(qs,101);
 A.equal(select(l,qs,101),'requires_recheck');
 A.equal(l.finishRead(qs,checking,{state:'forbidden'},102),'held');
 A.equal(card(l,qs,102).review,undefined);
 A.equal(select(l,qs,102),'requires_recheck');
 read(l,qs,103);
 A.equal(l.recordMockReview(qs,choice(),103,{...evidence([qs]),observations:[]}),'requires_recheck');
 A.equal(card(l,qs,224).review,undefined);
 A.equal(select(l,qs,224),'requires_recheck');
 read(l,qs,225);
 A.equal(select(l,qs,225),'not_ready_for_review');
});
test('explicit provider denial hides an existing review and cannot be used to record against a new grant',t=>{
 const open=temp(t);let a=open();initialize(a.f);
 let start=a.f.reserveRead(qq,100,hash('same fixture source'));A.equal(a.f.settleRead(qq,start,100,()=>({stage:done}),hash('same fixture source')),'stored');
 prove(a.l,qs,100);A.equal(select(a.l,qs),'recorded');
 start=a.f.reserveRead(qq,101,hash('same fixture source'));
 A.equal(a.f.settleRead(qq,start,101,()=>({stage:null,authorizationRequired:true}),hash('same fixture source')),'held_without_source');
 a.close();a=open();
 A.equal(card(a.l,qs,102).status,'source_authorization_required');
 A.equal(card(a.l,qs,102).review,undefined);
 A.equal(select(a.l,qs,102),'not_authorized');
 A.equal(a.f.revoke(qq.lane,qq.owner,1),'revoked');
 const next={...qq,epoch:2,grant:2};
 A.equal(a.f.register(next),'registered');observe(a.f,next,done,104);
 const newPin=pin(next);prove(a.l,newPin,104);
 A.equal(card(a.l,newPin,104).review.status,'review_available');
 A.equal(select(a.l,qs,104),'not_authorized');
 A.equal(a.db.prepare('select count(*) n from fixture_artifact_review').get().n,0);
});
test('a stored artifact in a fork requires an independent parent checkpoint and the fork workspace',t=>{
 const {f,l}=temp(t)();initialize(f);observe(f,dc,done);
 prove(l,ds,100);
 const parent={project:ds.project,region:'fixture-intl',session:'fixture-parent',workspace:'fixture-parent-workspace',kind:'root',verified:true};
 const fork={...parent,session:ds.session,workspace:ds.workspace,parent:parent.session,kind:'fork',checkpoint:'fixture-parent-save',checkpointWorkspace:parent.workspace};
 const saved={project:ds.project,region:'fixture-intl',checkpoint:fork.checkpoint,workspace:parent.workspace,state:'saved'};
 const b={bindings:[ds],observations:[parent,fork],checkpoints:[saved]};
 A.equal(l.view([ds],100,b).cards[0].review.status,'review_available');
 A.equal(l.recordMockReview(ds,choice(),100,{...b,checkpoints:[]}),'requires_recheck');
 A.equal(l.recordMockReview({...ds,workspace:parent.workspace},choice(),100,b),'output_changed');
 A.equal(l.recordMockReview(ds,choice(),100,b),'recorded');
 A.equal(l.view([ds],100,b).cards[0].workspaceLineage.relation,'from_checkpoint');
});
test('static preview separates human review from source status and delivery',async()=>{
 const {renderReviewReplay,collectReviewReplay}=await import('../workspace/artifact-review-replay.mjs');
 A.deepEqual(collectReviewReplay().map(frame=>frame.cards.map(c=>c.review?.status??null)),
 [[null,'review_available'],[null,'changes_requested'],[null,'review_available'],['review_available','accepted'],['review_available',null]]);
 const html=renderReviewReplay();
 const cases=html.split('<details').slice(1);
 A.match(cases[1],/退回修改[\s\S]+等待原回执/);
 A.match(cases[3],/已通过验收[\s\S]+等待原回执/);
 A.doesNotMatch(cases[4].split('aria-label="Discord"')[1],/通过验收|退回修改|产物已核对|待验收/);
 A.doesNotMatch(html,/fixture-|<script|\shref=|[0-9a-f]{64}/);
});
