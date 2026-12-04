import test from 'node:test';import A from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
import {openDurableProviderStageProjection as connect} from '../workspace/provider-stage-readback.mjs';
const qq={lane:'fixture-qq',owner:'fixture-owner',work:'fixture-work-a',epoch:1,region:'domestic',
 destRegion:'domestic',label:'research',channel:'qq',room:'fixture-qq-room',scope:'fixture-qq-scope',grant:1};
const ds={node:'fixture-src-node',peer:'fixture-peer-node',delegation:'fixture-same-original',route:'RELAY',region:'domestic',epoch:1};
const dc={...qq,lane:'fixture-dc',work:'fixture-work-b',region:'intl',destRegion:'intl',channel:'discord',room:'fixture-dc-room',scope:'fixture-dc-scope'};
const oa={instance:'fixture-claw',peer:'fixture-peer',task:'fixture-task',context:'fixture-context',region:'fixture-intl',epoch:1};
const record=(status,revision=1)=>({transport:200,provenNode:ds.node,body:{found:true,direction:'OUTGOING',peerNodeId:ds.peer,
 delegationId:ds.delegation,status,deliveryStatus:'RECEIVED_BY_NODE',revision}});
const response=(q,state,at)=>({transport:200,binding:oa,body:{jsonrpc:'2.0',id:q.native.requestId,
 result:{id:oa.task,contextId:oa.context,status:{state,timestamp:new Date(at*1000).toISOString()}}}});
function withFile(t){
 const path=mkdtempSync(join(tmpdir(),'rv-read-fence-')),dbPath=join(path,'board.db');
 t.after(()=>rmSync(path,{force:true,recursive:true}));
 const open=()=>{const db=new DatabaseSync(dbPath),f=openStatusFence(db);let closed=false;const close=()=>{if(!closed){closed=true;db.close();}};t.after(close);return {f,close,db};};
 return open;
}
test('racing observer processes share one lane sequence; a losing terminal response never becomes local adapter truth',t=>{
 const open=withFile(t),a=open(),b=open();
 A.equal(a.f.register(qq),'registered');
 const x=connect(a.f,qq,'dsh',ds),y=connect(b.f,qq,'dsh',ds);
 const slow=x.issue(100),fast=y.issue(101);
 A.equal(slow.local.readSequence,1);A.equal(fast.local.readSequence,2);
 A.equal(x.accept(slow,record('COMPLETED',2),102),'older_poll');
 A.equal(y.accept(fast,record('RUNNING'),102),'stored');
 const next=x.issue(103);A.equal(next.local.readSequence,3);
 A.equal(x.accept(next,record('RUNNING'),103),'stored');
 const posted=a.f.claim(qq,104);
 A.equal(b.f.take(qq,posted.ticket,104).text,'研究：最近记录为执行中');
});
test('cold restart issues a higher read; old callback cannot clear the fresh result',t=>{
 const open=withFile(t),a=open();a.f.register(dc);
 const x=connect(a.f,dc,'openclaw',oa),old=x.issue(100);
 a.close();
 const b=open(),y=connect(b.f,dc,'openclaw',oa),now=y.issue(103);
 A.equal(now.local.readSequence,old.local.readSequence+1);
 A.equal(y.accept(now,response(now,'TASK_STATE_COMPLETED',104),104),'stored');
 let touched=0;
 A.equal(b.f.settleRead(dc,old.local.receipt,105,()=>{touched++;return null;}),'older_poll');A.equal(touched,0);
 const c=b.f.claim(dc,105);A.equal(b.f.take(dc,c.ticket,105).text,'研究：执行结束 · 待验收');
});
test('read longer than freshness deadline is held without parsing content even if it returns OK',t=>{
 const open=withFile(t),{f}=open();f.register(qq);
 const x=connect(f,qq,'dsh',ds);
 const pre=x.issue(90);A.equal(x.accept(pre,record('RUNNING'),90),'stored');const ready=f.claim(qq,90);
 const q=x.issue(100);
 A.equal(f.take(qq,ready.ticket,110).status,'checking_source');
 A.equal(f.take(qq,ready.ticket,131).status,'needs_fresh_read');
 let reads=0;
 const late=new Proxy(record('COMPLETED',2).body,{getOwnPropertyDescriptor(o,k){reads++;return Reflect.getOwnPropertyDescriptor(o,k);}});
 A.equal(x.accept(q,{transport:200,provenNode:ds.node,body:late},131),'held_without_source');
 A.equal(reads,0);
 A.equal(f.take(qq,ready.ticket,131).status,'not_authorized');
 A.equal(f.claim(qq,131).status,'needs_fresh_read');
});
test('a room change or revoke fences the earlier receipt; another channel continues independently',t=>{
 const open=withFile(t),{f,db}=open();f.register(qq);f.register(dc);
 const lease=f.reserveRead(qq,100);
 A.equal(f.settleRead({...qq,room:dc.room},lease,101,()=>{throw Error('do not read');}),'not_authorized');
 A.equal(f.revoke(qq.lane,qq.owner,1),'revoked');
 const r2={...qq,grant:2,epoch:2};A.equal(f.register(r2),'registered');const cur=f.reserveRead(r2,101);
 A.equal(f.settleRead(r2,lease,101,()=>{throw Error('do not read');}),'older_poll');
 A.equal(f.settleRead(r2,cur,102,()=>null),'held_without_source');
 const v=connect(f,dc,'openclaw',oa),o=v.issue(104);
 A.equal(v.accept(o,response(o,'TASK_STATE_WORKING',104),105),'stored');
 A.equal(f.take(dc,f.claim(dc,105).ticket,105).text,'研究：最近记录为执行中');
 A.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM stage_room').all()),new RegExp(lease.nonce));
});
test('a later authorized read starts before notification delivery; ambiguous older delivery remains on hold',t=>{
 const open=withFile(t),{f}=open();f.register(qq);
 const d=connect(f,qq,'dsh',ds),q=d.issue(100);A.equal(d.accept(q,record('RUNNING'),101),'stored');
 const row=f.claim(qq,102);A.equal(f.take(qq,row.ticket,102).status,'offline_handoff');
 const newRead=d.issue(103);A.equal(d.accept(newRead,{transport:403},104),'held_without_source');
 A.equal(f.claim(qq,104).status,'reconcile_existing_claim');
 A.equal(f.settle(qq,row.ticket,'unknown'),'reconcile_existing_claim');
 A.equal(f.take(qq,row.ticket,104).status,'not_authorized');
});

