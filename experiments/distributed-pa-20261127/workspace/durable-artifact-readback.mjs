// Synthetic readback only: no provider, file access or notification transport.
import {createHash,randomBytes} from 'node:crypto';
import {viewBoardWithArtifact} from './board-artifact-readback.mjs';

const bound=['lane','owner','work','epoch','region','scope','grant','channel','room','project'];
const pinKeys=[...bound,'session','workspace','outputRevision','checkpoint','digest'];
const own=(o,k)=>o&&typeof o==='object'?Object.getOwnPropertyDescriptor(o,k)?.value:undefined;
const take=(o,ks)=>Object.fromEntries(ks.map(k=>[k,own(o,k)]));
const list=a=>Array.isArray(a)&&a.length<=32;
const copy=(a,keys)=>Array.from({length:a.length},(_,i)=>take(own(a,i),keys));
const int=x=>Number.isSafeInteger(x)&&x>0;
const token=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,38}$/.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const digestKey=(o,keys)=>hash(JSON.stringify(keys.map(k=>o[k])));
const validRow=v=>['lane','owner','work','scope','room','project'].every(k=>token(v[k]))&&int(v.epoch)&&int(v.grant)&&
 ['domestic','intl'].includes(v.region)&&['qq','discord'].includes(v.channel);
const validPin=p=>validRow(p)&&['session','workspace','checkpoint'].every(k=>token(p[k]))&&int(p.outputRevision)&&hex(p.digest);
const maxAge=120;

