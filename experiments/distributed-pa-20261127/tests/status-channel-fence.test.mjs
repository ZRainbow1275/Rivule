import { DatabaseSync } from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';import test from 'node:test';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
const qq={lane:'fixture-qq-lane',owner:'fixture-local',work:'fixture-research-work',epoch:1,
 region:'domestic',destRegion:'domestic',label:'research',channel:'qq',room:'fixture-qq-room',scope:'fixture-qq-read',grant:1};
const dc={...qq,lane:'fixture-discord-lane',region:'intl',destRegion:'intl',channel:'discord',
 room:'fixture-discord-room',scope:'fixture-discord-read'};
const draft=(g,revision=1,stage='queued',seen=100,proof='own_source_read')=>({...g,revision,stage,seen,proof});
function use(t){
 const dir=mkdtempSync(join(tmpdir(),'rv-stage-')),file=join(dir,'stage.db');
 const a=new DatabaseSync(file),b=new DatabaseSync(file);
 t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true})});
 const x=openStatusFence(a),y=openStatusFence(b);
 for(const g of [qq,dc])assert.equal(x.register(g),'registered');
 return {x,y,a,b};
}
test('two independent same-label tasks appear only in their exact authorised rooms',t=>{
 const {x,y}=use(t);
 assert.equal(x.register({...qq,region:'intl'}),'not_authorized');
 for(const [g,other] of [[qq,dc],[dc,qq]]){
  assert.equal(x.observe(draft(g),100),'stored');
  const c=x.claim(g,100);assert.equal(c.status,'claimed'); assert(!('text' in c));
  assert.deepEqual(y.take(other,c.ticket,101),{status:'not_authorized'});
  assert.deepEqual(y.take({...g,room:other.room},c.ticket,101),{status:'not_authorized'});
  assert.deepEqual(y.take(g,c.ticket,101),{status:'offline_handoff',text:'研究：等待接单'});
  assert.equal(y.take(g,c.ticket,101).status,'not_authorized');
  assert.equal(y.settle(g,c.ticket,'delivered'),'delivered');
 }
});
test('keep payload and accessors outside the status lane and database',t=>{
 const {x,a}=use(t);
 const r=draft(qq,1,'provider_done_review_required');r.artifacts=['private-artifact-id'];r.content='secret token body';
 Object.defineProperty(r,'debug',{get(){throw Error('payload accessed')}});
 assert.equal(x.observe(r,100),'stored');const c=x.claim(qq,100);
 const v=x.take(qq,c.ticket,100);assert.equal(v.text,'研究：执行结束 · 待验收');
 for(const k of ['stage_room','stage_claim'])assert.doesNotMatch(JSON.stringify(a.prepare(`SELECT * FROM ${k}`).all()),/secret token body|private-artifact-id/);
 assert.equal(x.observe({...r,revision:2,stage:'secret user text'},100),'unverified');
});
test('retained records cannot become liveness or pass off action as receipt',t=>{
 const {x}=use(t);
 assert.equal(x.observe(draft(qq,1,'running_record_only',100,'relay_accepted'),100),'unverified');
 assert.equal(x.observe(draft(qq,1,'running_record_only'),100),'stored');
 const c=x.claim(qq,100);
 assert.equal(x.settle(qq,c.ticket,'delivered'),'not_authorized');
 assert.equal(x.take(qq,c.ticket,100).text,'研究：最近记录为执行中');
});
test('a newer reading can invalidate a prepared handoff before release',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);const c=x.claim(qq,100);
 assert.equal(y.observe(draft(qq,2,'provider_waits_for_input',101),101),'stored');
 assert.equal(x.view(qq,101).receipt,null);
 const next=y.claim(qq,101);assert.equal(next.status,'claimed');assert.notEqual(next.ticket,c.ticket);
 assert.equal(x.take(qq,c.ticket,101).status,'not_authorized');
 assert.equal(x.take(qq,next.ticket,101).text,'研究：执行方等待输入');
});
test('owner/grant revocation invalidates prepared ticket; unrelated channel progresses',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);const q=x.claim(qq,100);
 assert.equal(y.revoke(qq.lane,dc.room,qq.grant),'not_authorized');
 assert.equal(y.revoke(qq.lane,qq.owner,qq.grant),'revoked');
 assert.equal(x.take(qq,q.ticket,101).status,'not_authorized');
 assert.equal(x.settle(qq,q.ticket,'not_sent'),'not_authorized');
 const qq2={...qq,grant:2,scope:'fixture-qq-new-scope'};
 assert.equal(y.register(qq2),'registered');
 assert.equal(y.observe(draft(qq,2),101),'not_authorized');
 assert.equal(x.claim(qq2,101).status,'needs_fresh_read');
 assert.equal(x.observe(draft(dc,1,'provider_done_review_required'),100),'stored');
 assert.equal(x.take(dc,x.claim(dc,100).ticket,100).text,'研究：执行结束 · 待验收');
});
test('unknown output stays held across a second SQLite connection; no blind retry',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);const c=x.claim(qq,100);x.take(qq,c.ticket,100);
 assert.equal(x.settle(qq,c.ticket,'unknown'),'reconcile_existing_claim');
 assert.equal(y.claim(qq,101).status,'reconcile_existing_claim');
 assert.equal(y.take(qq,c.ticket,101).status,'not_authorized');
 assert.equal(y.register({...qq,grant:2}),'claim_pending');
 assert.equal(y.settle(dc,c.ticket,'delivered'),'not_authorized');
 assert.equal(y.settle(qq,c.ticket,'delivered'),'delivered');
 assert.equal(y.claim(qq,101).status,'unchanged');
});
test('expiry, backward records, other parties and stale state rejected',t=>{
 const {x}=use(t);
 assert.equal(x.observe(draft(qq,1,'queued',110),100),'unverified');
 assert.equal(x.observe(draft(qq,1,'queued',69),100),'unverified');
 assert.equal(x.observe(draft({...qq,owner:'fixture-other'},1,'queued',100),100),'not_authorized');
 x.observe(draft(qq,2,'queued'),100);assert.equal(x.observe(draft(qq,1,'queued'),100),'stale');
 const c=x.claim(qq,100);
 assert.equal(x.take(qq,c.ticket,131).status,'needs_fresh_read');
 assert.equal(x.claim(qq,131).status,'needs_fresh_read');
 assert.equal(x.revoke(null,null,null),'not_authorized');
});
test('a receipt after a same-stage refresh does not trigger a repeat notice',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);const c=x.claim(qq,100);x.take(qq,c.ticket,100);
 assert.equal(y.observe(draft(qq,2,'queued',101),101),'stored');
 y.settle(qq,c.ticket,'delivered');
 assert.equal(x.claim(qq,101).status,'unchanged');
 assert.equal(y.observe(draft(qq,3,'provider_failed',102),102),'stored');
 assert.equal(x.take(qq,x.claim(qq,102).ticket,102).text,'研究：执行未完成');
});
test('an ambiguous handoff remains locked after all local connections close',t=>{
 const dir=mkdtempSync(join(tmpdir(),'rv-stage-cold-')),file=join(dir,'stage.db');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a=new DatabaseSync(file),x=openStatusFence(a);
 assert.equal(x.register(qq),'registered');x.observe(draft(qq),100);
 const c=x.claim(qq,100);assert.equal(x.take(qq,c.ticket,100).status,'offline_handoff');
 a.close();
 const b=new DatabaseSync(file),y=openStatusFence(b);
 try{
  assert.equal(y.claim(qq,102).status,'reconcile_existing_claim');
  assert.equal(y.take(qq,c.ticket,102).status,'not_authorized');
  assert.equal(y.settle(qq,c.ticket,'not_sent'),'not_sent');
  assert.equal(y.claim(qq,102).status,'closed_revision');
 }finally{b.close();}
});
test('two rooms in one region may show the same coarse stage only with separate grants',t=>{
 const {x}=use(t);
 const second={...qq,lane:'fixture-second-lane',channel:'discord',room:'fixture-second-room',scope:'fixture-second-grant'};
 assert.equal(x.register(second),'registered');
 assert.equal(x.observe(draft(qq),100),'stored');
 assert.equal(x.claim(second,100).status,'needs_fresh_read');
 assert.equal(x.observe(draft({...second,scope:qq.scope}),100),'not_authorized');
 assert.equal(x.observe(draft(second),100),'stored');
 assert.equal(x.take(second,x.claim(second,100).ticket,100).text,'研究：等待接单');
});

