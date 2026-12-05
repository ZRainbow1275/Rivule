import {openObserverLab} from './dsh-a2a-observer-lab.mjs';
import {originalAmpStatusRead,reduceAmpStatus} from '../adapter/crewai-amp-readback.mjs';
const tags=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,36}$/.test(x);
const ampKeys=['provider','region','organization','deployment','board','attempt','binding','grantEpoch','kickoffId','contract'];
const nextReview=new Map([['receiver_decides','native_input'],['receiver_auth_required','native_auth'],
 ['artifact_review_pending','artifact_review']]);
/** Offline-only composition for three existing synthetic attempts. */
export function openNativePauseMatrix(db,bindings){
 const {dsh,a2a,amp}=bindings;
 const project=dsh?.project;
 if(!tags(project)||a2a?.project!==project||amp?.pin?.board!==project||!tags(amp.work)||!tags(amp.seat)||
   new Set([dsh.work,a2a.work,amp.work]).size!==3||new Set([dsh.seat,a2a.seat,amp.seat]).size!==3||
   dsh.source!=='dsh'||a2a.source!=='a2a')throw TypeError('three distinct fixtures required');
 const pin=Object.freeze(Object.fromEntries(ampKeys.map(k=>[k,amp.pin[k]])));
 const ampWork=amp.work,ampSeat=amp.seat;
 if(!originalAmpStatusRead(pin,{...pin,active:true,read:true}))throw TypeError('invalid AMP fixture');
 const other=openObserverLab(db,[dsh,a2a]);
 db.exec(`CREATE TABLE IF NOT EXISTS rv_amp_pause_lab(
   pin TEXT PRIMARY KEY, issued INTEGER NOT NULL DEFAULT 0, settled INTEGER NOT NULL DEFAULT 0,
   connection TEXT NOT NULL DEFAULT 'not_checked', phase TEXT, review TEXT, checkpoint TEXT)`);
 const id=JSON.stringify({work:ampWork,seat:ampSeat,pin});
 db.prepare('INSERT OR IGNORE INTO rv_amp_pause_lab (pin) VALUES (?)').run(id);
 const get=db.prepare('SELECT * FROM rv_amp_pause_lab WHERE pin=?');
 const issue=db.prepare('UPDATE rv_amp_pause_lab SET issued=issued+1 WHERE pin=? RETURNING issued');
 const settle=db.prepare(`UPDATE rv_amp_pause_lab SET settled=?,connection=?,phase=?,review=?,checkpoint=?
    WHERE pin=? AND issued=? AND settled<?`);
 const reviewRow=r=>Object.freeze({work:r.work,seat:r.seat,source:r.provider,connection:r.connection,
   execution:r.execution,delivery:r.delivery,next:nextReview.get(r.next)??null,
   ...(r.executor==='interrupted'?{executor:'interrupted'}:{})});
 const ampRow=(connection,execution=null,next=null)=>Object.freeze({work:ampWork,seat:ampSeat,source:'crewai-amp',connection,execution,delivery:null,next});
 const read=(grant)=>originalAmpStatusRead(pin,grant);
 return Object.freeze({
  startObserver(work){return other.start(project,work);},
  recordDsh(ticket,node,raw){return other.readDsh(project,dsh.work,ticket,node,raw);},
  recordA2a(ticket,ref,projection){return other.readA2a(project,a2a.work,ticket,ref,projection);},
  startAmp(grant){return read(grant)?Object.freeze({key:id,seq:issue.get(id).issued}):null;},
  recordAmp(ticket,grant,response){
   if(!read(grant))return 'withheld';
   const r=get.get(id);
   if(ticket?.key!==id||ticket.seq!==r.issued||ticket.seq<=r.settled)return 'obsolete';
   const prior=r.checkpoint?JSON.parse(r.checkpoint):null;
   const out=reduceAmpStatus({pin,grant,response,prior,cursor:r.settled,seq:ticket.seq});
   const current=out.observation==='observed';
   const label=current?'current':'unconfirmed';
   return settle.run(ticket.seq,label,current?out.phase:r.phase,current?out.review:r.review,
    current?JSON.stringify(out.checkpoint):r.checkpoint,id,ticket.seq,ticket.seq).changes===1?label:'obsolete';
  },
  view(grant){
   const a=other.board(project).map(reviewRow),r=get.get(id);
   if(!read(grant))return Object.freeze([...a,ampRow('withheld')]);
   const next=r.review==='native-flow-paused'?'native_input':r.phase==='paused'?'inspect_native_pause':r.phase==='succeeded'?'artifact_review':null;
   return Object.freeze([...a,ampRow(r.issued>r.settled?'checking':r.connection,r.phase,next)]);
  }
 });
}
