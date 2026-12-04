// Offline two-channel projection. This module never makes a network request.
import {createHash,randomBytes} from 'node:crypto';
const id=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,38}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>0;
const own=(o,k)=>o!==null&&typeof o==='object'?Object.getOwnPropertyDescriptor(o,k)?.value:undefined;
const saveHash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const read=(o,keys)=>Object.fromEntries(keys.map(k=>[k,own(o,k)]));
const stages=new Map([
 ['queued','等待接单'],['relay_stored','中继已收'],['receiver_received','接收方已收'],['running_record_only','最近记录为执行中'],
 ['provider_waits_for_input','执行方等待输入'],['provider_done_review_required','执行结束 · 待验收'],
 ['provider_failed','执行未完成'],['provider_interrupted','执行中断 · 实际动作待核对'],['provider_cancelled','执行方已停止']
]);
const labels=new Map([['prepare','准备'],['research','研究'],['review','复核']]);
const maxAge=30;
const sourceDigest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const terminalStates=new Set(['provider_done_review_required','provider_failed','provider_interrupted','provider_cancelled']);
const a2aStages=new Map([
 ['queued','queued'],['running_record_only','running_record_only'],
 ['provider_done_review_required','provider_done_review_required'],['provider_failed','provider_failed'],
 ['provider_rejected','provider_failed'],['provider_cancelled','provider_cancelled'],
]);
function compatibleA2a(previous,next){
 if(previous===null||previous===next||previous==='queued')return true;
 return previous==='running_record_only'&&next!=='queued';
}
export function openStatusFence(db){
 tx(()=>{
 db.exec(`CREATE TABLE IF NOT EXISTS stage_room (
  lane TEXT PRIMARY KEY, owner TEXT NOT NULL, work TEXT NOT NULL, epoch INTEGER NOT NULL,
  region TEXT NOT NULL, label TEXT NOT NULL, channel TEXT NOT NULL, room TEXT NOT NULL, scope TEXT NOT NULL,
  grant INTEGER NOT NULL, active INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  stage TEXT, seen INTEGER, outgoing TEXT, last_state TEXT, terminal_stage TEXT,
  poll_issued INTEGER, poll_at INTEGER, poll_token TEXT, source_pin TEXT, native_dsh TEXT, native_a2a_state TEXT, last_verified_stage TEXT, last_verified_at INTEGER, source_auth_hold INTEGER);
 CREATE TABLE IF NOT EXISTS stage_claim (
  lane TEXT NOT NULL, grant INTEGER NOT NULL, revision INTEGER NOT NULL,
  ticket TEXT NOT NULL UNIQUE, state TEXT NOT NULL, stage TEXT NOT NULL,
  PRIMARY KEY(lane,grant,revision));`);
 if(!db.prepare('PRAGMA table_info(stage_room)').all().some(c=>c.name==='terminal_stage')){
  db.exec('ALTER TABLE stage_room ADD COLUMN terminal_stage TEXT');
  db.exec("UPDATE stage_room SET terminal_stage=stage WHERE stage IN ('provider_done_review_required','provider_failed','provider_interrupted','provider_cancelled')");
 }
 const existing=new Set(db.prepare('PRAGMA table_info(stage_room)').all().map(c=>c.name));
 for(const spec of ['poll_issued INTEGER','poll_at INTEGER','poll_token TEXT','source_pin TEXT','native_dsh TEXT','native_a2a_state TEXT','last_verified_stage TEXT','last_verified_at INTEGER','source_auth_hold INTEGER'])
  if(!existing.has(spec.split(' ')[0]))db.exec('ALTER TABLE stage_room ADD COLUMN '+spec);
 });
 const get=id=>db.prepare('SELECT * FROM stage_room WHERE lane=?').get(id);
 const query=t=>db.prepare('SELECT * FROM stage_claim WHERE ticket=?').get(t);
 const exec=(sql,...args)=>db.prepare(sql).run(...args);
 function tx(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const x=fn(); db.exec('COMMIT');return x;}catch(e){db.exec('ROLLBACK');throw e;}
 }
 // Preparation is local and has not emitted text yet. Once `take`
 // succeeds, never reclaim the handoff without an explicit receipt.
 function discardPrepared(row){
  if(!row?.outgoing)return false;
  const c=query(row.outgoing);
  if(c?.state!=='prepared'||c.lane!==row.lane||c.grant!==row.grant)return false;
  exec("UPDATE stage_claim SET state='superseded' WHERE ticket=?",c.ticket);
  exec('UPDATE stage_room SET outgoing=NULL WHERE lane=?',row.lane);
  row.outgoing=null;
  return true;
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
   if(row?.outgoing&&!discardPrepared(row))return 'claim_pending';
   exec(`INSERT INTO stage_room(lane,owner,work,epoch,region,label,channel,room,scope,grant,active)
    VALUES(?,?,?,?,?,?,?,?,?,?,1) ON CONFLICT(lane) DO UPDATE SET work=excluded.work,epoch=excluded.epoch,
    region=excluded.region,label=excluded.label,channel=excluded.channel,room=excluded.room,scope=excluded.scope,
    grant=excluded.grant,active=1,revision=0,stage=NULL,seen=NULL,last_state=NULL,terminal_stage=NULL,poll_issued=NULL,poll_at=NULL,poll_token=NULL,source_pin=NULL,native_dsh=NULL,native_a2a_state=NULL,last_verified_stage=NULL,last_verified_at=NULL,source_auth_hold=NULL`,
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
   discardPrepared(r);
   exec('UPDATE stage_room SET active=0,stage=NULL,seen=NULL,poll_at=NULL,poll_token=NULL,last_verified_stage=NULL,last_verified_at=NULL,source_auth_hold=NULL WHERE lane=?',lane);
   return 'revoked';
  });
 }
 function reserveRead(target,now,pin=null){
  const lane=own(target,'lane');if(!id(lane)||!nat(now)||pin!==null&&!sourceDigest(pin))return null;
  return tx(()=>{
   const r=get(lane);if(!delivery(r,target)||now<(r.poll_at??r.seen??0))return null;
   // A grant admits one exact provider task. Old unbound results have
   // unknown provenance and cannot become results of the newly pinned task.
   if(r.source_pin!==null?r.source_pin!==pin:pin!==null&&(r.revision!==0||r.outgoing!==null))return null;
   const revision=Math.max(r.revision,r.poll_issued??0)+1;
   if(!nat(revision))return null;
   const nonce=randomBytes(16).toString('hex');
   exec('UPDATE stage_room SET poll_issued=?,poll_at=?,poll_token=?,source_pin=? WHERE lane=?',revision,now,saveHash([nonce]),pin,lane);
   return Object.freeze({revision,started:now,nonce});
  });
 }
 function storeStage(r,revision,stage,seen,held){
  held=held||stage===null||r.terminal_stage!==null&&stage!==r.terminal_stage;
  const terminal=!held&&terminalStates.has(stage)?stage:r.terminal_stage;
  exec('UPDATE stage_room SET revision=?,stage=?,seen=?,terminal_stage=?,poll_token=NULL WHERE lane=?',
   revision,held?null:stage,seen,terminal,r.lane);
  if(!held&&r.source_pin!==null)
   exec('UPDATE stage_room SET last_verified_stage=?,last_verified_at=?,source_auth_hold=NULL WHERE lane=?',stage,seen,r.lane);
  // Any settled newer revision makes an unissued ticket obsolete, even if
  // the source text has not changed. An already-released handoff remains untouched.
  discardPrepared(r);
  // In-flight uncertainty remains held; read failure says nothing about delivery.
  return held?'held_without_source':'stored';
 }
 function observe(snapshot,now){
  const {lane,revision,stage,seen,proof}=read(snapshot,['lane','revision','stage','seen','proof']);
  const verified=proof==='own_source_read'&&stage!=='provider_interrupted'&&stages.has(stage),absent=proof==='own_source_unavailable'&&stage===null;
  if(!id(lane)||!nat(revision)||!nat(seen)||!nat(now)||seen>now||now-seen>maxAge||!verified&&!absent)
   return 'unverified';
  return tx(()=>{
   const r=get(lane);
   if(!current(r,snapshot))return 'not_authorized';
   if(r.poll_issued!==null)return 'older_poll';
   if(revision<=r.revision||r.seen!==null&&seen<r.seen)return 'stale';
   return storeStage(r,revision,stage,seen,absent);
  });
 }
 function settleRead(target,ticket,now,project,pin=null){
  const lane=own(target,'lane'),{revision,started,nonce}=read(ticket,['revision','started','nonce']);
  if(!id(lane)||!nat(now)||!nat(revision)||!nat(started)||typeof nonce!=='string'||
     !/^[a-f0-9]{32}$/.test(nonce)||typeof project!=='function'||pin!==null&&!sourceDigest(pin))return 'unverified';
  return tx(()=>{
   const r=get(lane);
   if(!delivery(r,target))return 'not_authorized';
   if(r.poll_token===null||revision<=r.revision||revision!==r.poll_issued||started!==r.poll_at||
      saveHash([nonce])!==r.poll_token)return 'older_poll';
   if(r.source_pin!==pin)return 'not_authorized';
   if(now<started)return 'unverified';
   if(now-started>maxAge)return storeStage(r,revision,null,started,true);
   // Only trusted, synchronous adapter code is passed here. Recheck the
   // reservation before running it so a stale result never advances adapter
   // state in a losing replica, either.
   const projected=project(r.native_dsh===null?null:Object.freeze(JSON.parse(r.native_dsh)),r.terminal_stage);
   const stage=typeof projected==='string'?projected:own(projected,'stage');
   if(pin!==null&&stage===null&&own(projected,'authorizationRequired')===true){
    // Hide previous proof on explicit refusal, not ordinary task expiration.
    // Retain native sequence only as a fence against older replies on recovery.
    exec('UPDATE stage_room SET last_verified_stage=NULL,last_verified_at=NULL,source_auth_hold=1 WHERE lane=?',lane);
    return storeStage(r,revision,null,started,true);
   }
   const native=read(own(projected,'dsh'),['delivery','execution','revision']);
   const interrupted=own(own(projected,'dsh'),'interrupted')===true;
   if(stage==='provider_interrupted'&&!(pin!==null&&interrupted&&native.delivery==='RECEIVED_BY_NODE'&&native.execution==='FAILED'&&
     Number.isSafeInteger(native.revision)&&native.revision>=0))
    return storeStage(r,revision,null,started,true);
   if(pin!==null&&['QUEUED_LOCAL','WAITING_FOR_PEER','STORED_BY_RELAY','RECEIVED_BY_NODE','DELIVERY_EXPIRED'].includes(native.delivery)&&
     ['QUEUED','RUNNING','WAITING_HUMAN','COMPLETED','FAILED','CANCELED','REJECTED'].includes(native.execution)&&
     Number.isSafeInteger(native.revision)&&native.revision>=0){
    exec('UPDATE stage_room SET native_dsh=? WHERE lane=?',JSON.stringify(stage==='provider_interrupted'?{...native,interrupted:true}:native),r.lane);
   }
   const a2a=own(projected,'a2a');
   if(a2a!==undefined){
    if(pin===null||a2aStages.get(a2a)!==stage||!a2aStages.has(a2a)||
       !compatibleA2a(r.native_a2a_state,a2a)||r.terminal_stage!==null&&stage!==r.terminal_stage)
     return storeStage(r,revision,null,started,true);
    exec('UPDATE stage_room SET native_a2a_state=? WHERE lane=?',a2a,r.lane);
   }
   return storeStage(r,revision,stages.has(stage)?stage:null,started,false);
  });
 }
 // A board read does not reserve the source or release a notification.
 // Report observation and receipt independently. The receipt is only for
 // the board's existing notification and does not acknowledge provider execution.
 const boardSelect=`SELECT r.*,c.state AS outgoing_state FROM stage_room AS r
   LEFT JOIN stage_claim AS c ON c.ticket=r.outgoing AND c.lane=r.lane AND c.grant=r.grant`;
 function view(target,now){
  const lane=own(target,'lane');
  if(!id(lane)||!nat(now))return {status:'not_authorized'};
  return boardCard(target,now,db.prepare(boardSelect+' WHERE r.lane=?').get(lane));
 }
 // A single SQLite statement gives the workbench a coherent read even while
 // another connection refreshes individual lanes. Each card has its own grant.
 function viewBoard(targets,now){
  if(!Array.isArray(targets)||targets.length>32||!nat(now))return {status:'invalid_batch'};
  const input=Array.from({length:targets.length},(_,i)=>read(own(targets,i),
   ['lane','owner','work','epoch','region','scope','grant','channel','room']));
  const lanes=[...new Set(input.map(t=>t.lane).filter(id))];
  const rows=lanes.length?db.prepare(boardSelect+' WHERE r.lane IN ('+lanes.map(()=>'?').join(',')+')').all(...lanes):[];
  const byLane=new Map(rows.map(r=>[r.lane,r]));
  return {status:'snapshot',cards:input.map(t=>boardCard(t,now,byLane.get(t.lane)))};
 }
 function boardCard(target,now,row){
  if(!nat(now))return {status:'not_authorized'};
  if(!delivery(row,target))return {status:'not_authorized'};
  const receipt=row.outgoing_state==='awaiting_receipt'?'awaiting_receipt':
    row.outgoing_state==='prepared'&&nat(row.seen)&&now>=row.seen&&now-row.seen<=maxAge?'prepared':null;
  const label=labels.get(row.label);
  const at=row.poll_token!==null?row.poll_at:row.seen;
  const fresh=nat(at)&&now>=at&&now-at<=maxAge;
  // Previous proof is a non-actionable annotation, never a current stage.
  // Only the pinned original can contribute; a change of grant discards it.
  const previous=row.source_pin!==null&&stages.has(row.last_verified_stage)&&nat(row.last_verified_at)&&now>=row.last_verified_at
   ?{stage:row.last_verified_stage,checkedAt:row.last_verified_at}:null;
  const uncertain=status=>previous?{status,label,receipt,previous}:{status,label,receipt};
  if(row.source_auth_hold===1)return {status:'source_authorization_required',label,receipt};
  if(!fresh)return uncertain('needs_fresh_read');
  if(row.poll_token!==null)return uncertain('checking_source');
  if(!stages.has(row.stage))return uncertain('source_unconfirmed');
  return {status:'observed',label,stage:row.stage,text:stages.get(row.stage),receipt};
 }
 function claim(target,now){
  const lane=own(target,'lane');
  if(!id(lane)||!nat(now))return {status:'not_authorized'};
  return tx(()=>{
   const r=get(lane);
   if(!delivery(r,target))return {status:'not_authorized'};
   if(r.outgoing){
    if(!(nat(r.seen)&&now-r.seen>maxAge&&discardPrepared(r)))return {status:'reconcile_existing_claim'};
   }
   if(r.poll_token!==null)return {status:now-r.poll_at>maxAge?'needs_fresh_read':'checking_source'};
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
   if(r.poll_token!==null)return {status:now-r.poll_at>maxAge?'needs_fresh_read':'checking_source'};
   if(now<r.seen)return {status:'needs_fresh_read'};
   if(c.revision!==r.revision||now-r.seen>maxAge){
    discardPrepared(r);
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
 return Object.freeze({register,revoke,reserveRead,settleRead,observe,view,viewBoard,claim,take,settle});
}
