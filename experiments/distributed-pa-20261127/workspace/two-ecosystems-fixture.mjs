// A laboratory journal, with no network or credentials. Two independently
// bound work items; calls are passed only to an injected synthetic provider.
const statuses=new Set([
 'awaiting_transport','relay_has_envelope','peer_has_envelope','delivery_expired','queued','running',
 'provider_waits_for_input','provider_waits_for_auth','provider_done_review_required',
 'provider_failed','provider_cancelled','provider_rejected','readback_unavailable'
]);
const lane=new Map([['planned',0],['submission_unknown',0],['awaiting_transport',1],['relay_has_envelope',2],['peer_has_envelope',3],['queued',3],['running',4],['provider_waits_for_input',4],['provider_waits_for_auth',4]]);
const id=v=>typeof v==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,43}$/.test(v);
const done=new Set(['provider_done_review_required','provider_failed','provider_cancelled','provider_rejected','delivery_expired']);
const objects=(v,keys)=>{
 if(!v||![null,Object.prototype].includes(Object.getPrototypeOf(v))||Reflect.ownKeys(v).length!==keys.length)return null;
 const o={};
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(v,k);if(!d?.enumerable||!Object.hasOwn(d,'value'))return null;o[k]=d.value;}
 return o;
};
const ids=['project','work','seat','attempt'];
const fields=[...ids,'epoch','provider','region','providerRef'];
const out=state=>Object.freeze({state});
export function createTwoEcosystems(db,{enabled=false}={}){
 if(enabled!==true)return Object.freeze({stage:()=>out('disabled'),reserve:()=>out('disabled'),observe:()=>out('disabled'),attachArtifact:()=>out('disabled'),board:()=>[]});
 db.exec(`CREATE TABLE IF NOT EXISTS rv_lab_two(
 project TEXT NOT NULL, work TEXT NOT NULL,seat TEXT NOT NULL, attempt TEXT NOT NULL,epoch INTEGER NOT NULL,
 provider TEXT NOT NULL,region TEXT NOT NULL,providerRef TEXT NOT NULL,
 reserved INTEGER NOT NULL DEFAULT 0,sequence INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'planned',reachable INTEGER NOT NULL DEFAULT 1,
 artifact INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(project,work), UNIQUE(provider,region,providerRef), UNIQUE(project,seat));`);
 const binding=raw=>{
  const b=objects(raw,fields);
  return b&&ids.every(k=>id(b[k]))&&Number.isSafeInteger(b.epoch)&&b.epoch>0&&id(b.providerRef)&&
   ['dsh-squad','agno-a2a'].includes(b.provider)&&['fixture-cn','fixture-intl'].includes(b.region)?b:null;
 };
 const keys=b=>fields.map(k=>b[k]);
 const where=fields.map(k=>k+'=?').join(' AND ');
 const find=db.prepare('SELECT * FROM rv_lab_two WHERE '+where);
 const has=b=>find.get(...keys(b));
 const claimed=db.prepare('UPDATE rv_lab_two SET reserved=1,status=\'submission_unknown\' WHERE '+where+' AND reserved=0');
 const seq=(s,r)=>Number.isSafeInteger(s)&&s>r.sequence;
 const stateFor=r=>{
  if(!r.reserved)return 'planned';
  if(!r.reachable)return 'readback_unavailable';
  if(r.status==='provider_done_review_required')return r.artifact===1?'artifact_waits_for_owner_review':'provider_done_artifact_pending';
  return r.status;
 };
 return Object.freeze({
  stage(raw){
   const b=binding(raw);if(!b)return out('not_visible');
   const n=db.prepare('INSERT OR IGNORE INTO rv_lab_two('+fields.join(',')+') VALUES('+fields.map(()=>'?').join(',')+')').run(...keys(b)).changes;
   return out(n?'planned':has(b)?'already_planned':'not_visible');
  },
  reserve(raw){
   const b=binding(raw);if(!b||!has(b))return out('not_visible');
   // Persist before any external action in a host. After a crash never issue
   // another write: an already-reserved row exposes no new launch ticket.
   return out(claimed.run(...keys(b)).changes?'synthetic_send_once':'original_read_only');
  },
  observe(raw,sequence,state){
   const b=binding(raw),r=b&&has(b);
   if(!r?.reserved||!seq(sequence,r)||!statuses.has(state))return out('not_visible');
   if(b.provider==='agno-a2a'&&['relay_has_envelope','peer_has_envelope','awaiting_transport','delivery_expired'].includes(state))return out('not_visible');
   if(b.provider==='dsh-squad'&&['queued','provider_waits_for_auth'].includes(state))return out('not_visible');
   if(state==='readback_unavailable'){
    db.prepare('UPDATE rv_lab_two SET sequence=?,reachable=0 WHERE '+where+' AND sequence < ?').run(sequence,...keys(b),sequence);
    return out('readback_unavailable');
   }
   if(done.has(r.status)&&state!==r.status)return out('terminal_conflict');
   if(state==='delivery_expired'&&(lane.get(r.status)??0)>=3)return out('conflicting_delivery');
   if(!done.has(state)&&(lane.get(state)??0)<(lane.get(r.status)??0))return out('older_provider_stage');
   const change=db.prepare('UPDATE rv_lab_two SET sequence=?,status=?,reachable=1 WHERE '+where+' AND sequence < ?').run(sequence,state,...keys(b),sequence);
   return out(change.changes?state:'not_visible');
  },
  attachArtifact(raw,sequence,{digestVerified=false}={}){
   // This flag is from the injected synthetic test host, never provider input:
   // production would have to use the existing separately attested artifact gate.
   const b=binding(raw),r=b&&has(b);
   if(!r?.reserved||r.sequence!==sequence||r.status!=='provider_done_review_required'||!r.reachable||digestVerified!==true)return out('not_visible');
   const change=db.prepare('UPDATE rv_lab_two SET artifact=1 WHERE '+where+' AND sequence=? AND artifact=0').run(...keys(b),sequence);
   return out(change.changes?'artifact_waits_for_owner_review':'already_attached');
  },
  board(project){
   if(!id(project))return [];
   return db.prepare('SELECT * FROM rv_lab_two WHERE project=? ORDER BY work').all(project).map(r=>Object.freeze({
     work:r.work,seat:r.seat,provider:r.provider,state:stateFor(r),lastKnown:r.reachable?null:r.status,
     connection:r.reachable?'current':'recheck_original'
   }));
  }
 });
}