test('a rebuilt observer cannot bind the same DSH grant to a different original or peer',t=>{
 const open=withFile(t),a=open();a.f.register(qq);
 const x=connect(a.f,qq,'dsh',ds),q=x.issue(100);
 A.equal(x.accept(q,record('RUNNING'),100),'stored');a.close();
 const b=open();
 for(const changed of [{delegation:'fixture-other-original'},{peer:'fixture-other-peer'},{node:'fixture-other-node'},{route:'DIRECT'}]){
  const wrong=connect(b.f,qq,'dsh',{...ds,...changed});A.equal(wrong.issue(101),null);
 }
 A.equal(b.f.reserveRead(qq,101),null,'a raw reservation cannot take over a pinned provider grant');
 const live=connect(b.f,qq,'dsh',ds),next=live.issue(101);A.equal(next.local.readSequence,2);
 A.equal(live.accept(next,record('COMPLETED',2),102),'stored');
 const row=b.db.prepare('SELECT source_pin FROM stage_room').get();
 A.match(row.source_pin,/^[a-f0-9]{64}$/);
 A.doesNotMatch(JSON.stringify(b.db.prepare('SELECT * FROM stage_room').all()),/fixture-same-original|fixture-src-node|fixture-peer-node/);
});
test('same-region provider type or OpenClaw original and context cannot overwrite current authorization',t=>{
 const open=withFile(t),{f}=open();f.register(dc);
 const keep=connect(f,dc,'openclaw',oa),q=keep.issue(100);
 for(const changed of [{context:'fixture-other-context'},{task:'fixture-other-task'},{instance:'fixture-other-instance'},{peer:'fixture-other-peer'}]){
  A.equal(connect(f,dc,'openclaw',{...oa,...changed}).issue(101),null);
 }
 A.equal(connect(f,dc,'dsh',{...ds,region:'intl'}).issue(101),null);
 A.equal(keep.accept(q,response(q,'TASK_STATE_COMPLETED',101),101),'stored');
 const out=f.claim(dc,102);A.match(f.take(dc,out.ticket,102).text,/待验收/);
});
test('even the current read ticket needs its pinned source before running its decoder',t=>{
 const open=withFile(t),{f}=open();f.register(qq);
 const keep=connect(f,qq,'dsh',ds),q=keep.issue(100);
 let reads=0;
 for(const pin of [null,'0'.repeat(64)]){
  A.equal(f.settleRead(qq,q.local.receipt,101,()=>{reads++;return 'provider_failed';},pin),'not_authorized');
 }
 A.equal(reads,0);
 A.equal(keep.accept(q,record('COMPLETED',2),101),'stored');
});
test('an explicit new grant can bind a new provider task without inheriting old source or stage',t=>{
 const open=withFile(t),{f}=open();f.register(qq);
 const x=connect(f,qq,'dsh',ds),q=x.issue(100);
 A.equal(x.accept(q,record('COMPLETED',2),101),'stored');
 const newGrant={...qq,grant:2,epoch:2},newSource={...ds,epoch:2,delegation:'fixture-new-original'};
 A.equal(f.register(newGrant),'registered');
 A.equal(x.issue(102),null);
 const p=connect(f,newGrant,'dsh',newSource), fresh=p.issue(103);
 const r=record('RUNNING',1);r.body.delegationId=newSource.delegation;
 A.equal(p.accept(fresh,r,103),'stored');
 A.match(f.take(newGrant,f.claim(newGrant,104).ticket,104).text,/最近记录为执行中/);
});
test('legacy unbound status remains readable but cannot be inherited by a newly pinned task',t=>{
 const open=withFile(t),{f}=open();f.register(qq);
 A.equal(f.observe({...qq,proof:'own_source_read',revision:1,seen:100,stage:'provider_failed'},100),'stored');
 const p=connect(f,qq,'dsh',ds);
 A.equal(p.issue(101),null);
 const notice=f.claim(qq,101);
 A.equal(f.take(qq,notice.ticket,101).text,'研究：执行未完成');
});

