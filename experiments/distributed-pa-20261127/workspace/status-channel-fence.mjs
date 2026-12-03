// Offline two-channel projection. This module never makes a network request.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,38}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>0;
const own=(o,k)=>o!==null&&typeof o==='object'?Object.getOwnPropertyDescriptor(o,k)?.value:undefined;
const saveHash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const read=(o,keys)=>Object.fromEntries(keys.map(k=>[k,own(o,k)]));
const stages=new Map([
 ['queued','等待接单'],['relay_stored','中继已收'],['receiver_received','接收方已收'],['running_record_only','最近记录为执行中'],
 ['provider_waits_for_input','执行方等待输入'],['provider_done_review_required','执行结束 · 待验收'],
 ['provider_failed','执行未完成'],['provider_cancelled','执行方已停止']
]);
const labels=new Map([['prepare','准备'],['research','研究'],['review','复核']]);
const maxAge=30;
const terminalStates=new Set(['provider_done_review_required','provider_failed','provider_cancelled']);
export function openStatusFence(db){
 tx(()=>{
 db.exec(`CREATE TABLE IF NOT EXISTS stage_room (
  lane TEXT PRIMARY KEY, owner TEXT NOT NULL, work TEXT NOT NULL, epoch INTEGER NOT NULL,
  region TEXT NOT NULL, label TEXT NOT NULL, channel TEXT NOT NULL, room TEXT NOT NULL, scope TEXT NOT NULL,
  grant INTEGER NOT NULL, active INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  stage TEXT, seen INTEGER, outgoing TEXT, last_state TEXT, terminal_stage TEXT);
 CREATE TABLE IF NOT EXISTS stage_claim (
  lane TEXT NOT NULL, grant INTEGER NOT NULL, revision INTEGER NOT NULL,
  ticket TEXT NOT NULL UNIQUE, state TEXT NOT NULL, stage TEXT NOT NULL,
  PRIMARY KEY(lane,grant,revision));`);
 if(!db.prepare('PRAGMA table_info(stage_room)').all().some(c=>c.name==='terminal_stage')){
  db.exec('ALTER TABLE stage_room ADD COLUMN terminal_stage TEXT');
  db.exec("UPDATE stage_room SET terminal_stage=stage WHERE stage IN ('provider_done_review_required','provider_failed','provider_cancelled')");
 }
 });
 const get=id=>db.prepare('SELECT * FROM stage_room WHERE lane=?').get(id);
 const query=t=>db.prepare('SELECT * FROM stage_claim WHERE ticket=?').get(t);
 const exec=(sql,...args)=>db.prepare(sql).run(...args);
 function tx(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const x=fn(); db.exec('COMMIT');return x;}catch(e){db.exec('ROLLBACK');throw e;}
 }
 function register(g){
  const {lane,owner,work,epoch,region,label,channel,room,scope,grant,destRegion}=read(g,['lane','owner','work','epoch','region','label','channel','room','scope','grant','destRegion']);
  if(![lane,owner,work,room,scope].every(id)||!nat(grant)||!nat(epoch)||!['domestic','intl'].includes(region)
    ||region!==destRegion||!['qq','discord'].includes(channel)||!labels.has(label))return 'not_authorized';
  return tx(()=>{
   const row=get(lane);
   if(row&&row.owner!==owner)return 'not_authorized';
   if(row?.active&&row.grant===grant&&[owner,work,epoch,region,label,channel,room,scope].every((v,i)=>v===row[['owner','work','epoch','region','label','channel','room','scope'][i]]))return 'already_registered';
   if(row&&(grant<=row.grant||epoch<row.epoch))return 'not_authorized';
   // A new generation never inherits stage or queued work. An unresolved
   // outbound claim keeps its original hold until explicitly reconciled.
   if(row?.outgoing)return 'claim_pending';
   exec(`INSERT INTO stage_room(lane,owner,work,epoch,region,label,channel,room,scope,grant,active)
    VALUES(?,?,?,?,?,?,?,?,?,?,1) ON CONFLICT(lane) DO UPDATE SET work=excluded.work,epoch=excluded.epoch,
    region=excluded.region,label=excluded.label,channel=excluded.channel,room=excluded.room,scope=excluded.scope,
    grant=excluded.grant,active=1,revision=0,stage=NULL,seen=NULL,last_state=NULL,terminal_stage=NULL`,
    lane,owner,work,epoch,region,label,channel,room,scope,grant);
   return 'registered';
  });
 }
 const current=(row,v)=>!!row&&row.active===1&&['lane','owner','work','epoch','region','scope','grant'].every(k=>row[k]===own(v,k));
 const delivery=(row,v)=>current(row,v)&&['channel','room'].every(k=>row[k]===own(v,k));
 function revoke(lane,owner,grant){
  if(!id(lane)||!id(owner)||!nat(grant))return 'not_authorized';
  return tx(()=>{
   const r=get(lane);
   if(r?.owner!==owner||r.grant!==grant||!r.active)return 'not_authorized';
   exec('UPDATE stage_room SET active=0,stage=NULL,seen=NULL WHERE lane=?',lane);
   return 'revoked';
  });
 }
 function observe(snapshot,now){
  const {lane,revision,stage,seen,proof}=read(snapshot,['lane','revision','stage','seen','proof']);
  const verified=proof==='own_source_read'&&stages.has(stage), absent=proof==='own_source_unavailable'&&stage===null;
  if(!id(lane)||!nat(revision)||!nat(seen)||!nat(now)||seen>now||now-seen>maxAge||!verified&&!absent)
   return 'unverified';
  return tx(()=>{
   const r=get(lane);
   if(!current(r,snapshot))return 'not_authorized';
   if(revision<=r.revision||r.seen!==null&&seen<r.seen)return 'stale';
   // At this edge we deliberately do not interpret arbitrary provider event
   // types. The source adapter is responsible for provider state ordering.
   const held=absent||r.terminal_stage!==null&&stage!==r.terminal_stage;
   const terminal=!held&&terminalStates.has(stage)?stage:r.terminal_stage;
   exec('UPDATE stage_room SET revision=?,stage=?,seen=?,terminal_stage=? WHERE lane=?',revision,held?null:stage,seen,terminal,lane);
   if(held&&r.outgoing&&query(r.outgoing)?.state==='prepared'){
    exec("UPDATE stage_claim SET state='superseded' WHERE ticket=?",r.outgoing);
    exec('UPDATE stage_room SET outgoing=NULL WHERE lane=?',lane);
   }
   // In-flight uncertainty remains held; read failure says nothing about delivery.
   return held?'held_without_source':'stored';
  });
 }
 function claim(target,now){
  const lane=own(target,'lane');
  if(!id(lane)||!nat(now))return {status:'not_authorized'};
  return tx(()=>{
   const r=get(lane);
   if(!delivery(r,target))return {status:'not_authorized'};
   if(r.outgoing)return {status:'reconcile_existing_claim'};
   if(!r.stage||now<r.seen||now-r.seen>maxAge)return {status:'needs_fresh_read'};
   // Do not send repeated readbacks of the same status. For an A → B → A
   // sequence where B was delivered, the later A can still be distinct.
   if(r.stage===r.last_state)return {status:'unchanged'};
   const ticket=saveHash([r.lane,r.owner,r.channel,r.room,r.scope,r.grant,r.epoch,r.revision]);
   if(query(ticket))return {status:'closed_revision'};
   exec('INSERT INTO stage_claim VALUES(?,?,?,?,?,?)',lane,r.grant,r.revision,ticket,'prepared',r.stage);
   exec('UPDATE stage_room SET outgoing=? WHERE lane=?',ticket,lane);
   return {status:'claimed',ticket}; // Don't expose text until final check.
  });
 }
 function take(target,ticket,now){
  const lane=own(target,'lane');
  if(!id(lane)||!nat(now)||typeof ticket!=='string')return {status:'not_authorized'};
  return tx(()=>{
   const r=get(lane),c=query(ticket);
   if(!delivery(r,target)||r.outgoing!==ticket||c?.state!=='prepared')return {status:'not_authorized'};
   if(c.revision!==r.revision||now<r.seen||now-r.seen>maxAge){
    exec("UPDATE stage_claim SET state='superseded' WHERE ticket=?",ticket);
    exec('UPDATE stage_room SET outgoing=NULL WHERE lane=?',lane);
    return {status:'needs_fresh_read'};
   }
   exec("UPDATE stage_claim SET state='awaiting_receipt' WHERE ticket=?",ticket);
   return {status:'offline_handoff', text:`${labels.get(r.label)}：${stages.get(r.stage)}`};
  });
 }
 function settle(admin,ticket,receipt){
  const {lane,owner,grant}=read(admin,['lane','owner','grant']);
  if(!id(lane)||!id(owner)||!nat(grant)||typeof ticket!=='string'||!['delivered','not_sent','unknown'].includes(receipt))return 'not_authorized';
  return tx(()=>{
   const r=get(lane),c=query(ticket);
   if(r?.owner!==owner||r.grant!==grant||r.outgoing!==ticket||!c)return 'not_authorized';
   if(c.state==='prepared'&&receipt!=='not_sent')return 'not_authorized';
   if(receipt==='unknown')return 'reconcile_existing_claim';
   exec('UPDATE stage_claim SET state=? WHERE ticket=?',receipt,ticket);
   exec('UPDATE stage_room SET outgoing=NULL,last_state=CASE WHEN ? AND active=1 THEN ? ELSE last_state END WHERE lane=?',
    receipt==='delivered'?1:0,c.stage,lane);
   return receipt;
  });
 }
 return Object.freeze({register,revoke,observe,claim,take,settle});
}
