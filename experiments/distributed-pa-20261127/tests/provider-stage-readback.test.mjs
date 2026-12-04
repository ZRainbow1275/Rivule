import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
import {openProviderStageProjection} from '../workspace/provider-stage-readback.mjs';
const cq={lane:'fixture-qq-lane',owner:'fixture-owner',work:'fixture-work-a',epoch:1,
 region:'domestic',destRegion:'domestic',label:'research',channel:'qq',room:'fixture-qq-room',scope:'fixture-qq-scope',grant:1};
const cd={...cq,lane:'fixture-dc-lane',work:'fixture-work-b',region:'intl',destRegion:'intl',channel:'discord',room:'fixture-dc-room',scope:'fixture-dc-scope'};
const ds={node:'fixture-src-node',peer:'fixture-peer-node',delegation:'fixture-deleg-1',route:'RELAY',region:'domestic',epoch:1};
const oa={instance:'fixture-oa-instance',peer:'fixture-oa-peer',task:'fixture-oa-task',context:'fixture-oa-context',region:'fixture-intl',epoch:1};
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const f=openStatusFence(db);for(const g of [cq,cd])assert.equal(f.register(g),'registered');
 return {f,db,q:openProviderStageProjection(f,cq,'dsh',ds),d:openProviderStageProjection(f,cd,'openclaw',oa)};
}
const status=(x,delivery='STORED_BY_RELAY',revision=0)=>({transport:200,provenNode:ds.node,body:{found:true,direction:'OUTGOING',peerNodeId:ds.peer,delegationId:ds.delegation,status:x,deliveryStatus:delivery,revision}});
function rpc(ticket,state,t,change={}){
 const b={id:oa.task,contextId:oa.context,status:{state,timestamp:new Date(t*1000).toISOString(),message:{text:'hidden-message'}},artifacts:[{id:'hidden-artifact'}],...change};
 return {transport:200,binding:oa,body:{jsonrpc:'2.0',id:ticket.native.requestId,result:b}};
}
test('relay acceptance, receiver acceptance and active record stay separate on QQ',t=>{
 const {f,q}=setup(t);
 for(const [d,s,rev,expected] of [
  ['STORED_BY_RELAY','QUEUED',0,'中继已收'],
  ['RECEIVED_BY_NODE','QUEUED',0,'接收方已收'],
  ['RECEIVED_BY_NODE','RUNNING',1,'最近记录为执行中'],
 ]){
  const at=100+rev;
  assert.equal(q.accept(q.issue(),status(s,d,rev),at),'stored');const c=f.claim(cq,at);
  assert.equal(f.take(cq,c.ticket,at).text,'研究：'+expected);
  assert.equal(f.settle(cq,c.ticket,'delivered'),'delivered');
 }
});
test('source loss before handing off clears only that prepared notice',t=>{
 const {f,q,d}=setup(t);
 q.accept(q.issue(),status('QUEUED'),100);const pending=f.claim(cq,100);
 const req=d.issue();d.accept(req,rpc(req,'TASK_STATE_COMPLETED',101),101);
 assert.equal(q.accept(q.issue(),{transport:503},101),'held_without_source');
 assert.equal(f.take(cq,pending.ticket,101).status,'not_authorized');
 assert.equal(f.claim(cq,101).status,'needs_fresh_read');
 const c=f.claim(cd,101);assert.equal(f.take(cd,c.ticket,101).text,'研究：执行结束 · 待验收');
});
test('forged proof of provider execution and wrong-context observed results produce no reminder',t=>{
 const {f,q,d}=setup(t);
 assert.equal(q.accept(q.issue(),status('RUNNING','STORED_BY_RELAY',1),101),'held_without_source');
 assert.equal(f.claim(cq,101).status,'needs_fresh_read');
 const req=d.issue();assert.equal(d.accept(req,rpc(req,'TASK_STATE_WORKING',101,{contextId:'fixture-wrong'}),101),'held_without_source');
 assert.equal(f.claim(cd,101).status,'needs_fresh_read');
 assert.throws(()=>openProviderStageProjection(f,cq,'openclaw',oa),/same-region/);
});
test('an out-of-order denial cannot invalidate a later read for the same original',t=>{
 const {f,q}=setup(t);
 const late=q.issue(),last=q.issue();assert.equal(q.accept(last,status('RUNNING','RECEIVED_BY_NODE',1),101),'stored');
 assert.equal(q.accept(late,{transport:403},102),'older_poll');
 const c=f.claim(cq,102);assert.equal(f.take(cq,c.ticket,102).text,'研究：最近记录为执行中');
});
test('permission loss cannot turn an unknown already-handed-off notice into a resend',t=>{
 const {f,d}=setup(t);
 const req=d.issue();d.accept(req,rpc(req,'TASK_STATE_COMPLETED',101),101);
 const c=f.claim(cd,101);assert.equal(f.take(cd,c.ticket,101).status,'offline_handoff');
 assert.equal(d.accept(d.issue(),{transport:403,binding:oa},102),'held_without_source');
 assert.equal(f.claim(cd,102).status,'reconcile_existing_claim');
 assert.equal(f.settle(cd,c.ticket,'unknown'),'reconcile_existing_claim');
 assert.equal(f.take(cd,c.ticket,102).status,'not_authorized');
});
test('after cold observer reconstruction, prior terminal status still prevents rollback to running',t=>{
 const {f,d,db}=setup(t);
 const req=d.issue();d.accept(req,rpc(req,'TASK_STATE_COMPLETED',101),101);
 const c=f.claim(cd,101);f.take(cd,c.ticket,101);f.settle(cd,c.ticket,'delivered');
 const cold=openProviderStageProjection(openStatusFence(db),cd,'openclaw',oa,1);
 const late=cold.issue();assert.equal(cold.accept(late,rpc(late,'TASK_STATE_WORKING',102),102),'held_without_source');
 assert.equal(f.claim(cd,102).status,'needs_fresh_read');
 const now=cold.issue();assert.equal(cold.accept(now,rpc(now,'TASK_STATE_COMPLETED',103),103),'stored');
 assert.equal(f.claim(cd,103).status,'unchanged');
 assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM stage_room').all()),/hidden-message|hidden-artifact/);
});
test('missing original task is read uncertainty, never a new dispatch',t=>{
 const {f,d}=setup(t);
 const req=d.issue();assert.equal(d.accept(req,{transport:200,binding:oa,body:{jsonrpc:'2.0',id:req.native.requestId,error:{code:-32001}}},101),'held_without_source');
 assert.equal(f.claim(cd,101).status,'needs_fresh_read');
 assert.deepEqual(Object.keys(f),['register','revoke','reserveRead','settleRead','observe','view','viewBoard','claim','take','settle']);
});
test('older offline database keeps terminal history when adding the projection guard',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE stage_room (
  lane TEXT PRIMARY KEY, owner TEXT NOT NULL, work TEXT NOT NULL, epoch INTEGER NOT NULL,
  region TEXT NOT NULL, label TEXT NOT NULL, channel TEXT NOT NULL, room TEXT NOT NULL, scope TEXT NOT NULL,
  grant INTEGER NOT NULL, active INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  stage TEXT, seen INTEGER, outgoing TEXT, last_state TEXT);`);
 db.prepare('INSERT INTO stage_room VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(
  cd.lane,cd.owner,cd.work,cd.epoch,cd.region,cd.label,cd.channel,cd.room,cd.scope,cd.grant,1,1,
  'provider_done_review_required',101,'provider_done_review_required');
 const f=openStatusFence(db), d=openProviderStageProjection(f,cd,'openclaw',oa,1);
 const q=d.issue();assert.equal(d.accept(q,rpc(q,'TASK_STATE_WORKING',102),102),'held_without_source');
 assert.equal(db.prepare('SELECT terminal_stage AS s FROM stage_room').get().s,'provider_done_review_required');
 assert.equal(f.claim(cd,102).status,'needs_fresh_read');
});
