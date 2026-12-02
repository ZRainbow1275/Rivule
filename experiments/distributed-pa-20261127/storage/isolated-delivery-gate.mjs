// Offline-only evidence join. Receives synthetic host receipts; no provider,
// network, dispatch, authentication bypass, runtime tool or actual acceptance.
import {createHash,verify} from 'node:crypto';
const scopeFields=['owner','seat','task'];
const bindingFields=[...scopeFields,'attempt','epoch','region','statusProvider','statusResource','statusGrant','artifactLane','artifactGrant'];
const statusFields=[...bindingFields,'evidenceId','sequence','observedAt','state'];
const artifactFields=[...bindingFields,'evidenceId','sequence','observedAt','digest','byteLength'];
const claimFields=[...scopeFields,'fence','ticket','cut','reviewer','expiresAt'];
const keyBytes=k=>k.export({type:'spki',format:'der'});
const alias=s=>typeof s==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,43}$/.test(s);
const seq=n=>Number.isSafeInteger(n)&&n>=1;
const stamp=n=>Number.isSafeInteger(n)&&n>=0;
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const sha=b=>createHash('sha256').update(b).digest('hex');
function exact(o,keys){
 if(o===null||typeof o!=='object'||![null,Object.prototype].includes(Object.getPrototypeOf(o))||Reflect.ownKeys(o).length!==keys.length)return null;
 const clean=Object.create(null);
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(o,k);if(!d?.enumerable||!Object.hasOwn(d,'value'))return null;clean[k]=d.value;}
 return Object.freeze(clean);
}
const pack=(domain,o,fields)=>JSON.stringify([domain,...fields.map(k=>o[k])]);
const key=s=>pack('rivule.lab.delivery.scope/1',s,scopeFields);
const fingerprint=b=>sha(pack('rivule.lab.delivery.binding/1',b,bindingFields));
const query=s=>{const x=exact(s,scopeFields);return x&&scopeFields.every(k=>alias(x[k]))?x:null;};
const statusEnum=new Map([
 ['n8n',new Map([['provider_done_artifact_required','done'],['provider_running','running'],
  ['provider_waiting_do_not_resume','waiting'],['provider_failed','failed'],['provider_cancelled','failed'],['provider_crashed','failed'],['provider_queued','running'],
  ['not_visible','unavailable'],['provider_rate_limited','unavailable'],['unexpected_execution_details','unavailable'],['scope_not_verified','unavailable'],['not_verified','unavailable']])],
 ['agno',new Map([['provider_done_review_required','done'],['running','running'],
  ['provider_waits_for_input','waiting'],['provider_waits_for_auth','waiting'],['queued','running'],
  ['provider_failed','failed'],['provider_cancelled','failed'],['provider_rejected','failed'],['not_visible','unavailable'],['not_verified','unavailable']])],
 ['manus-cue',new Map([
  ['exact_child_stopped_needs_review','cue_quiet'],
  ['provider_running','running'],['provider_background_work_running','running'],
  ['provider_waiting_no_action','waiting'],['provider_error_exact_child','failed'],
  ['provider_background_state_unverified','unavailable'],['main_stopped_attempt_not_closed','unavailable'],
  ['main_status_only','unavailable'],['original_delivery_unverified','unavailable'],['not_verified','unavailable']
 ])]
]);
function validBinding(b){
 return b&&[...scopeFields,'attempt','statusResource','statusGrant','artifactLane','artifactGrant'].every(k=>alias(b[k]))
  &&seq(b.epoch)&&['cn-fixture','intl-fixture'].includes(b.region)&&statusEnum.has(b.statusProvider)&&b.statusGrant!==b.artifactGrant;
}
export function artifactStatementBytes(record){
 const r=exact(record,artifactFields);
 if(!validBinding(r)||!alias(r.evidenceId)||!seq(r.sequence)||!stamp(r.observedAt)||!hex(r.digest)||
   !seq(r.byteLength)||r.byteLength>65_536)throw TypeError('Invalid synthetic artifact statement');
 return Buffer.from(pack('rivule.lab.delivery.artifact/1',r,artifactFields),'utf8');
}
export function reviewerAdmissionBytes(record){
 const r=exact(record,claimFields);
 if(!r||!scopeFields.every(k=>alias(r[k]))||!['fence','ticket','cut'].every(k=>hex(r[k]))||
    !alias(r.reviewer)||!stamp(r.expiresAt))throw TypeError('Invalid synthetic reviewer admission');
 return Buffer.from(pack('rivule.lab.delivery.reviewer-admission/1',r,claimFields),'utf8');
}
const view=(state,extra)=>Object.freeze(extra?{state,...extra}:{state});
const unavailable=()=>view('not_visible');
const systemMaxStalenessMs=120_000;
export function createSyntheticDeliveryGate(db,{enabled=false,clock,artifactPublicKey,verifyStatusAttestation,reviewerPublicKey}={}){
 if(enabled!==true)return Object.freeze({inspect:()=>view('disabled')});
 if(!db||typeof db.prepare!=='function'||typeof clock!=='function'||typeof verifyStatusAttestation!=='function'||
   artifactPublicKey?.type!=='public'||artifactPublicKey.asymmetricKeyType!=='ed25519')
  throw TypeError('Explicit synthetic host wiring with a local read-only status verifier is required');
 if(reviewerPublicKey!==undefined&&(reviewerPublicKey.type!=='public'||reviewerPublicKey.asymmetricKeyType!=='ed25519'||
    keyBytes(reviewerPublicKey).equals(keyBytes(artifactPublicKey))))throw TypeError('Use a separate synthetic reviewer key');
 db.exec(`
 CREATE TABLE IF NOT EXISTS rv_dual_binding (scope TEXT PRIMARY KEY, binding TEXT NOT NULL, fence TEXT NOT NULL, epoch INTEGER NOT NULL, enabled INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS rv_dual_versions (fence TEXT NOT NULL, lane TEXT NOT NULL, seq INTEGER NOT NULL, evidence TEXT NOT NULL, observed INTEGER NOT NULL, state TEXT, digest TEXT, proof_hash TEXT NOT NULL,
  PRIMARY KEY(fence,lane,seq), UNIQUE(fence,lane,evidence));
 CREATE TABLE IF NOT EXISTS rv_dual_review (fence TEXT NOT NULL, ticket TEXT NOT NULL, status_seq INTEGER NOT NULL, artifact_seq INTEGER NOT NULL, PRIMARY KEY(fence,ticket));
 CREATE TABLE IF NOT EXISTS rv_dual_review_claim (fence TEXT NOT NULL, ticket TEXT NOT NULL, snapshot TEXT NOT NULL, admitted_at INTEGER NOT NULL, PRIMARY KEY(fence,ticket));
 `);
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 const one=(sql,...args)=>db.prepare(sql).get(...args);
 const transact=fn=>{
  db.exec('BEGIN IMMEDIATE');
  try{const result=fn();db.exec('COMMIT');return result;}
  catch(e){db.exec('ROLLBACK');throw e;}
 };
 const now=()=>{const n=clock();if(!stamp(n))throw TypeError('invalid clock');return n;};
 const row=s=>one('SELECT * FROM rv_dual_binding WHERE scope = ?',key(s));
 const live=s=>{const active=s&&row(s);return active?.enabled===1?active:null;};
 const latest=(fence,lane)=>one('SELECT seq,evidence,observed,state,digest,proof_hash FROM rv_dual_versions WHERE fence=? AND lane=? ORDER BY seq DESC LIMIT 1',fence,lane);
 const within=(at,t)=>stamp(at)&&at<=t&&t-at<=systemMaxStalenessMs;
 const exactAgain=(b,row)=>row?.enabled===1&&fingerprint(b)===row.fence;
 function configure(raw){
  const b=exact(raw,bindingFields);if(!validBinding(b))return unavailable();
  return transact(()=>{
   const a=row(b),f=fingerprint(b);
   if(a&&a.epoch>=b.epoch)return a.fence===f&&a.enabled===1?view('bound'):unavailable();
   run('INSERT OR REPLACE INTO rv_dual_binding VALUES(?,?,?,?,1)',key(b),JSON.stringify(b),f,b.epoch);
   return view('bound');
  });
 }
 function revoke(raw,epoch){
  const q=query(raw);if(!q||!seq(epoch))return unavailable();
  return transact(()=>{
   const a=live(q);if(!a||a.epoch!==epoch)return unavailable();
   run('UPDATE rv_dual_binding SET enabled=0 WHERE scope=? AND epoch=?',key(q),epoch);
   return view('revoked');
  });
 }
 function save(r,lane,state,digest){
  const proofHash=sha(pack('rivule.lab.delivery.witness/1',r,lane==='status'?statusFields:artifactFields));
  return transact(()=>{
   const a=row(r),t=now();
   if(!exactAgain(r,a)||!within(r.observedAt,t))return unavailable();
   const prior=latest(a.fence,lane);
   const evidence=one('SELECT * FROM rv_dual_versions WHERE fence=? AND lane=? AND evidence=?',a.fence,lane,r.evidenceId);
   if(evidence){
    const eq=evidence.proof_hash===proofHash;
    return view(eq?'duplicate':'conflicting_evidence');
   }
   if(prior){
    if(r.sequence===prior.seq)return view('conflicting_evidence');
    if(r.sequence<prior.seq||r.observedAt<prior.observed)return view('superseded');
   }
   // A new generation, or an authoritative non-done, invalidates old tickets.
   // Rows remain for auditable cold identity and deterministic duplicate checks.
   run('INSERT INTO rv_dual_versions VALUES(?,?,?,?,?,?,?,?)',a.fence,lane,r.sequence,r.evidenceId,r.observedAt,state,digest,proofHash);
   return view('recorded');
  });
 }
 function recordStatus(raw,attestation){
  try{
   const s=exact(raw,statusFields);if(!validBinding(s)||!alias(s.evidenceId)||!seq(s.sequence)||!stamp(s.observedAt))return unavailable();
   const state=statusEnum.get(s.statusProvider)?.get(s.state);if(!state)return unavailable();
   if(!exactAgain(s,live(s))||verifyStatusAttestation(Object.freeze({...s}),attestation)!==true)return unavailable();
   return save(s,'status',state,null);
  }catch{return unavailable();}
 }
 function recordArtifact(raw,signature,bytes){
  try{
   const a=exact(raw,artifactFields);if(!validBinding(a)||!exactAgain(a,live(a)))return unavailable();
   const statement=artifactStatementBytes(a);
   if(!Buffer.isBuffer(signature)||signature.byteLength!==64||!Buffer.isBuffer(bytes)||
      bytes.byteLength!==a.byteLength||!verify(null,statement,artifactPublicKey,signature)||
      sha(bytes)!==a.digest)return unavailable();
   return save(a,'artifact','verified_bytes',a.digest);
  }catch{return unavailable();}
 }
 function derive(q,t){
  const a=live(q);if(!a)return unavailable();
  const s=latest(a.fence,'status'),d=latest(a.fence,'artifact');
  if(!s||!within(s.observed,t))return view('status_not_current');
  if(s.state==='cue_quiet'){
   // Quiescence is not a completion contract. Even independently signed bytes
   // can supply only a private status label, never a review ticket or artifact.
   const reversal=one("SELECT seq,observed FROM rv_dual_versions WHERE fence=? AND lane='status' AND state<>'cue_quiet' ORDER BY seq DESC LIMIT 1",a.fence);
   const wasQuiet=reversal&&one("SELECT 1 AS present FROM rv_dual_versions WHERE fence=? AND lane='status' AND state='cue_quiet' AND seq<? LIMIT 1",a.fence,reversal.seq);
   if(!d||!within(d.observed,t)||wasQuiet&&d.observed<=reversal.observed)
    return view('cue_quiet_artifact_required');
   return view('cue_quiet_artifact_received_manual_check');
  }
  if(s.state!=='done')return view({waiting:'provider_waiting',running:'provider_running',failed:'provider_failed',unavailable:'status_not_current'}[s.state]??'status_not_current');
  if(!d||!within(d.observed,t))return view('artifact_required');
  const nonDone=one("SELECT seq,observed FROM rv_dual_versions WHERE fence=? AND lane='status' AND state<>'done' ORDER BY seq DESC LIMIT 1",a.fence);
  const wasDone=nonDone&&one("SELECT 1 AS present FROM rv_dual_versions WHERE fence=? AND lane='status' AND state='done' AND seq<? LIMIT 1",a.fence,nonDone.seq);
  if(wasDone&&d.observed<=nonDone.observed)return view('artifact_required');
  const startStatus=one("SELECT seq FROM rv_dual_versions WHERE fence=? AND lane='status' AND state='done' AND seq>? ORDER BY seq LIMIT 1",a.fence,nonDone?.seq??0);
  const changedArtifact=one("SELECT seq FROM rv_dual_versions WHERE fence=? AND lane='artifact' AND digest<>? ORDER BY seq DESC LIMIT 1",a.fence,d.digest);
  const startArtifact=one("SELECT seq FROM rv_dual_versions WHERE fence=? AND lane='artifact' AND seq>? ORDER BY seq LIMIT 1",a.fence,changedArtifact?.seq??0);
  // Fresh repeats of the same evidence extend freshness but do not enqueue
  // another review. A contradictory status or changed bytes creates a new cut.
  const ticket=sha(JSON.stringify(['rivule.lab.delivery.ticket/1',a.fence,startStatus.seq,startArtifact.seq,d.digest]));
  const cut=sha(JSON.stringify(['rivule.lab.delivery.review-cut/1',a.fence,ticket,s.seq,s.proof_hash,d.seq,d.proof_hash]));
  return {state:'eligible_for_review',ticket,fence:a.fence,statusSequence:s.seq,artifactSequence:d.seq,cut};
 }
 const rowQueued=(f,t)=>one('SELECT 1 AS present FROM rv_dual_review WHERE fence=? AND ticket=?',f,t);
 const rowClaimed=(f,t)=>one('SELECT 1 AS present FROM rv_dual_review_claim WHERE fence=? AND ticket=?',f,t);
 function inspect(raw){
  const q=query(raw);if(!q)return unavailable();
  return transact(()=>{
   const state=derive(q,now());
   if(state.state!=='eligible_for_review')return state;
   const {ticket,fence}=state;
   return view(rowClaimed(fence,ticket)?'coordinator_review_opened':
    rowQueued(fence,ticket)?'coordinator_review_pending':'eligible_for_review',{ticket});
  });
 }
 function requestReview(raw,ticket){
  const q=query(raw);if(!q||!hex(ticket))return unavailable();
  return transact(()=>{
   const state=derive(q,now());
   if(state.state!=='eligible_for_review'||state.ticket!==ticket)return unavailable();
   const n=run('INSERT OR IGNORE INTO rv_dual_review VALUES(?,?,?,?)',state.fence,ticket,state.statusSequence,state.artifactSequence);
   return view(n.changes===1?'coordinator_review_pending':'already_queued');
  });
 }
 // Host-only synthetic operations; no network, no receipt/original document is returned.
 // The logical review ticket survives identical refreshes; each admission binds the latest exact cut.
 function reviewChallenge(raw,ticket){
  const q=query(raw);if(!reviewerPublicKey||!q||!hex(ticket))return unavailable();
  return transact(()=>{
   const t=now(),d=derive(q,t);
   if(d.state!=='eligible_for_review'||d.ticket!==ticket||!rowQueued(d.fence,ticket)||rowClaimed(d.fence,ticket))return unavailable();
   return view('review_admission_required',{challenge:Object.freeze({...q,ticket,fence:d.fence,cut:d.cut})});
  });
 }
 function claimReview(raw,signature){
  if(!reviewerPublicKey)return unavailable();
  try{
   const a=exact(raw,claimFields),statement=reviewerAdmissionBytes(a);
   if(!Buffer.isBuffer(signature)||signature.length!==64||!verify(null,statement,reviewerPublicKey,signature))return unavailable();
   return transact(()=>{
    const t=now(),active=live(a),d=derive(a,t);
    if(d.state!=='eligible_for_review'||d.fence!==a.fence||d.ticket!==a.ticket||d.cut!==a.cut||
       a.expiresAt<=t||a.expiresAt-t>30_000||!rowQueued(d.fence,d.ticket))return unavailable();
    const b=JSON.parse(active.binding);
    if(a.reviewer===b.statusGrant||a.reviewer===b.artifactGrant)return unavailable();
    const q=run('INSERT OR IGNORE INTO rv_dual_review_claim VALUES(?,?,?,?)',d.fence,d.ticket,d.cut,t);
    return q.changes===1?view('coordinator_review_opened'):unavailable();
   });
  }catch{return unavailable();}
 }
 const ports={configure,revoke,recordStatus,recordArtifact,inspect,requestReview};
 return Object.freeze(reviewerPublicKey?{...ports,reviewChallenge,claimReview}:ports);
}
