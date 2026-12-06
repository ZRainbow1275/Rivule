// Fixture-only pilot. No transport or credentials. Raw replies are never stored.
import {createHash,timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
const hash=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const fixture=x=>typeof x==='string'&&/^fixture-[A-Za-z0-9_-]{2,64}$/.test(x);
const publicId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const safeInt=x=>Number.isSafeInteger(x)&&x>0;
const stages=new Set(['in_progress','waiting','completed','failed','cancelled']);
const isTerminal=x=>['completed','failed','cancelled'].includes(x);
const keyFields=['slot','owner','workspace','executor','verifier','challenge','session','turn','agent'];
const bind=s=>{
 if(s?.mode!=='fixture'||s?.provider!=='bailian-compatible'||s?.region!=='cn-beijing'||!keyFields.every(k=>fixture(s[k]))||
    new Set([s.owner,s.executor,s.verifier]).size!==3)throw Error('fixture scope required');
 return Object.freeze(Object.fromEntries(['mode','provider','region',...keyFields].map(k=>[k,s[k]])));
};
const eq=(a,b)=>Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const bound=(s,o)=>s&&o&&keyFields.every(k=>s[k]===o[k])&&s.mode===o.mode&&s.provider===o.provider&&s.region===o.region;
export function taskFor(scope){
 const s=bind(scope),rows=Object.freeze([Object.freeze(['R-07',0]),Object.freeze(['R-18',3])]);
 const input=Object.freeze({challenge:s.challenge,rows});
 const output=[s.challenge,...rows.map(([sku,n])=>sku+','+(n>0?'有货':'缺货'))].join('\n');
 return Object.freeze({input,expectedDigest:hash(output),inputDigest:hash(input)});
}
function readRoot(s,x){
 if(x?.http!==200||!bound(s,x.scope))return {error:'root-read-unconfirmed'};
 const o=x.record;
 if(o?.object!=='agent.session.turn'||o.id!==s.turn||o.session_id!==s.session||o.agent_id!==s.agent||o.subagent_id!==null||!stages.has(o.status))
  return {error:'original-root-unverified'};
 if(isTerminal(o.status)&&!safeInt(o.completed_at))return {error:'terminal-clock-unverified'};
 return {stage:o.status,terminalAt:isTerminal(o.status)?o.completed_at:null};
}
function readItems(s,pages){
 if(!Array.isArray(pages)||pages.length<1||pages.length>5)return {error:'item-page-budget'};
 const seen=new Set(),answer=[];let cursor=null,ended=false;
 for(const p of pages){
  if(ended||p?.http!==200||!bound(s,p.scope)||p.order!=='asc'||p.after!==cursor)return {error:'item-page-lineage'};
  const x=p.list;
  if(x?.object!=='list'||typeof x.has_more!=='boolean'||!Array.isArray(x.data)||x.data.length>20||
    x.first_id!==(x.data[0]?.id??null)||x.last_id!==(x.data.at(-1)?.id??null)||
    (x.has_more||cursor!==null)&&!x.data.length)return {error:'item-page-envelope'};
  for(const i of x.data){
   if(!publicId(i?.id)||seen.has(i.id)||i.turn_id!==s.turn||typeof i.type!=='string')return {error:'item-id-or-turn-conflict'};
   seen.add(i.id);
   if(i.type!=='message'||i.role!=='assistant'||i.phase!=='final_answer')continue;
   if(i.status!=='completed'||!Array.isArray(i.content)||i.content.length!==1||
      i.content[0]?.type!=='output_text'||typeof i.content[0].text!=='string'||
      Buffer.byteLength(i.content[0].text)>256)return {error:'final-message-invalid'};
   answer.push({id:i.id,sha:hash(i.content[0].text)});
  }
  cursor=x.last_id;ended=!x.has_more;
 }
 if(!ended)return {error:'item-pages-unfinished'};
 if(answer.length!==1)return {error:'final-message-ambiguous'};
 const row=answer[0];
 if(!eq(row.sha,taskFor(s).expectedDigest))return {error:'inventory-result-mismatch'};
 return {digest:row.sha,item:hash(row.id)};
}
export class PilotOriginalEvidence {
 #db;#s;#scope;#t=new WeakMap();
 constructor(dbPath,scope){
  this.#s=bind(scope);this.#scope=hash(this.#s);
  this.#db=new DatabaseSync(dbPath);
  try{
   this.#db.exec(`PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS pilot_original(
    slot TEXT PRIMARY KEY, scope TEXT NOT NULL, challenge TEXT NOT NULL UNIQUE,
    original TEXT NOT NULL UNIQUE, seq INTEGER NOT NULL DEFAULT 0,
    stage TEXT, finished INTEGER, current TEXT NOT NULL DEFAULT 'not-read',
    digest TEXT, item TEXT, reviewed_digest TEXT, reviewed_item TEXT
   ) STRICT;`);
   const {slot,challenge,provider,region,workspace,session,turn}=this.#s;
   this.#db.prepare('INSERT OR IGNORE INTO pilot_original(slot,scope,challenge,original) VALUES(?,?,?,?)')
    .run(hash(slot),this.#scope,hash(challenge),hash([provider,region,workspace,session,turn]));
   if(this.#row()?.scope!==this.#scope)throw Error('pilot slot, original or challenge already bound');
  }catch(e){this.#db.close();throw e;}
 }
 #row(){return this.#db.prepare('SELECT * FROM pilot_original WHERE slot=?').get(hash(this.#s.slot));}
 #txn(f){
  this.#db.exec('BEGIN IMMEDIATE');
  try{const v=f();this.#db.exec('COMMIT');return v;}
  catch(e){this.#db.exec('ROLLBACK');throw e;}
 }
 close(){this.#db.close();}
 plan(){
  return this.#txn(()=>{
   const r=this.#row();
   if(!Number.isSafeInteger(r.seq+1))throw Error('observation sequence exhausted');
   this.#db.prepare("UPDATE pilot_original SET seq=?,current='checking' WHERE slot=?").run(r.seq+1,r.slot);
   const token=Object.freeze({kind:'fixture-read',seq:r.seq+1});
   this.#t.set(token,r.seq+1);return token;
  });
 }
 ingest(token,evidence){
  const {first,pages,confirm}=evidence??{};
  const n=this.#t.get(token);if(n===undefined)return 'invalid-observation';this.#t.delete(token);
  return this.#txn(()=>{
   const r=this.#row();if(r.seq!==n)return 'stale-observation';
   const mark=why=>{this.#db.prepare('UPDATE pilot_original SET current=? WHERE slot=?').run(why,r.slot);return why;};
   const f=readRoot(this.#s,first);
   if(f.error)return mark(f.error);
   if(isTerminal(r.stage)&&(f.stage!==r.stage||f.terminalAt!==r.finished))return mark('original-terminal-conflict');
   this.#db.prepare('UPDATE pilot_original SET stage=?,finished=? WHERE slot=?').run(f.stage,f.terminalAt,r.slot);
   if(f.stage!=='completed')return mark('original-'+f.stage);
   const items=readItems(this.#s,pages);
   if(items.error)return mark(items.error);
   const end=readRoot(this.#s,confirm);
   if(end.error||end.stage!==f.stage||end.terminalAt!==f.terminalAt)return mark('root-changed-during-items');
   if(r.digest&&(r.item!==items.item||r.digest!==items.digest))return mark('original-artifact-conflict');
   this.#db.prepare("UPDATE pilot_original SET digest=?,item=?,current='artifact-matched' WHERE slot=?").run(items.digest,items.item,r.slot);
   return 'artifact-matched';
  });
 }
 review({verifier,digest,item}={}){
  // Exercise the independent-review transition; this is not authentication.
  return this.#txn(()=>{
   const r=this.#row();
   if(verifier!==this.#s.verifier||r.current!=='artifact-matched'||digest!==r.digest||item!==r.item)return false;
   if(r.reviewed_digest===digest&&r.reviewed_item===item)return 'already-reviewed';
   this.#db.prepare('UPDATE pilot_original SET reviewed_digest=?,reviewed_item=? WHERE slot=?').run(digest,item,r.slot);
   return 'reviewed-in-fixture';
  });
 }
 status(){
  const r=this.#row(),active=r.current==='artifact-matched';
  return Object.freeze({mode:'fixture',lastOriginalStage:r.stage,observation:r.current,
   artifact:active?'verified-synthetic':'unverified',receipt:active?Object.freeze({digest:r.digest,item:r.item}):null,
   manualReview:active&&r.reviewed_digest===r.digest&&r.reviewed_item===r.item?'fixture-reviewed':'pending',
   providerAction:r.current==='original-waiting'?'inspect-original':'none',
   externalDelivery:'not-sent',realTrial:'awaiting-owner'});
 }
}