test('cold observer keeps original native revision even when a newer local poll carries old provider state',t=>{
 const open=withFile(t),a=open();a.f.register(qq);
 const x=connect(a.f,qq,'dsh',ds);
 A.equal(x.accept(x.issue(100),record('RUNNING',8),100),'stored');a.close();
 const b=open(),y=connect(b.f,qq,'dsh',ds);
 A.equal(y.accept(y.issue(101),record('WAITING_HUMAN',7),102),'held_without_source');
 A.equal(b.f.claim(qq,102).status,'needs_fresh_read');
 let last=JSON.parse(b.db.prepare('SELECT native_dsh FROM stage_room').get().native_dsh);
 A.deepEqual(last,{delivery:'RECEIVED_BY_NODE',execution:'RUNNING',revision:8});
 A.equal(y.accept(y.issue(103),record('WAITING_HUMAN',8),104),'held_without_source');
 A.equal(y.accept(y.issue(105),record('WAITING_HUMAN',9),106),'stored');
 A.match(b.f.take(qq,b.f.claim(qq,106).ticket,106).text,/执行方等待输入/);
});
test('native delivery advances at the same execution revision, but cannot retreat on another connection',t=>{
 const open=withFile(t),a=open(),b=open();a.f.register(qq);
 const x=connect(a.f,qq,'dsh',ds),y=connect(b.f,qq,'dsh',ds);
 const relay=record('QUEUED',2);relay.body.deliveryStatus='STORED_BY_RELAY';
 A.equal(x.accept(x.issue(100),relay,100),'stored');
 A.equal(y.accept(y.issue(101),record('QUEUED',2),101),'stored');
 const claim=b.f.claim(qq,101);A.equal(claim.status,'claimed');
 A.equal(x.accept(x.issue(102),relay,103),'held_without_source');
 A.equal(b.f.take(qq,claim.ticket,103).status,'not_authorized');
 A.equal(y.accept(y.issue(104),record('RUNNING',3),104),'stored');
 A.match(b.f.take(qq,b.f.claim(qq,104).ticket,104).text,/最近记录为执行中/);
});
test('relay-only running never becomes actionable, but its native revision is still ordered',t=>{
 const open=withFile(t),{f,db}=open();f.register(qq);
 const x=connect(f,qq,'dsh',ds);
 const relay=record('RUNNING',4);relay.body.deliveryStatus='STORED_BY_RELAY';
 relay.body.summary='fixture-private-summary';relay.body.outputs=['fixture-private-output'];
 A.equal(x.accept(x.issue(100),relay,101),'held_without_source');
 A.equal(f.claim(qq,101).status,'needs_fresh_read');
 A.equal(x.accept(x.issue(102),record('QUEUED',3),103),'held_without_source');
 A.equal(x.accept(x.issue(104),record('RUNNING',4),105),'stored');
 A.doesNotMatch(db.prepare('SELECT native_dsh FROM stage_room').get().native_dsh,/private-|fixture-/);
});
test('a new authorized original has no inherited provider clock; independent A2A lane stays active',t=>{
 const open=withFile(t),{f}=open();f.register(qq);f.register(dc);
 const x=connect(f,qq,'dsh',ds),a2a=connect(f,dc,'openclaw',oa),r=a2a.issue(100);
 A.equal(x.accept(x.issue(100),record('COMPLETED',12),101),'stored');
 A.equal(a2a.accept(r,response(r,'TASK_STATE_COMPLETED',101),101),'stored');
 const g={...qq,grant:2,epoch:2},s={...ds,epoch:2,delegation:'fixture-new-original'};
 A.equal(f.register(g),'registered');const restart=connect(f,g,'dsh',s);
 const raw=record('RUNNING',1);raw.body.delegationId=s.delegation;
 A.equal(restart.accept(restart.issue(102),raw,102),'stored');
 A.match(f.take(g,f.claim(g,102).ticket,102).text,/记录为执行中/);
 A.match(f.take(dc,f.claim(dc,102).ticket,102).text,/待验收/);
});