test('read-only board separates source status and notification receipt across observers',t=>{
 const {x,y,a}=use(t);
 const rows=()=>JSON.stringify(['stage_room','stage_claim'].map(n=>a.prepare('SELECT * FROM '+n).all()));
 x.observe(draft(qq,1,'running_record_only'),100);
 x.observe(draft(dc,1,'provider_done_review_required'),100);
 const state0=rows();
 assert.deepEqual(y.view(qq,100),{status:'observed',label:'研究',stage:'running_record_only',text:'最近记录为执行中',receipt:null});
 assert.deepEqual(y.view(dc,100),{status:'observed',label:'研究',stage:'provider_done_review_required',text:'执行结束 · 待验收',receipt:null});
 for(const g of [{...qq,room:dc.room},{...qq,owner:dc.room},{...qq,scope:dc.scope},{...qq,region:'intl'},{...qq,grant:2},null])
  assert.deepEqual(y.view(g,100),{status:'not_authorized'});
 assert.equal(rows(),state0);
 const claim=x.claim(qq,100);
 assert.equal(y.view(qq,100).receipt,'prepared');
 assert.equal(x.take(qq,claim.ticket,101).status,'offline_handoff');
 assert.equal(y.view(qq,101).receipt,'awaiting_receipt');
 assert.equal(y.view(dc,101).receipt,null);
 assert.deepEqual(y.view(qq,132),{status:'needs_fresh_read',label:'研究',receipt:'awaiting_receipt'});
 assert.equal(y.settle(qq,claim.ticket,'delivered'),'delivered');
 assert.equal(x.view(qq,101).receipt,null);
 assert.equal(x.claim(qq,101).status,'unchanged');
});

