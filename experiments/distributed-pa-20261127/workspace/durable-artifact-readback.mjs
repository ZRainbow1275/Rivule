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
export function openDurableArtifactLedger(db,fence){
 db.exec(`CREATE TABLE IF NOT EXISTS fixture_artifact_ledger(
  identity TEXT PRIMARY KEY, lane TEXT NOT NULL UNIQUE, manifest TEXT NOT NULL,
  output_rev INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0,
  nonce_hash TEXT, started INTEGER, proof_state TEXT, checked INTEGER, hold INTEGER NOT NULL DEFAULT 0,
  touched INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS fixture_artifact_review(
  identity TEXT PRIMARY KEY, manifest_sha TEXT NOT NULL,
  verdict TEXT NOT NULL, decided_at INTEGER NOT NULL
 )`);
 const get=db.prepare('SELECT * FROM fixture_artifact_ledger WHERE identity=?');
 const lane=db.prepare('SELECT identity,manifest FROM fixture_artifact_ledger WHERE lane=?');
 const remove=db.prepare('DELETE FROM fixture_artifact_ledger WHERE lane=?');
 const add=db.prepare('INSERT INTO fixture_artifact_ledger(identity,lane,manifest,output_rev,touched) VALUES(?,?,?,?,?)');
 const advance=db.prepare(`UPDATE fixture_artifact_ledger SET manifest=?,output_rev=?,nonce_hash=NULL,started=NULL,
  proof_state=NULL,checked=NULL,touched=? WHERE identity=?`);
 const issue=db.prepare(`UPDATE fixture_artifact_ledger SET generation=?,nonce_hash=?,started=?,touched=? WHERE identity=?`);
 const write=db.prepare(`UPDATE fixture_artifact_ledger SET nonce_hash=NULL,started=NULL,proof_state=?,checked=?,hold=?,touched=? WHERE identity=?`);
 const resolution=db.prepare('SELECT manifest_sha,verdict,decided_at FROM fixture_artifact_review WHERE identity=?');
 const clearReview=db.prepare('DELETE FROM fixture_artifact_review WHERE identity=?');
 const recordReview=db.prepare('INSERT INTO fixture_artifact_review(identity,manifest_sha,verdict,decided_at) VALUES(?,?,?,?)');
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
     clearReview.run(prior.identity);
     remove.run(p.lane);
    }
    add.run(id,p.lane,JSON.stringify(p),p.outputRevision,now);return 'pinned';
   }
   if(now<r.touched||p.outputRevision<r.output_rev)return 'stale';
   if(p.outputRevision===r.output_rev)return r.manifest===JSON.stringify(p)?'unchanged':'conflict';
   clearReview.run(id);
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
  if(!id||!int(now)||!verdicts.has(verdict))return 'invalid';
  if(actor!=='fixture-human-reviewer')return 'not_authorized';
  return inside('BEGIN IMMEDIATE',()=>{
   if(!authorized(p,now))return 'not_authorized';
   const r=get.get(id), encoded=JSON.stringify(p);
   if(!r||r.manifest!==encoded)return 'output_changed';
   const {original}=project([take(p,bound)],now,lineage);
   const card=original?.cards?.[0],manifest=hash(encoded);
   if(card?.artifact?.status!=='artifact_verified'||r.nonce_hash!==null||now<r.touched)return 'requires_recheck';
   const old=resolution.get(id);
   if(old)return old.manifest_sha===manifest&&old.verdict===verdict&&now>=old.decided_at?'already_recorded':'review_conflict';
   if(!canReview(card))return 'not_ready_for_review';
   recordReview.run(id,manifest,verdict,now);return 'recorded';
  });
 }
 return Object.freeze({pin,beginRead,finishRead,view,recordMockReview});
}