test('cold A2A replica cannot move working back to queue, even with a later wall timestamp',t=>{
 const open=withFile(t),a=open();a.f.register(dc);
 const x=connect(a.f,dc,'openclaw',oa),q=x.issue(100);
 A.equal(x.accept(q,response(q,'TASK_STATE_WORKING',300),100),'stored');a.close();
 const b=open(),y=connect(b.f,dc,'openclaw',oa),slow=y.issue(101);
 const lateQueue=response(slow,'TASK_STATE_SUBMITTED',500);
 Object.defineProperty(lateQueue.body.result,'artifacts',{get(){throw Error('private data not allowed');}});
 A.equal(y.accept(slow,lateQueue,101),'held_without_source');
 A.equal(b.f.claim(dc,101).status,'needs_fresh_read');
 A.equal(b.db.prepare('SELECT native_a2a_state FROM stage_room').get().native_a2a_state,'running_record_only');
 const finish=y.issue(102);
 A.equal(y.accept(finish,response(finish,'TASK_STATE_COMPLETED',240),103),'stored','a clock reading is context, not a global revision');
 A.equal(b.f.take(dc,b.f.claim(dc,103).ticket,103).text,'研究：执行结束 · 待验收');
});
test('an unavailable read or conflicting replica cannot replace the original terminal native A2A state',t=>{
 const open=withFile(t),{f,db}=open();f.register(dc);
 const x=connect(f,dc,'openclaw',oa),q=x.issue(100),done=response(q,'TASK_STATE_REJECTED',100);
 done.body.result.status.message={text:'private-a2a-note'};
 A.equal(x.accept(q,done,100),'stored');
 const claim=f.claim(dc,100);A.equal(f.take(dc,claim.ticket,100).status,'offline_handoff');
 A.equal(f.settle(dc,claim.ticket,'delivered'),'delivered');
 const unavailable=x.issue(101);
 A.equal(x.accept(unavailable,{transport:200,binding:oa,body:{jsonrpc:'2.0',id:unavailable.native.requestId,error:{code:-32001}}},101),'held_without_source');
 const another=open(),y=connect(another.f,dc,'openclaw',oa),change=y.issue(102);
 A.equal(y.accept(change,response(change,'TASK_STATE_FAILED',1000),102),'held_without_source','failed and rejected map to same display but differ natively');
 const same=y.issue(103);
 A.equal(y.accept(same,response(same,'TASK_STATE_REJECTED',98),103),'stored');
 A.equal(another.f.claim(dc,103).status,'unchanged');
 const saved=db.prepare('SELECT native_a2a_state, native_dsh FROM stage_room').get();
 A.deepEqual({...saved},{native_a2a_state:'provider_rejected',native_dsh:null});
 A.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM stage_room').all()),/private-a2a-note|fixture-context|1970-01-01/);
});
test('new grant resets A2A lifecycle without interfering with another authorized provider',t=>{
 const open=withFile(t),{f,db}=open();f.register(dc);f.register(qq);
 const x=connect(f,dc,'openclaw',oa),q=x.issue(100),d=connect(f,qq,'dsh',ds);
 A.equal(x.accept(q,response(q,'TASK_STATE_COMPLETED',100),100),'stored');
 A.equal(d.accept(d.issue(100),record('RUNNING',4),100),'stored');
 const g={...dc,grant:2,epoch:2},s={...oa,epoch:2,task:'fixture-different-task'};
 A.equal(f.register(g),'registered');A.equal(x.issue(101),null);
 A.equal(db.prepare('SELECT native_a2a_state FROM stage_room WHERE lane=?').get(dc.lane).native_a2a_state,null);
 const y=connect(f,g,'openclaw',s),r=y.issue(102),body=response(r,'TASK_STATE_SUBMITTED',10);
 body.binding=s;body.body.result.id=s.task;
 A.equal(y.accept(r,body,102),'stored');
 A.equal(f.take(g,f.claim(g,102).ticket,102).text,'研究：等待接单');
 A.equal(f.take(qq,f.claim(qq,102).ticket,102).text,'研究：最近记录为执行中');
});

