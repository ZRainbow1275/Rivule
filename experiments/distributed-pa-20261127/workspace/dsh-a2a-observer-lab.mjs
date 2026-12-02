// Offline metadata observer for two already-bound tasks. There is no dispatch API.
import {createNativeReadbackLab} from '../adapter/dsh-native-readback-lab.mjs';
const tag=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,36}$/.test(x);
const own=(o,k)=>Object.getOwnPropertyDescriptor(o,k)?.value;
const a2aStates=new Set(['queued','running','provider_waits_for_input','provider_waits_for_auth',
 'provider_done_review_required','provider_failed','provider_cancelled','provider_rejected']);
const a2aTerminal=new Set(['provider_done_review_required','provider_failed','provider_cancelled','provider_rejected']);
const fields=['project','work','seat','attempt','epoch','ref','source','region'];
function canonical(x){
 const b=Object.fromEntries(fields.map(k=>[k,own(x,k)]));
 if(!fields.filter(k=>!['epoch','source'].includes(k)).every(k=>tag(b[k]))||
    !Number.isSafeInteger(b.epoch)||b.epoch<1||!['dsh','a2a'].includes(b.source))throw TypeError('invalid synthetic fixture binding');
 if(b.source==='dsh'){
  for(const k of ['node','peer','route'])b[k]=own(x,k);
  if(!tag(b.node)||!tag(b.peer)||b.node===b.peer||!['RELAY','DIRECT'].includes(b.route))throw TypeError('invalid native fixture binding');
 }
 return Object.freeze(b);
}
const asNative=(b,record)=>({found:true,direction:'OUTGOING',delegationId:b.ref,peerNodeId:b.peer,
 deliveryStatus:record.delivery,status:record.execution,revision:record.revision});
export function openObserverLab(db,bindings){
 const rows=Object.freeze(bindings.map(canonical));
 if(rows.length!==2||rows[0].project!==rows[1].project||rows[0].source===rows[1].source||
    rows[0].work===rows[1].work||rows[0].seat===rows[1].seat)throw TypeError('two distinct seat fixtures required');
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`CREATE TABLE IF NOT EXISTS rv_observer_lab(
  binding TEXT PRIMARY KEY, issued INTEGER NOT NULL DEFAULT 0, settled INTEGER NOT NULL DEFAULT 0,
  connection TEXT NOT NULL DEFAULT 'not_checked', delivery TEXT, execution TEXT, revision INTEGER, reason TEXT)`);
  if(!db.prepare('PRAGMA table_info(rv_observer_lab)').all().some(c=>c.name==='reason'))
   db.exec('ALTER TABLE rv_observer_lab ADD COLUMN reason TEXT');
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 const key=b=>JSON.stringify(b);
 const load=db.prepare('SELECT * FROM rv_observer_lab WHERE binding=?');
 const bind=db.prepare('INSERT OR IGNORE INTO rv_observer_lab(binding) VALUES (?)');
 const issue=db.prepare('UPDATE rv_observer_lab SET issued=issued+1 WHERE binding=? RETURNING issued');
 const write=db.prepare(`UPDATE rv_observer_lab SET
  settled=?,connection=?,delivery=?,execution=?,revision=?,reason=? WHERE binding=? AND issued=? AND settled<?`);
 for(const b of rows)bind.run(key(b));
 const by=(project,work)=>rows.find(b=>b.project===project&&b.work===work);
 const visible=(b,row)=>Object.freeze({
  work:b.work,seat:b.seat,provider:b.source,connection:row.issued>row.settled?'checking':row.connection,
  delivery:row.delivery,execution:row.execution,
  ...(['RUNNING','running'].includes(row.execution)?{executor:'unknown'}:{}),
  ...(row.reason==='EXECUTION_INTERRUPTED'?{executor:'interrupted'}:{}),
  next:['COMPLETED','provider_done_review_required'].includes(row.execution)?'artifact_review_pending':
   ['WAITING_HUMAN','provider_waits_for_input'].includes(row.execution)?'receiver_decides':
   row.execution==='provider_waits_for_auth'?'receiver_auth_required':null
 });
 const take=(b,ticket)=>{
  if(!b||!ticket||typeof ticket!=='object'||own(ticket,'binding')!==key(b))return null;
  const sequence=own(ticket,'sequence'),r=load.get(key(b));
  return Number.isSafeInteger(sequence)&&sequence===r.issued&&sequence>r.settled?r:null;
 };
 const save=(b,ticket,connection,d,e,v,reason=null)=>{
  const n=own(ticket,'sequence');
  return write.run(n,connection,d,e,v,reason,key(b),n,n).changes===1?connection:'obsolete';
 };
 return Object.freeze({
  start(project,work){
   const b=by(project,work);if(!b)return null;
   const k=key(b);return Object.freeze({binding:k,sequence:issue.get(k).issued});
  },
  readDsh(project,work,ticket,sourceNode,raw){
   const b=by(project,work),r=b?.source==='dsh'&&take(b,ticket);
   if(!r)return 'obsolete';
   const local=createNativeReadbackLab({node:b.node,peer:b.peer,delegation:b.ref,route:b.route});
   if(r.execution!==null)local.observe(1,b.node,asNative(b,r));
   const out=local.observe(2,sourceNode,raw);
   if(out.connection!=='current')return save(b,ticket,out.connection,r.delivery,r.execution,r.revision,r.reason);
   const revision=own(raw,'revision');
   // Only the exact failed-task code is interpreted. The same terminal row
   // may be read again without its reason; that null cannot erase evidence.
   const reason=out.execution==='FAILED'&&(own(raw,'errorCode')==='EXECUTION_INTERRUPTED'||r.reason==='EXECUTION_INTERRUPTED')
    ?'EXECUTION_INTERRUPTED':null;
   return save(b,ticket,'current',out.delivery,out.execution,revision,reason);
  },
  readA2a(project,work,ticket,sourceRef,projection){
   const b=by(project,work),r=b?.source==='a2a'&&take(b,ticket);
   if(!r)return 'obsolete';
   const state=projection&&typeof projection==='object'?own(projection,'state'):undefined;
   if(sourceRef!==b.ref||!a2aStates.has(state))return save(b,ticket,'unavailable',null,r.execution,null);
   if(a2aTerminal.has(r.execution)&&r.execution!==state)return save(b,ticket,'conflict',null,r.execution,null);
   return save(b,ticket,'current',null,state,null);
  },
  board(project){return rows.filter(b=>b.project===project).map(b=>visible(b,load.get(key(b))));}
 });
}
