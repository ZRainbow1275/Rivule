import test from 'node:test';
import A from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
import {openDurableArtifactLedger} from '../workspace/durable-artifact-readback.mjs';

const b=Buffer.from('fixture output');
const hash=x=>createHash('sha256').update(x).digest('hex');
const qq={lane:'fixture-qq',owner:'fixture-owner',work:'fixture-work-qq',epoch:1,region:'domestic',destRegion:'domestic',label:'review',channel:'qq',room:'fixture-qq-room',scope:'fixture-scope',grant:1,project:'fixture-project'};
const dc={...qq,lane:'fixture-dc',room:'fixture-dc-room',channel:'discord',region:'intl',destRegion:'intl'};
const done='provider_done_review_required';
const pin=(r,n=1)=>({...r,session:'fixture-session-'+r.lane,workspace:'fixture-workspace-'+r.lane,checkpoint:'fixture-saved-'+n,digest:hash(b),outputRevision:n});
const q=pin(qq),d=pin(dc);const reviewer='fixture-reviewer-alfa',second='fixture-reviewer-beta';
const consent=(revision=1,expires=115,who=reviewer)=>({owner:qq.owner,reviewer:who,revision,expires});
const choice=(grantRevision=1,actor=reviewer,actionId='fixture-decision-1',verdict='accepted')=>({grantRevision,actor,actionId,verdict});
const evidence=ps=>({bindings:ps,observations:ps.map(({session,workspace,project,region})=>({session,workspace,project,region:'fixture-'+region,kind:'root',verified:true}))});
function openers(t){
 const folder=mkdtempSync(join(tmpdir(),'review-lab-')),c=new Set;
 t.after(()=>{for(const db of c)db.close();rmSync(folder,{recursive:true,force:true});});
 return ()=>{
  const db=new DatabaseSync(join(folder,'test.sqlite'));c.add(db);
  const f=openStatusFence(db),l=openDurableArtifactLedger(db,f,{strictReviewGrants:true});
  return {db,f,l,close(){db.close();c.delete(db);}};
 };
}
const stage=(f,r,now=100)=>A.equal(f.observe({...r,revision:1,stage:done,seen:now,proof:'own_source_read'},now),'stored');
const read=(l,p,now)=>A.equal(l.finishRead(p,l.beginRead(p,now),{state:'bytes',bytes:b,checkpoint:p.checkpoint,checkpointCommitted:true},now),'verified');
function start(x){
 for(const p of [q,d]){A.equal(x.f.register(p),'registered');stage(x.f,p);A.equal(x.l.pin(p,100),'pinned');read(x.l,p,100);}
}
const choose=(l,p=q,a=choice(),n=100)=>l.recordMockReview(p,a,n,evidence([p]));
const lookup=(l,p=q,a=choice(),n=100)=>l.readMockReviewReceipt(p,a,n,evidence([p]));