test('a confirmed DSH interruption survives cold read without repeating or including private text',t=>{
 const open=withFile(t),a=open();a.f.register(qq);
 const x=connect(a.f,qq,'dsh',ds),r=record('FAILED',7);
 Object.assign(r.body,{errorCode:'EXECUTION_INTERRUPTED',errorMessage:'private-message',outputs:['private-result']});
 A.equal(x.accept(x.issue(100),r,100),'stored');
 const c=a.f.claim(qq,100);A.equal(a.f.take(qq,c.ticket,100).text,'研究：执行中断 · 实际动作待核对');
 A.equal(a.f.settle(qq,c.ticket,'delivered'),'delivered');
 a.close();
 const b=open(),y=connect(b.f,qq,'dsh',ds);
 A.equal(y.accept(y.issue(101),record('FAILED',7),101),'stored');
 A.equal(b.f.claim(qq,101).status,'unchanged');
 const divergent=record('FAILED',7);divergent.body.errorCode='OTHER_FAILURE';
 A.equal(y.accept(y.issue(102),divergent,102),'held_without_source');
 A.equal(b.f.claim(qq,102).status,'needs_fresh_read');
 A.equal(y.accept(y.issue(103),record('FAILED',7),103),'stored');
 A.equal(b.f.claim(qq,103).status,'unchanged');
 A.deepEqual(JSON.parse(b.db.prepare('SELECT native_dsh FROM stage_room').get().native_dsh),
  {delivery:'RECEIVED_BY_NODE',execution:'FAILED',revision:7,interrupted:true});
 A.doesNotMatch(JSON.stringify(b.db.prepare('SELECT * FROM stage_room').all()),/private-message|private-result|OTHER_FAILURE|EXECUTION_INTERRUPTED/);
});
test('relay copy and generic observation cannot turn a failure into a receiver interruption',t=>{
 const open=withFile(t),{f,db}=open();f.register(qq);f.register(dc);
 A.equal(f.observe({...qq,proof:'own_source_read',revision:1,seen:99,stage:'provider_interrupted'},99),'unverified');
 const x=connect(f,qq,'dsh',ds);const relay=record('FAILED',7);
 Object.assign(relay.body,{deliveryStatus:'STORED_BY_RELAY',errorCode:'EXECUTION_INTERRUPTED'});
 A.equal(x.accept(x.issue(100),relay,100),'held_without_source');
 A.equal(f.claim(qq,100).status,'needs_fresh_read');
 A.equal(JSON.parse(db.prepare('SELECT native_dsh FROM stage_room WHERE lane=?').get(qq.lane).native_dsh).interrupted,undefined);
 // Without a reason backed by a receiver on this read, the later valid record is generic.
 A.equal(x.accept(x.issue(101),record('FAILED',7),101),'stored');
 A.equal(f.take(qq,f.claim(qq,101).ticket,101).text,'研究：执行未完成');
 const y=connect(f,dc,'openclaw',oa),a=y.issue(102);
 A.equal(y.accept(a,response(a,'TASK_STATE_COMPLETED',102),102),'stored');
 A.equal(f.take(dc,f.claim(dc,102).ticket,102).text,'研究：执行结束 · 待验收');
});
test('expiration, active execution, and established ordinary terminal do not acquire an interruption badge',t=>{
 const open=withFile(t),{f}=open();f.register(qq);
 const x=connect(f,qq,'dsh',ds),r=record('RUNNING',7);r.body.errorCode='EXECUTION_INTERRUPTED';
 A.equal(x.accept(x.issue(100),r,100),'stored');
 const c=f.claim(qq,100);
 A.equal(f.take(qq,c.ticket,100).text,'研究：最近记录为执行中');
 A.equal(f.settle(qq,c.ticket,'delivered'),'delivered');
 const q={...qq,lane:'fixture-qq-expire'};
 f.register(q);
 const expiry=connect(f,q,'dsh',ds),e=record('FAILED',8);
 Object.assign(e.body,{deliveryStatus:'DELIVERY_EXPIRED',errorCode:'EXECUTION_INTERRUPTED'});
 A.equal(expiry.accept(expiry.issue(101),e,101),'stored');
 A.equal(f.take(q,f.claim(q,101).ticket,101).text,'研究：执行未完成');
 A.equal(x.accept(x.issue(102),record('FAILED',8),102),'stored');
 const changed=record('FAILED',8);changed.body.errorCode='EXECUTION_INTERRUPTED';
 A.equal(x.accept(x.issue(103),changed,103),'stored');
 const w=f.claim(qq,103);A.equal(w.status,'claimed');
 A.equal(f.take(qq,w.ticket,103).text,'研究：执行未完成');
});

