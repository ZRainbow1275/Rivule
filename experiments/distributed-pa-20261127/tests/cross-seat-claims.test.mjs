import test from 'node:test';
import A from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {buildClaimLineageVerifier,lineageEnvelope} from '../storage/verify-claim-lineage.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareAcceptedClaims} from '../storage/compare-accepted-claims.mjs';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
const hash=k=>createHash('sha256').update(k).digest('hex');
const pin={owner:'lab-owner',epoch:1,claim:'opening-count',policy:hash('shared-definition')};
const entry=(key,value)=>({...pin,state:'accepted',value,unit:'count',artifact:hash(key),basis:hash('basis-'+key),
 source:'source-'+key,seat:'seat-'+key,worker:'work-'+key,receipt:'receipt-'+key});
const left=entry('left',17),right=entry('right',19),third=entry('third',17);
const d=(changes={})=>({...third,authority:'coordinator-reviewed-adjudication',pair:[left.artifact,right.artifact].sort(),...changes});
test('independent subject, seat, source, receipt and evidence are all required to corroborate',()=>{
 A.equal(compareAcceptedClaims({pin,left,right:{...right,value:17}}).decision,'corroborated_preview');
 for(const k of ['worker','seat','source','receipt','artifact','basis'])
  A.equal(compareAcceptedClaims({pin,left,right:{...right,value:17,[k]:left[k]}}).decision,'independence_not_verified');
 A.equal(compareAcceptedClaims({pin,left,right:{...right,unit:'minutes'}}).decision,'comparison_incompatible');
});
test('scope, epoch, policy, result identities and authority fence a contrary reading',()=>{
 A.equal(compareAcceptedClaims({pin,left,right}).decision,'contradictory_hold');
 A.deepEqual(compareAcceptedClaims({pin,left,right,decision:d()}).proof?.value,17);
 for(const patch of [{epoch:2},{authority:'worker'},{pair:[left.artifact,'a'.repeat(64)]},{value:21},{source:left.source},{unit:'minutes'}])
  A.equal(compareAcceptedClaims({pin,left,right,decision:d(patch)}).decision,'contradictory_hold');
 const swapped=compareAcceptedClaims({pin,left:right,right:left,decision:d()});
 A.deepEqual(swapped,compareAcceptedClaims({pin,left,right,decision:d()}));
 A.equal(compareAcceptedClaims({pin,left,right:{...right,value:17,epoch:2}}).decision,'waiting_for_accepted_sources');
 A.equal(compareAcceptedClaims({pin,left:{...left,artifact:hash('new-left')},right,decision:d()}).decision,'contradictory_hold');
});
for(const signedMode of [false,true])test('cross-seat contradiction survives cold reopen; only reconciled proof unlocks dependent synthesis'+(signedMode?' with verified lineage':''),t=>{
 const root=mkdtempSync(join(tmpdir(),'rv-claim-fence-')),file=join(root,'claim.sqlite'),dbs=[];
 let adjudication;
 const scope='claim-fence', scoped={...pin,scope};
 const keys=generateKeyPairSync('ed25519');
 const issuerRegistry=signedMode?[{issuer:'lab-origin',revision:1,publicKey:keys.publicKey.export({format:'pem',type:'spki'})}]:undefined;
 const verifyLineage=issuerRegistry&&buildClaimLineageVerifier(issuerRegistry);
 const known=(item,root=item?.source)=>{
  if(!signedMode||!item)return item;
  const data={...item,scope};
  const packet={...data,purpose:'rivule-claim-origin-v1',issuer:'lab-origin',revision:1,
   principal:item.worker,roots:[hash(root)],pair:item.pair??null};
  return {...data,lineage:{...packet,signature:sign(null,Buffer.from(lineageEnvelope(packet,scoped)),keys.privateKey).toString('base64url')}};
 };
 const pairFrom=(j,id,item)=>{
  const takes=j.events.filter(x=>x.command?.task===id).map(x=>x.command);
  if(!takes.some(x=>x.type==='accept'&&x.artifact===item.artifact)||
     !takes.some(x=>x.type==='reported'&&x.receipt===item.receipt&&x.artifact===item.artifact))return null;
  return known(item);
 };
 const open=()=>{
  const db=new DatabaseSync(file);dbs.push(db);
  const journal=makeSqlJournal({
   claimComparisonFixture:{scope:'claim-fence',task:'review',issuerRegistry,resolve:j=>({
    pin,left:pairFrom(j,'left',left),right:pairFrom(j,'right',right),decision:adjudication
   })},
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const x=fn();db.exec('COMMIT');return x;}catch(e){db.exec('ROLLBACK');throw e;}}
  });journal.prepare();return journal;
 };
 t.after(()=>{for(const q of dbs)q.close();rmSync(root,{recursive:true,force:true});});
 const a=open(),b=open(),lead={scope,role:'coordinator',subject:'lead'};
 const current=q=>q.projectAll(scope);
 let serial=0;
 function append(q,auth,cmd,profile,override={}){
  return q.append({auth,at:100+serial,profile,expectedVersion:current(q).asOfVersion,
   command:{id:'cmd-'+(++serial),...cmd},...override});
 }
 const add=(task,requires)=>append(a,lead,{type:'add',task,capability:'read',requires,allowedRegions:['cn-mainland'],inputDigest:hash(task)});
 add('left',[]);add('right',[]);add('review',['left','right']);add('merge',['review']);add('independent',[]);
 const card=(q,id)=>current(q).cards.find(x=>x.task===id);
 function submit(q,id,item,digest=item.artifact,accept=true){
  const auth={scope,role:'worker',subject:item.worker},profile={worker:item.worker,provider:'fixture',lane:item.seat,ready:true,authorized:true,dataRegions:['cn-mainland'],capabilities:['read']};
  append(q,auth,{type:'claim',task:id,worker:item.worker,leaseMs:1000},profile);
  append(q,auth,{type:'begin',task:id,fence:1},profile);
  append(q,auth,{type:'acknowledged',task:id,fence:1,receipt:item.receipt},profile);
  append(q,auth,{type:'reported',task:id,fence:1,receipt:item.receipt,artifact:digest},profile);
  if(accept)append(q,lead,{type:'accept',task:id,fence:1,artifact:digest});
 }
 submit(a,'left',left);submit(b,'right',right);
 const frames=[],phase=(q,decision)=>frames.push({decision,merge:card(q,'merge').state,review:card(q,'review').state,
  independent:card(q,'independent').state,originalRuns:q.outboxAfter(scope).filter(x=>x.phase==='begin'&&['left','right'].includes(x.task)).length});
 const fromJournal=(q,key,item)=>known({...item,state:card(q,key).state});
 const context={pin:signedMode?scoped:pin,verifyLineage};
 const candidate=q=>compareAcceptedClaims({...context,left:fromJournal(q,'left',left),right:fromJournal(q,'right',right)});
 A.equal(candidate(b).decision,'contradictory_hold');A.equal(card(b,'merge').state,'blocked');phase(b,candidate(b).decision);
 submit(a,'independent',entry('separate',51));phase(b,candidate(b).decision);
 const cold=open();A.deepEqual(current(cold),current(b));const outbox=cold.outboxAfter(scope);
 A.equal(compareAcceptedClaims({pin,left,right,decision:d({pair:['0'.repeat(64),'1'.repeat(64)]})}).decision,'contradictory_hold');
 A.deepEqual(cold.outboxAfter(scope),outbox);phase(cold,'stale_adjudication_discarded');
 const p=compareAcceptedClaims({...context,left:fromJournal(cold,'left',left),right:fromJournal(cold,'right',right),decision:known(d())});
 A.equal(p.decision,'adjudicated_preview');A.equal(card(cold,'merge').state,'blocked');
 const digest=hash(p.proof.digestInput);
 submit(cold,'review',third,digest,false);
 const beforeAccept=current(cold);
 adjudication=d({pair:['0'.repeat(64),'1'.repeat(64)]});
 A.throws(()=>append(cold,lead,{type:'accept',task:'review',fence:1,artifact:digest}),{code:'claim_comparison_not_certified'});
 A.deepEqual(current(cold),beforeAccept);
 if(signedMode){
   adjudication=known(d(),left.source);
   const before=cold.outboxAfter(scope);
   A.throws(()=>append(cold,lead,{type:'accept',task:'review',fence:1,artifact:digest}),{code:'claim_comparison_not_certified'});
   A.deepEqual(cold.outboxAfter(scope),before);
 }
 adjudication=known(d());
 A.throws(()=>append(b,lead,{type:'accept',task:'review',fence:1,artifact:hash('another report')}),{code:'claim_comparison_not_certified'});
 append(cold,lead,{type:'accept',task:'review',fence:1,artifact:digest});
 A.equal(card(a,'merge').state,'ready');phase(cold,'adjudication_accepted');
 A.deepEqual(frames.map(x=>x.originalRuns),[2,2,2,2]);
 A.deepEqual(frames.map(x=>x.merge),['blocked','blocked','blocked','ready']);
 if(!signedMode&&process.env.RIVULE_CROSS_SEAT_REPLAY==='1')console.log('RIVULE_CROSS_SEAT_REPLAY:'+JSON.stringify(frames));
});