test('provider status and byte evidence do not grant the power to accept',t=>{
 const x=openers(t)();start(x);
 A.equal(x.l.view([q],100,evidence([q])).cards[0].artifact.status,'artifact_verified');
 A.equal(choose(x.l),'not_authorized');
 A.equal(x.l.configureMockReviewer(q,{...consent(),owner:'fixture-provider'},100),'not_authorized');
 A.equal(x.l.configureMockReviewer(q,consent(1,115,'fixture-provider'),100),'not_authorized');
 A.equal(x.l.configureMockReviewer(q,consent(),100),'granted');
 A.equal(choose(x.l,q,choice(1,second)),'not_authorized');
 A.equal(choose(x.l,q),'recorded');A.equal(choose(x.l,d),'not_authorized');
 A.throws(()=>openDurableArtifactLedger(x.db,x.f),/policy differs/);
});
test('reply can disappear after local commit; cold lookup reads exact decision without new write or resend',t=>{
 const reopen=openers(t);let x=reopen();start(x);
 const notice=x.f.claim(qq,100);A.equal(x.f.take(qq,notice.ticket,100).status,'offline_handoff');
 A.equal(x.l.configureMockReviewer(q,consent(),101),'granted');
 A.equal(choose(x.l,q,choice(),102),'recorded');x.close();x=reopen();
 const started=x.db.prepare('select total_changes() n').get().n;
 A.deepEqual(lookup(x.l,q,choice(),103),{status:'recorded',verdict:'accepted'});
 A.deepEqual(lookup(x.l,q,choice(1,reviewer,'fixture-different'),103),{status:'no_receipt'});
 A.deepEqual(lookup(x.l,d,choice(),103),{status:'not_authorized'});
 A.deepEqual(lookup(x.l,{...q,checkpoint:'fixture-different'},choice(),103),{status:'not_authorized'});
 A.equal(x.db.prepare('select total_changes() n').get().n,started);
 const card=x.l.view([q],103,evidence([q])).cards[0];
 A.equal(card.receipt,'awaiting_receipt');A.equal(card.stage,done);A.equal(card.review.status,'accepted');
 A.equal(choose(x.l,q,choice(),104),'already_recorded');
 A.equal(choose(x.l,q,choice(1,reviewer,'fixture-other-action'),104),'review_conflict');
});
test('expired, revoked and not-yet-issued grants cannot be reused regardless of fresh evidence',t=>{
 const reopen=openers(t),a=reopen(),b=reopen();start(a);
 A.equal(a.l.configureMockReviewer(q,consent(1,103),101),'granted');
 A.equal(choose(b.l,q,choice(),100),'not_authorized');
 A.equal(choose(b.l,q,choice(),104),'not_authorized');
 A.deepEqual(lookup(b.l,q,choice(),104),{status:'not_authorized'});
 A.equal(a.l.configureMockReviewer(q,consent(2,114),105),'granted');
 A.equal(a.l.revokeMockReviewer(q,{owner:q.owner,revision:2},106),'revoked');
 A.equal(choose(b.l,q,choice(2),106),'not_authorized');
 A.equal(b.l.configureMockReviewer(q,consent(2,115),107),'stale_grant');
 A.equal(a.l.configureMockReviewer(q,consent(3,115,second),107),'granted');
 A.equal(choose(b.l,q,choice(3),108),'not_authorized');
 A.equal(choose(b.l,q,choice(3,second),108),'recorded');
});
test('new manifest retires the review grant even for identical bytes; original click refuses silently',t=>{
 const {f,l}=openers(t)();start({f,l});A.equal(l.configureMockReviewer(q,consent(4),100),'granted');
 const v2=pin(qq,2);A.equal(l.pin(v2,101),'pinned');read(l,v2,101);
 A.equal(choose(l,q,choice(4),102),'not_authorized');
 A.equal(choose(l,v2,choice(4),102),'not_authorized');
 A.equal(l.configureMockReviewer(v2,consent(4),103),'stale_grant');
 A.equal(l.configureMockReviewer(v2,consent(5),103),'granted');
 A.equal(choose(l,v2,choice(5),103),'recorded');
 A.equal(f.revoke(qq.lane,qq.owner,1),'revoked');
 A.deepEqual(lookup(l,v2,choice(5),104),{status:'not_authorized'});
 A.equal(l.view([v2,d],104,evidence([v2,d])).cards[1].artifact.status,'artifact_verified');
});
test('a confirmed reviewer can read only after rechecking the artifact and can never certify the provider',t=>{
 const {f,l}=openers(t)();start({f,l});A.equal(l.configureMockReviewer(q,consent(),100),'granted');
 A.equal(choose(l),'recorded');
 const inspect=l.beginRead(q,101);A.equal(l.finishRead(q,inspect,{state:'forbidden'},102),'held');
 A.deepEqual(lookup(l,q,choice(),102),{status:'requires_recheck'});
 A.equal(l.view([q],102,evidence([q])).cards[0].review,undefined);
 read(l,q,103);
 A.deepEqual(lookup(l,q,choice(),103),{status:'recorded',verdict:'accepted'});
 A.equal(l.view([q],103,evidence([q])).cards[0].stage,done);
});