test('pinned board preserves last proven state across provider retention loss and a cold reopen without granting a new notice',t=>{
 const open=withFile(t),a=open();
 a.f.register(dc);a.f.register(qq);
 const y=connect(a.f,dc,'openclaw',oa),done=y.issue(100);
 A.equal(y.accept(done,response(done,'TASK_STATE_COMPLETED',102),102),'stored');
 const stale={stage:'provider_done_review_required',checkedAt:100};
 const notice=a.f.claim(dc,103);
 A.equal(a.f.take(dc,notice.ticket,103).status,'offline_handoff');
 a.close();
 const b=open(),z=connect(b.f,dc,'openclaw',oa);
 A.deepEqual(b.f.view(dc,131),{status:'needs_fresh_read',label:'研究',receipt:'awaiting_receipt',previous:stale});
 const missing=z.issue(132);
 A.equal(b.f.view(dc,133).status,'checking_source');
 A.equal(z.accept(missing,{transport:200,binding:oa,body:{jsonrpc:'2.0',id:missing.native.requestId,error:{code:-32001,message:'fixture missing'}}},133),'held_without_source');
 A.deepEqual(b.f.viewBoard([qq,dc],133).cards[1],{status:'source_unconfirmed',label:'研究',receipt:'awaiting_receipt',previous:stale});
 A.equal(b.f.claim(dc,133).status,'reconcile_existing_claim');
 A.equal(b.f.settle(dc,notice.ticket,'delivered'),'delivered');
 A.equal(b.f.claim(dc,133).status,'needs_fresh_read');
});

test('stale, conflicting or late provider results do not overwrite last verified evidence',t=>{
 const open=withFile(t),{f}=open();
 f.register(qq);
 const x=connect(f,qq,'dsh',ds);
 let q=x.issue(100);A.equal(x.accept(q,record('RUNNING',5),101),'stored');
 q=x.issue(102);A.equal(x.accept(q,record('QUEUED',4),103),'held_without_source');
 A.deepEqual(f.view(qq,103).previous,{stage:'running_record_only',checkedAt:100});
 q=x.issue(105);A.equal(x.accept(q,record('COMPLETED',6),140),'held_without_source');
 A.deepEqual(f.view(qq,140).previous,{stage:'running_record_only',checkedAt:100});
 A.equal(Object.hasOwn(f.view(qq,99),'previous'),false);
 q=x.issue(141);A.equal(x.accept(q,record('COMPLETED',6),142),'stored');
 A.equal(Object.hasOwn(f.view(qq,142),'previous'),false);
 A.deepEqual(f.view(qq,172).previous,{stage:'provider_done_review_required',checkedAt:141});
});