const verdicts=new Map([['accepted','已通过验收'],['changes_requested','退回修改']]);
export function openDurableArtifactLedger(db,fence,{strictReviewGrants=false}={}){
 db.exec('BEGIN IMMEDIATE');
 try{db.exec(`CREATE TABLE IF NOT EXISTS fixture_artifact_ledger(
  identity TEXT PRIMARY KEY, lane TEXT NOT NULL UNIQUE, manifest TEXT NOT NULL,
  output_rev INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0,
  nonce_hash TEXT, started INTEGER, proof_state TEXT, checked INTEGER, hold INTEGER NOT NULL DEFAULT 0,
  touched INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS fixture_artifact_review(
  identity TEXT PRIMARY KEY, manifest_sha TEXT NOT NULL,
  verdict TEXT NOT NULL, decided_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS fixture_artifact_review_grant(
  identity TEXT PRIMARY KEY, revision INTEGER NOT NULL, reviewer TEXT NOT NULL,
  manifest_sha TEXT NOT NULL, issued_at INTEGER NOT NULL, expires INTEGER NOT NULL, active INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS fixture_artifact_review_policy(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), strict INTEGER NOT NULL
 )`);
 db.prepare('INSERT OR IGNORE INTO fixture_artifact_review_policy VALUES(1,?)').run(strictReviewGrants?1:0);
 if(db.prepare('SELECT strict FROM fixture_artifact_review_policy WHERE singleton=1').get().strict!==(strictReviewGrants?1:0))
  throw new Error('Review policy differs from the persisted fixture');
 if(!db.prepare('PRAGMA table_info(fixture_artifact_review)').all().some(r=>r.name==='action_sha')){
  db.exec('ALTER TABLE fixture_artifact_review ADD COLUMN action_sha TEXT');
 }
 db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
 const get=db.prepare('SELECT * FROM fixture_artifact_ledger WHERE identity=?');
 const lane=db.prepare('SELECT identity,manifest FROM fixture_artifact_ledger WHERE lane=?');
 const remove=db.prepare('DELETE FROM fixture_artifact_ledger WHERE lane=?');
 const add=db.prepare('INSERT INTO fixture_artifact_ledger(identity,lane,manifest,output_rev,touched) VALUES(?,?,?,?,?)');
 const advance=db.prepare(`UPDATE fixture_artifact_ledger SET manifest=?,output_rev=?,nonce_hash=NULL,started=NULL,
  proof_state=NULL,checked=NULL,touched=? WHERE identity=?`);
 const issue=db.prepare(`UPDATE fixture_artifact_ledger SET generation=?,nonce_hash=?,started=?,touched=? WHERE identity=?`);
 const write=db.prepare(`UPDATE fixture_artifact_ledger SET nonce_hash=NULL,started=NULL,proof_state=?,checked=?,hold=?,touched=? WHERE identity=?`);
 const resolution=db.prepare('SELECT manifest_sha,verdict,decided_at,action_sha FROM fixture_artifact_review WHERE identity=?');
 const clearReview=db.prepare('DELETE FROM fixture_artifact_review WHERE identity=?');
 const recordReview=db.prepare('INSERT INTO fixture_artifact_review(identity,manifest_sha,verdict,decided_at,action_sha) VALUES(?,?,?,?,?)');
 const reviewerGrant=db.prepare('SELECT * FROM fixture_artifact_review_grant WHERE identity=?');
 const holdGrant=db.prepare('UPDATE fixture_artifact_review_grant SET active=0 WHERE identity=?');
 const upsertGrant=db.prepare(`INSERT INTO fixture_artifact_review_grant VALUES(?,?,?,?,?,?,1)
  ON CONFLICT(identity) DO UPDATE SET revision=excluded.revision,reviewer=excluded.reviewer,
   manifest_sha=excluded.manifest_sha,issued_at=excluded.issued_at,expires=excluded.expires,active=1`);
 const inside=(mode,fn)=>{
  db.exec(mode);
  try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}
 };
 const authorized=(row,now)=>{
  const v=fence.view(row,now);
  return v?.status!=='not_authorized'&&v?.status!=='source_authorization_required'&&!!v;
 };
 function pin(input,now){
  const p=take(input,pinKeys);
  if(!validPin(p)||!int(now))return 'invalid';
  return inside('BEGIN IMMEDIATE',()=>{
   if(!authorized(p,now))return 'not_authorized';
   const id=digestKey(p,bound),r=get.get(id),prior=lane.get(p.lane);
   // One row per lane. Old grants are retained until a new exact grant pins
   // its own manifest; the joined board projection never exposes them.
   if(!r){
    if(prior){
     const old=JSON.parse(prior.manifest);
     if(p.grant<=old.grant)return 'conflict';
     clearReview.run(prior.identity);holdGrant.run(prior.identity);
     remove.run(p.lane);
    }
    add.run(id,p.lane,JSON.stringify(p),p.outputRevision,now);return 'pinned';
   }
   if(now<r.touched||p.outputRevision<r.output_rev)return 'stale';
   if(p.outputRevision===r.output_rev)return r.manifest===JSON.stringify(p)?'unchanged':'conflict';
   clearReview.run(id);holdGrant.run(id);
   advance.run(JSON.stringify(p),p.outputRevision,now,id);return 'pinned';
  });
 }
 function beginRead(input,now){
  const p=take(input,pinKeys);
  if(!validPin(p)||!int(now))return null;
  return inside('BEGIN IMMEDIATE',()=>{
   if(!authorized(p,now))return null;
   const id=digestKey(p,bound),r=get.get(id);
   if(!r||r.manifest!==JSON.stringify(p)||now<r.touched||!int(r.generation+1))return null;
   const generation=r.generation+1,nonce=randomBytes(24).toString('hex');
   issue.run(generation,hash(nonce),now,now,id);
   return Object.freeze({generation,started:now,nonce});
  });
 }
 function finishRead(input,ticket,result,now){
  const p=take(input,pinKeys),{generation,started,nonce}=take(ticket,['generation','started','nonce']);
  if(!validPin(p)||!int(now)||!int(generation)||!int(started)||typeof nonce!=='string'||!/^[a-f0-9]{48}$/.test(nonce))return 'invalid';
  return inside('BEGIN IMMEDIATE',()=>{
   if(!authorized(p,now))return 'not_authorized';
   const id=digestKey(p,bound),r=get.get(id);
   if(!r||r.manifest!==JSON.stringify(p)||r.generation!==generation||r.started!==started||r.nonce_hash!==hash(nonce))return 'older_read';
   if(now<r.touched||now<started)return 'stale';
   if(now-started>maxAge){write.run(null,null,r.hold,now,id);return 'expired';}
   const state=own(result,'state'),bytes=own(result,'bytes');
   if(state==='forbidden'){write.run(null,null,1,now,id);return 'held';}
   if(state==='bytes'&&own(result,'checkpoint')===p.checkpoint&&own(result,'checkpointCommitted')===true&&
      Buffer.isBuffer(bytes)&&bytes.length<=65536&&hash(bytes)===p.digest){
    write.run('verified_bytes',started,0,now,id);return 'verified';
   }
   // An unavailable or mismatched result cannot lift a prior explicit hold.
   write.run(null,null,r.hold,now,id);return 'unconfirmed';
  });
 }
 function project(requests,now,lineage){
  const bindings=own(lineage,'bindings'),observations=own(lineage,'observations'),checkpoints=own(lineage,'checkpoints');
  const ids=[...new Set(requests.filter(validRow).map(v=>digestKey(v,bound)))];
  const rows=ids.length?db.prepare(`SELECT a.identity,a.manifest,a.proof_state,a.checked,a.hold,
   a.nonce_hash IS NOT NULL AS pending,t.manifest_sha,t.verdict,t.decided_at FROM fixture_artifact_ledger AS a
   LEFT JOIN fixture_artifact_review AS t ON a.identity=t.identity
   WHERE a.identity IN (${ids.map(()=>'?').join(',')})`).all(...ids):[];
  const byIdentity=new Map(),manifests=[],artifactReads=[];
  for(const r of rows){
   const p=JSON.parse(r.manifest);manifests.push(p);byIdentity.set(r.identity,r);
   if(r.hold===1)artifactReads.push({...p,state:'forbidden'});
   else if(r.proof_state==='verified_bytes')artifactReads.push({...p,state:'verified_bytes',seen:r.checked,matchedBytes:true,checkpointCommitted:true});
  }
  const original=viewBoardWithArtifact(fence,requests,now,{bindings,observations,checkpoints,manifests,artifactReads});
  return {original,byIdentity};
 }
 function canReview(card){
  return card?.status==='observed'&&card.artifact?.status==='artifact_verified'&&card.stage==='provider_done_review_required';
 }
 function view(targets,now,lineage={}){
  if(!list(targets)||!int(now))return {status:'invalid_batch'};
  const requests=copy(targets,bound);
  return inside('BEGIN',()=>{
   const {original,byIdentity}=project(requests,now,lineage);
   if(original.status!=='snapshot')return original;
   return {...original,cards:original.cards.map((card,i)=>{
    if(card.artifact?.status!=='artifact_verified')return card;
    const r=byIdentity.get(digestKey(requests[i],bound));
    if(r&&r.manifest_sha===hash(r.manifest)&&verdicts.has(r.verdict)&&r.decided_at<=now)
     return {...card,review:{status:r.verdict,text:verdicts.get(r.verdict)}};
    if(canReview(card)&&r&&!r.pending)return {...card,review:{status:'review_available',text:'待使用者验收'}};
    return card;
   })};
  });
 }
 // A real integration has to obtain the review action from a verified person.
 // This local method exercises only one known hard-coded synthetic actor.
 // Review is pinned to the exact output. It cannot send, settle the provider
 // or change a notification's receipt.
 function recordMockReview(input,choice,now,lineage={}){
  const p=take(input,pinKeys),actor=own(choice,'actor'),verdict=own(choice,'verdict'),id=validPin(p)?digestKey(p,bound):null;
  const revision=own(choice,'grantRevision'),intent=own(choice,'actionId');
  if(!id||!int(now)||!verdicts.has(verdict))return 'invalid';
  if(strictReviewGrants?(!token(actor)||!int(revision)||!token(intent)):actor!=='fixture-human-reviewer')return 'not_authorized';
  return inside('BEGIN IMMEDIATE',()=>{
   if(!authorized(p,now))return 'not_authorized';
   const r=get.get(id), encoded=JSON.stringify(p),manifest=hash(encoded);
   if(strictReviewGrants&&!grantAllows(id,actor,revision,manifest,now))return 'not_authorized';
   if(!r||r.manifest!==encoded)return 'output_changed';
   const {original}=project([take(p,bound)],now,lineage);
   const card=original?.cards?.[0];
   const action=strictReviewGrants?hash(JSON.stringify([actor,revision,intent,manifest])):null;
   if(card?.artifact?.status!=='artifact_verified'||r.nonce_hash!==null||now<r.touched)return 'requires_recheck';
   const old=resolution.get(id);
   if(old)return old.manifest_sha===manifest&&old.verdict===verdict&&old.action_sha===action&&now>=old.decided_at?'already_recorded':'review_conflict';
   if(!canReview(card))return 'not_ready_for_review';
   recordReview.run(id,manifest,verdict,now,action);return 'recorded';
  });
 }
 function grantAllows(id,actor,revision,manifest,now){
  const g=reviewerGrant.get(id);
  return g?.active===1&&g.reviewer===actor&&g.revision===revision&&g.manifest_sha===manifest&&now>=g.issued_at&&g.expires>=now;
 }
 // Synthetic room owner only. No app connector, incoming identity token or
 // provider control can call this as a production authorization path.
 function configureMockReviewer(input,request,now){
  const p=take(input,pinKeys),{owner,reviewer,revision,expires}=take(request,['owner','reviewer','revision','expires']);
  if(!strictReviewGrants||!validPin(p)||owner!==p.owner||!token(reviewer)||!reviewer.startsWith("fixture-reviewer-")||reviewer===owner||
     !int(revision)||!int(now)||!int(expires)||expires<=now||expires-now>90)return 'not_authorized';
  return inside('BEGIN IMMEDIATE',()=>{
   if(!authorized(p,now))return 'not_authorized';
   const id=digestKey(p,bound),r=get.get(id),old=reviewerGrant.get(id);
   if(!r||r.manifest!==JSON.stringify(p)||now<r.touched)return 'output_changed';
   if(old&&(old.revision>=revision||old.issued_at>now))return 'stale_grant';
   upsertGrant.run(id,revision,reviewer,hash(r.manifest),now,expires);
   return 'granted';
  });
 }
 function revokeMockReviewer(input,request,now){
  const p=take(input,pinKeys),{owner,revision}=take(request,['owner','revision']);
  if(!strictReviewGrants||!validPin(p)||owner!==p.owner||!int(revision)||!int(now))return 'not_authorized';
  return inside('BEGIN IMMEDIATE',()=>{
   if(!authorized(p,now))return 'not_authorized';
   const id=digestKey(p,bound),r=get.get(id),g=reviewerGrant.get(id);
   if(!r||r.manifest!==JSON.stringify(p)||!g||g.active!==1||g.revision!==revision||now<g.issued_at)return 'not_authorized';
   holdGrant.run(id);return 'revoked';
  });
 }
 function readMockReviewReceipt(input,request,now,lineage={}){
  const p=take(input,pinKeys),{actor,grantRevision,actionId}=take(request,['actor','grantRevision','actionId']);
  if(!strictReviewGrants||!validPin(p)||!token(actor)||!int(grantRevision)||!token(actionId)||!int(now))return {status:'not_authorized'};
  return inside('BEGIN',()=>{
   const id=digestKey(p,bound),manifest=hash(JSON.stringify(p));
   if(!authorized(p,now)||!grantAllows(id,actor,grantRevision,manifest,now))return {status:'not_authorized'};
   const r=get.get(id); if(!r||r.manifest!==JSON.stringify(p)||now<r.touched)return {status:'not_authorized'};
   const {original}=project([take(p,bound)],now,lineage);
   if(original?.cards?.[0]?.artifact?.status!=='artifact_verified')return {status:'requires_recheck'};
   const prior=resolution.get(id);
   const action=hash(JSON.stringify([actor,grantRevision,actionId,manifest]));
   if(prior?.manifest_sha!==manifest||prior.action_sha!==action||prior.decided_at>now||!verdicts.has(prior.verdict))
    return {status:'no_receipt'};
   return {status:'recorded',verdict:prior.verdict};
  });
 }
 return Object.freeze({pin,beginRead,finishRead,view,recordMockReview,configureMockReviewer,revokeMockReviewer,readMockReviewReceipt});
}