test('board never displays the old stage during a newer read or after a read failure',t=>{
 const {x,y}=use(t);
 const ticket=x.reserveRead(qq,100);assert(ticket);
 assert.equal(x.settleRead(qq,ticket,101,()=> 'running_record_only'),'stored');
 const read=y.reserveRead(qq,102);assert(read);
 assert.deepEqual(x.view(qq,102),{status:'checking_source',label:'研究',receipt:null});
 assert.equal(x.claim(qq,102).status,'checking_source');
 assert.equal(x.view(qq,133).status,'needs_fresh_read');
 assert.equal(x.settleRead(qq,read,103,()=>null),'held_without_source');
 assert.deepEqual(y.view(qq,103),{status:'source_unconfirmed',label:'研究',receipt:null});
 assert.equal(y.view(qq,101).status,'needs_fresh_read');
 const retry=x.reserveRead(qq,104);
 assert.equal(y.settleRead(qq,retry,105,()=> 'provider_done_review_required'),'stored');
 assert.equal(x.view(qq,105).stage,'provider_done_review_required');
});

test('revocation hides receipt status and replica cannot restore a previous grant',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);
 const {ticket}=x.claim(qq,100);
 x.take(qq,ticket,101);
 assert.equal(y.revoke(qq.lane,qq.owner,qq.grant),'revoked');
 assert.deepEqual(x.view(qq,101),{status:'not_authorized'});
 assert.equal(y.settle(qq,ticket,'not_sent'),'not_sent');
 const replacement={...qq,grant:2,scope:'fixture-new-board'};
 assert.equal(y.register(replacement),'registered');
 assert.deepEqual(x.view(qq,102),{status:'not_authorized'});
 assert.deepEqual(x.view(replacement,102),{status:'needs_fresh_read',label:'研究',receipt:null});
});

test('board reads two separate grants in one SELECT, preserving caller order and independent receipts',t=>{
 const {x,y,b}=use(t);
 assert.equal(x.observe(draft(qq),100),'stored');
 const c=x.claim(qq,100);x.take(qq,c.ticket,100);
 assert.equal(x.observe(draft(dc,1,'provider_done_review_required'),100),'stored');
 let q=0;
 const db={exec:(...args)=>b.exec(...args),prepare:(sql)=>{
  if(sql.startsWith('SELECT r.'))q++;
  return b.prepare(sql);
 }};
 const board=openStatusFence(db);
 const before=b.prepare('SELECT total_changes() AS n').get().n;
 assert.deepEqual(board.viewBoard([dc,qq,dc],101),{status:'snapshot',cards:[y.view(dc,101),y.view(qq,101),y.view(dc,101)]});
 assert.equal(q,1);
 assert.equal(before,b.prepare('SELECT total_changes() AS n').get().n);
});

test('board does not reveal lane existence or credentials across rooms, scopes or revoked grants',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);x.observe(draft(dc),100);
 const bad={status:'not_authorized'};
 assert.equal(x.revoke(qq.lane,qq.owner,qq.grant),'revoked');
 const qq2={...qq,grant:2,scope:'fixture-qq-new-scope'};
 assert.equal(y.register(qq2),'registered');
 assert.deepEqual(x.viewBoard([qq,{...dc,scope:qq.scope},{...dc,room:qq.room},
  {...dc,region:'domestic'},{...dc,lane:'fixture-nonexistent'},dc,qq2],100),
  {status:'snapshot',cards:[bad,bad,bad,bad,bad,y.view(dc,100),y.view(qq2,100)]});
});