test('authorization rotation removes historical evidence before accepting a different original',t=>{
 const open=withFile(t),{f,db}=open();
 f.register(qq);
 let y=connect(f,qq,'dsh',ds),q=y.issue(100);
 A.equal(y.accept(q,record('RUNNING',2),101),'stored');
 A.deepEqual(f.view({...qq,room:'fixture-wrong-room'},140),{status:'not_authorized'});
 A.equal(f.revoke(qq.lane,qq.owner,qq.grant),'revoked');
 A.deepEqual(f.view(qq,140),{status:'not_authorized'});
 A.equal(db.prepare('SELECT last_verified_stage AS s FROM stage_room WHERE lane=?').get(qq.lane).s,null);
 const next={...qq,grant:2};
 A.equal(f.register(next),'registered');
 y=connect(f,next,'dsh',{...ds,delegation:'fixture-other-original'});q=y.issue(141);
 A.equal(Object.hasOwn(f.view(next,142),'previous'),false);
 A.equal(y.accept(q,record('COMPLETED',3),142),'held_without_source');
 A.equal(Object.hasOwn(f.view(next,142),'previous'),false);
});

test('explicit source refusal removes previous evidence across restart while preserving in-flight receipt and another channel',t=>{
 const open=withFile(t),a=open();a.f.register(dc);a.f.register(qq);
 const x=connect(a.f,dc,'openclaw',oa),d=connect(a.f,qq,'dsh',ds);
 const done=x.issue(100);
 A.equal(x.accept(done,response(done,'TASK_STATE_COMPLETED',100),100),'stored');
 A.equal(d.accept(d.issue(100),record('RUNNING',4),100),'stored');
 const notice=a.f.claim(dc,100);
 A.equal(a.f.take(dc,notice.ticket,100).status,'offline_handoff');
 A.equal(x.accept(x.issue(101),{transport:403,binding:oa},101),'held_without_source');
 const hold={status:'source_authorization_required',label:'研究',receipt:'awaiting_receipt'};
 A.deepEqual(a.f.viewBoard([dc,qq],102).cards[0],hold);
 A.equal(a.f.view(qq,102).stage,'running_record_only');
 a.close();
 const b=open(),y=connect(b.f,dc,'openclaw',oa);
 A.deepEqual(b.f.view(dc,500),hold);
 A.equal(b.f.claim(dc,500).status,'reconcile_existing_claim');
 A.equal(b.f.settle(dc,notice.ticket,'delivered'),'delivered');
 const q=y.issue(501);
 A.equal(y.accept(q,{transport:200,binding:oa,body:{jsonrpc:'2.0',id:q.native.requestId,error:{code:-32001}}},502),'held_without_source');
 A.deepEqual(b.f.view(dc,502),{...hold,receipt:null});
 const stale=y.issue(503);
 A.equal(y.accept(stale,response(stale,'TASK_STATE_WORKING',503),503),'held_without_source');
 A.deepEqual(b.f.view(dc,503),{...hold,receipt:null});
 const back=y.issue(504);
 A.equal(y.accept(back,response(back,'TASK_STATE_COMPLETED',504),504),'stored');
 A.equal(b.f.view(dc,504).stage,'provider_done_review_required');
 A.equal(b.f.claim(dc,504).status,'unchanged');
 A.deepEqual(b.f.view(dc,540).previous,{stage:'provider_done_review_required',checkedAt:504});
});
test('an exact DSH 401 cancels an unsent notice; late denial cannot hide a later authorized read',t=>{
 const open=withFile(t),a=open(),b=open();a.f.register(qq);
 const x=connect(a.f,qq,'dsh',ds),y=connect(b.f,qq,'dsh',ds);
 A.equal(x.accept(x.issue(100),record('RUNNING',4),100),'stored');
 const prepared=a.f.claim(qq,100);
 const p=x.issue(101),newer=y.issue(102);
 A.equal(y.accept(newer,record('RUNNING',5),102),'stored');
 A.equal(x.accept(p,{transport:401},103),'older_poll');
 A.equal(a.f.view(qq,103).stage,'running_record_only');
 A.equal(y.accept(y.issue(104),{transport:401},104),'held_without_source');
 A.deepEqual(a.f.view(qq,104),{status:'source_authorization_required',label:'研究',receipt:null});
 A.equal(a.f.take(qq,prepared.ticket,104).status,'not_authorized');
 A.equal(a.f.claim(qq,104).status,'needs_fresh_read');
 A.equal(y.accept(y.issue(105),record('RUNNING',4),105),'held_without_source');
 A.equal(a.f.view(qq,105).status,'source_authorization_required');
 A.equal(y.accept(y.issue(106),record('RUNNING',5),106),'stored');
 A.equal(a.f.view(qq,106).stage,'running_record_only');
});