test('board bounds its reads and leaves expired/pending observations independent',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);x.observe(draft(dc),100);
 const pending=x.reserveRead(dc,125);assert.ok(pending);
 assert.deepEqual(y.viewBoard([qq,dc],131),{status:'snapshot',cards:[
  {status:'needs_fresh_read',label:'研究',receipt:null},
  {status:'checking_source',label:'研究',receipt:null}
 ]});
 assert.deepEqual(y.viewBoard([],131),{status:'snapshot',cards:[]});
 assert.deepEqual(y.viewBoard(Array(33).fill(qq),131),{status:'invalid_batch'});
 assert.deepEqual(y.viewBoard([qq],NaN),{status:'invalid_batch'});
 const input=[qq];Object.defineProperty(input,0,{get(){throw Error('unsafe slot')}});
 assert.deepEqual(y.viewBoard(input,131),{status:'snapshot',cards:[{status:'not_authorized'}]});
});

test('a crashed preparation expires without an acknowledgment, but a backward clock cannot discard it',t=>{
 const {x,y,a}=use(t);
 x.observe(draft(qq),100);
 const first=x.claim(qq,100);
 assert.equal(y.take(qq,first.ticket,99).status,'needs_fresh_read');
 assert.equal(y.view(qq,100).receipt,'prepared');
 assert.equal(y.view(qq,131).receipt,null);
 assert.equal(y.claim(qq,131).status,'needs_fresh_read');
 assert.equal(a.prepare('SELECT state FROM stage_claim WHERE ticket=?').get(first.ticket).state,'superseded');
 assert.equal(y.observe(draft(qq,2,'running_record_only',133),133),'stored');
 const next=y.claim(qq,133);
 assert.equal(next.status,'claimed');
 assert.notEqual(next.ticket,first.ticket);
 assert.equal(x.take(qq,first.ticket,133).status,'not_authorized');
 assert.equal(y.take(qq,next.ticket,133).status,'offline_handoff');
});

test('an unsent grant can rotate immediately; an already-released one still awaits its original receipt',t=>{
 const {x,y}=use(t);
 x.observe(draft(qq),100);
 const old=x.claim(qq,100);
 const replacement={...qq,grant:2,scope:'fixture-replacement-scope'};
 assert.equal(y.register(replacement),'registered');
 assert.equal(x.take(qq,old.ticket,101).status,'not_authorized');
 assert.equal(y.observe(draft(replacement,1,'queued',101),101),'stored');
 const newNotice=y.claim(replacement,101);
 assert.equal(y.take(replacement,newNotice.ticket,101).status,'offline_handoff');
 const third={...replacement,grant:3};
 assert.equal(x.register(third),'claim_pending');
 assert.equal(y.claim(replacement,200).status,'reconcile_existing_claim');
 assert.equal(y.settle(replacement,newNotice.ticket,'unknown'),'reconcile_existing_claim');
 assert.equal(x.register(third),'claim_pending');
 assert.equal(x.settle(replacement,newNotice.ticket,'not_sent'),'not_sent');
 assert.equal(y.register(third),'registered');
 assert.deepEqual(y.view(replacement,200),{status:'not_authorized'});
});

test('a successful same-stage refresh replaces an unreleased preparation but does not duplicate a handed-off one',t=>{
 const {x,y}=use(t);
 const t1=x.reserveRead(qq,100);
 assert.equal(x.settleRead(qq,t1,100,()=> 'running_record_only'),'stored');
 const first=x.claim(qq,100);
 const t2=y.reserveRead(qq,101);
 assert.equal(y.take(qq,first.ticket,101).status,'checking_source');
 assert.equal(y.settleRead(qq,t2,101,()=> 'running_record_only'),'stored');
 const second=y.claim(qq,101);
 assert.notEqual(first.ticket,second.ticket);
 assert.equal(y.take(qq,second.ticket,101).status,'offline_handoff');
 const t3=x.reserveRead(qq,102);
 assert.equal(x.settleRead(qq,t3,102,()=> 'running_record_only'),'stored');
 assert.equal(x.claim(qq,102).status,'reconcile_existing_claim');
 assert.equal(y.settle(qq,second.ticket,'delivered'),'delivered');
 assert.equal(x.claim(qq,103).status,'unchanged');
});
