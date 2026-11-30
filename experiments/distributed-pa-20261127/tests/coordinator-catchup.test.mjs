import test from 'node:test';
import A from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
import {makeCoordinatorCatchup,receiveCoordinatorFrame,makeCoordinatorViewSession} from '../storage/coordinator-catchup.mjs';
const board='authority',key=Buffer.alloc(32,54),artifact='a'.repeat(64);
const auth={scope:board,subject:'primary',role:'coordinator'};
const owner=(subject='primary',view='tab-one',over={})=>({role:'coordinator',board,subject,view,policyEpoch:'grant1',
 active:true,fullBoard:true,rights:new Set(['coordinator:board:replay']),...over});
function fixture(t,limit=4){
 const dir=mkdtempSync(join(tmpdir(),'rv-coord-catchup-')),file=join(dir,'db.sqlite'),dbs=[];
 let abort=false;
 t.after(()=>{dbs.forEach(db=>db.close());rmSync(dir,{recursive:true,force:true});});
 const open=(resolve=x=>x)=>{
  const db=new DatabaseSync(file);dbs.push(db);db.exec('PRAGMA busy_timeout=5000');
  const sql={exec:(q,...a)=>q.startsWith('SELECT')?db.prepare(q).all(...a):(a.length?db.prepare(q).run(...a):db.exec(q),[])};
  const transactionSync=f=>{db.exec('BEGIN IMMEDIATE');try{const x=f();if(abort)throw Error('rollback');db.exec('COMMIT');return x}catch(e){db.exec('ROLLBACK');throw e}};
  const opts={sql,transactionSync,resolve,validatorKey:key,limit};
  const stream=makeCoordinatorCatchup({...opts,enabled:true}),journal=makeSqlJournal(opts);
  return {db,stream,journal,opts};
 };
 const h=open();
 function append(command,a=auth,profile){
  return h.journal.append({auth:a,expectedVersion:h.journal.projectAll(board).asOfVersion,at:100,command,profile});
 }
 function add(task){
  return append({type:'add',task,id:'event-'+task,capability:'research',allowedRegions:['us'],inputDigest:artifact,requires:[]});
 }
 return {...h,open,add,append,abort:v=>{abort=v}};
}
const apply=(i,a,r)=>receiveCoordinatorFrame(i,a.channel,r);
test('R01 two fully authorized coordinator views catch up independently after snapshot/listen gap and cold restart',t=>{
 const h=fixture(t),a=owner(),b=owner('colleague','tab-two');
 h.add('initial');
 const bootA=h.stream.bootstrap(a);let va=apply(null,bootA,bootA);
 h.add('between');
 const bootB=h.stream.bootstrap(b);let vb=apply(null,bootB,bootB);
 A.notEqual(bootA.channel,bootB.channel);
 A.throws(()=>h.stream.poll(b,bootA.cursor),{code:'invalid_cursor'});
 h.add('later');
 const cold=h.open();
 const fa=cold.stream.poll(a,va.cursor),fb=cold.stream.poll(b,vb.cursor);
 A.equal(fa.mode,'advanced');A.equal(fb.mode,'advanced');
 va=apply(va,bootA,fa);vb=apply(vb,bootB,fb);
 A.deepEqual(va.snapshot,vb.snapshot);A.equal(vb.snapshot.cards.length,3);
 A.deepEqual(cold.stream.poll(b,vb.cursor),{channel:bootB.channel,mode:'unchanged',cursor:vb.cursor});
 A.deepEqual(Object.keys(fa).sort(),['channel','cursor','mode','snapshot']);
});
test('R02 duplicate and out-of-order replies do not redraw or roll back a newer authorized view',t=>{
 const h=fixture(t),a=owner(),first=h.stream.bootstrap(a);
 A.equal(apply(null,first,first).snapshot.asOfVersion,0);
 h.add('old');const old=h.stream.poll(a,first.cursor);
 h.add('new');const fresh=h.stream.poll(a,first.cursor);
 let ui=apply(apply(null,first,first),first,fresh);
 A.equal(ui.snapshot.asOfVersion,2);A.equal(apply(ui,first,old),ui);A.equal(apply(ui,first,fresh),ui);
 A.equal(apply(null,first,fresh),null);
 A.equal(apply(ui,first,{...fresh,cursor:{...fresh.cursor,version:3}}),ui);
});
test('R03 bounded backlog coalesces and retained-history gap restores from canonical journal',t=>{
 const h=fixture(t,2),a=owner(),start=h.stream.bootstrap(a);
 for(const n of ['a1','a2','a3','a4'])h.add(n);
 const fast=h.stream.poll(a,start.cursor);A.equal(fast.mode,'coalesced');A.equal(fast.snapshot.asOfVersion,4);
 h.db.prepare('DELETE FROM lab_coord_outbox WHERE board=? AND v=?').run(board,1);
 const reset=h.open().stream.poll(a,start.cursor);
 A.equal(reset.mode,'reset');A.deepEqual(reset.snapshot,fast.snapshot);
 A.equal(reset.cursor.version,4);
 const again=h.stream.poll(a,reset.cursor);A.equal(again.mode,'unchanged');
 A.equal(h.db.prepare('SELECT COUNT(*) n FROM lab_coord_event').get().n,4);
 A.equal(h.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n,3);
});
test('R04 current explicit full-board grant, not just role or old token, required before reconnect',t=>{
 const h=fixture(t),a=owner(),boot=h.stream.bootstrap(a);
 for(const bad of [{active:false},{role:'worker'},{fullBoard:false},{rights:new Set(['pa:board:read_global'])}]){
  A.throws(()=>h.stream.bootstrap({...a,...bad}),{code:'not_authorized'});
  A.throws(()=>h.stream.poll({...a,...bad},boot.cursor),{code:'not_authorized'});
 }
 for(const changes of [{board:'another'},{policyEpoch:'grant2'},{view:'another'}]){
  A.throws(()=>h.stream.poll({...a,...changes},boot.cursor),{code:'invalid_cursor'});
  const current=h.stream.bootstrap({...a,...changes});
  A.notEqual(current.channel,boot.channel);A.equal(apply(null,current,boot),null);
 }
 A.throws(()=>h.stream.poll(a,{...boot.cursor,version:1}),{code:'invalid_cursor'});
 A.throws(()=>makeCoordinatorCatchup(h.opts),{code:'catchup_disabled'});
});
test('R05 replaying a begin invalidation cannot create another permit or write, and rollback stays invisible',t=>{
 const h=fixture(t),a=owner();h.add('job');
 const profile={worker:'helper',provider:'fixture',lane:'local',capabilities:['research'],dataRegions:['us'],authorized:true,ready:true};
 const worker={scope:board,role:'worker',subject:'helper'};
 h.append({type:'claim',id:'claim',task:'job',worker:'helper',leaseMs:1000},worker,profile);
 const start=h.stream.bootstrap(a);
 h.abort(true);A.throws(()=>h.add('aborted'),/rollback/);h.abort(false);
 A.equal(h.stream.poll(a,start.cursor).mode,'unchanged');
 const one=h.append({type:'begin',id:'begin',task:'job',fence:1},worker,profile);A(one.permit);
 const next=h.stream.poll(a,start.cursor),dup=h.open().stream.poll(a,start.cursor);
 A.deepEqual(next,dup);
 A.equal(next.snapshot.cards[0].state,'submitting');
 A(!JSON.stringify(next).includes('permit'));
 const terminal=h.journal.projectAll(board);
 A.equal(terminal.asOfVersion,3);
 A.equal(h.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n,3);
});

test('R06 offline board shows two coordinator views converging without repeating dispatch',t=>{
 const h=fixture(t,2),a=owner(),b=owner('peer','second-window'),frames=[];
 const job='public-source',peer='editor-note',merge='merge';
 const worker={scope:board,role:'worker',subject:'helper'};
 const profile={worker:'helper',provider:'fixture',lane:'lab.public',capabilities:['research'],dataRegions:['us'],authorized:true,ready:true};
 const submit=(type,extra={})=>h.append({type,task:job,id:'job-'+type,fence:1,...extra},worker,profile);
 const stage=(task,requires)=>h.append({type:'add',task,id:'new-'+task,capability:'research',allowedRegions:['us'],inputDigest:artifact,requires});
 stage(job,[]);stage(peer,[]);stage(merge,[job]);
 h.append({type:'claim',id:'job-claim',task:job,worker:'helper',leaseMs:1000},worker,profile);
 const a0=h.stream.bootstrap(a),b0=h.open().stream.bootstrap(b);
 let va=apply(null,a0,a0),vb=apply(null,b0,b0),permits=0;
 const frame=(label,viewA,viewB)=>{
   const snap=va.snapshot;
   // Fixture render output only: no cursors, channels or permit material.
   frames.push({schema:snap.schema,scope:snap.scope,asOfVersion:snap.asOfVersion,
     cards:snap.cards.map(c=>({task:c.task,state:c.state,worker:c.worker,taskVersion:c.taskVersion,
      dependencies:c.dependencies.map(d=>({task:d.task,state:d.state}))})),
     label,sync:{a:{version:snap.asOfVersion,state:viewA},b:{version:vb.snapshot.asOfVersion,state:viewB},permits}});
 };
 frame('两个调度窗口都已看到任务被领走。','已同步','已同步');
 const begun=submit('begin');A(begun.permit);permits++;
 const old=h.stream.poll(a,va.cursor);
 const sb=h.stream.poll(b,vb.cursor);vb=apply(vb,b0,sb);
 A.equal(vb.snapshot.asOfVersion,5);A.equal(va.snapshot.asOfVersion,4);
 frame('窗口 A 断线，仍显示已领取。窗口 B 已看到首次派送。','已断线','已同步');
 submit('acknowledged',{receipt:'original-run'});
 submit('reported',{receipt:'original-run',artifact});
 h.append({type:'accept',id:'job-accept',task:job,fence:1,artifact});
 const accepted=h.stream.poll(b,vb.cursor);A.equal(accepted.mode,'coalesced');
 vb=apply(vb,b0,accepted);A.equal(vb.snapshot.cards.find(c=>c.task===merge).state,'ready');
 frame('窗口 B 已验收原任务，合稿解锁。离线的窗口 A 还停在旧进度。','等待重连','已验收');
 h.db.prepare('DELETE FROM lab_coord_outbox WHERE board=? AND v=?').run(board,5);
 const cold=h.open();
 const reset=cold.stream.poll(a,va.cursor);A.equal(reset.mode,'reset');va=apply(va,a0,reset);
 A.deepEqual(va.snapshot,vb.snapshot);
 frame('A 重连时发现通知有缺口，于是读取最新整板。合稿已在两个窗口解锁。','已恢复','已同步');
 A.equal(apply(va,a0,old),va);A.equal(apply(va,a0,reset),va);
 frame('旧派送响应和重复更新迟到。两个窗口继续显示已验收的版本。','忽略迟到响应','已同步');
 const e=h.db.prepare('SELECT COUNT(*) n FROM lab_coord_event').get().n;
 A.equal(cold.stream.poll(a,va.cursor).mode,'unchanged');
 A.equal(e,8);A.equal(permits,1);
 A(!/cursor|channel|original-run|inputDigest|sv1-|providerRequestId/.test(JSON.stringify(frames)));
 if(process.env.RIVULE_COORDINATOR_REPLAY==='1')console.log('RIVULE_COORDINATOR_REPLAY:'+JSON.stringify(frames));
});


test('R07 projection release rechecks the current full grant for each response mode',t=>{
 const h=fixture(t),a=owner();
 const initial=h.stream.bootstrap(a);
 for(const [label,issue] of [
  ['bootstrap',v=>v.bootstrap(a)],['unchanged',v=>v.poll(a,initial.cursor)],
 ]){
  for(const [change,code] of [[{active:false},'not_authorized'],[{policyEpoch:'next'},'grant_changed']]){
   let n=0;const g=h.open(req=>{n++;return n===2?{...req,...change}:req;});
   A.throws(()=>issue(g.stream),{code},label);A.equal(n,2);
  }
 }
 h.add('fresh');
 let n=0;const g=h.open(req=>{n++;return n===2?{...req,active:false}:req;});
 A.throws(()=>g.stream.poll(a,initial.cursor),{code:'not_authorized'});
 A.equal(h.stream.poll(a,initial.cursor).snapshot.cards.length,1);
});

test('R08 offline revoked view hides cards, ignores old replies and rejoins independently',t=>{
 const h=fixture(t,2),a=owner(),b=owner('peer','second-window'),frames=[];
 const job='public-source',peer='editor-note',merge='merge';
 const worker={scope:board,role:'worker',subject:'helper'};
 const profile={worker:'helper',provider:'fixture',lane:'lab.public',capabilities:['research'],dataRegions:['us'],authorized:true,ready:true};
 const act=(type,task,extra={})=>h.append({type,id:task+'-'+type,task,...extra},worker,profile);
 h.add(job);h.add(peer);
 h.append({type:'add',id:'new-merge',task:merge,capability:'research',allowedRegions:['us'],inputDigest:artifact,requires:[job,peer]});
 act('claim',job,{worker:'helper',leaseMs:1000});
 A(act('begin',job,{fence:1}).permit);
 act('acknowledged',job,{fence:1,receipt:'initial-run'});
 const va=makeCoordinatorViewSession(),vb=makeCoordinatorViewSession();
 const a0=va.start(),b0=vb.start();
 A(va.receive(a0,h.stream.bootstrap(a)));A(vb.receive(b0,h.stream.bootstrap(b)));
 const staleCursor=va.cursor();
 const frame=(label,displayA,displayB)=>{
  const sa=va.current(),sb=vb.current(),snap=sa.board??sb.board;
  const v=(s,display)=>({state:display,version:s.board?.asOfVersion??null});
  frames.push({schema:snap.schema,scope:snap.scope,asOfVersion:sa.board?.asOfVersion??null,
   cards:sa.board?snap.cards.map(c=>({task:c.task,state:c.state,worker:c.worker,taskVersion:c.taskVersion,
    dependencies:c.dependencies.map(d=>({task:d.task,state:d.state}))})):[],
   label,access:{a:v(sa,displayA),b:v(sb,displayB),independentAccepted:sb.board.cards.find(x=>x.task===peer).state==='accepted'}});
 };
 frame('两窗都能看任务。A 的一条旧请求尚在路上。','已授权','已授权');
 act('reported',job,{fence:1,receipt:'initial-run',artifact});
 const late=h.stream.poll(a,staleCursor);
 A.throws(()=>h.stream.poll({...a,active:false},staleCursor),{code:'not_authorized'});
 A(va.receive(a0,{error:'not_authorized'}));
 A.deepEqual(va.current(),{phase:'revoked',board:null});A.equal(va.pollTicket(),null);A.equal(va.cursor(),null);
 A(!va.receive(a0,late));
 frame('A 收到撤权，立即清空卡片。随后抵达的旧结果不会重新显示。','访问已撤销','仍可访问');
 act('claim',peer,{worker:'helper',leaseMs:1000});
 A(act('begin',peer,{fence:1}).permit);
 act('acknowledged',peer,{fence:1,receipt:'peer-run'});
 act('reported',peer,{fence:1,receipt:'peer-run',artifact});
 h.append({type:'accept',id:'accept-peer',task:peer,fence:1,artifact});
 A(vb.receive(b0,h.open().stream.poll(b,vb.cursor())));
 A.equal(vb.current().board.cards.find(x=>x.task===merge).state,'blocked');
 frame('B 验收独立任务。A 仍看不到卡片；原任务未验收，合稿保持锁定。','仍未授权','独立任务已验收');
 const a1=va.start(),newA={...a,policyEpoch:'grant2'};
 A.throws(()=>h.stream.poll(newA,staleCursor),{code:'invalid_cursor'});
 A(!va.receive(a0,h.stream.bootstrap(a)));A(!va.receive(a1,late));
 frame('A 重新获权，先等新会话读入当前记录，不沿用旧游标。','等待新会话','已同步');
 A(va.receive(a1,h.open().stream.bootstrap(newA)));
 A(!va.receive(a0,{error:'not_authorized'}));A(!va.receive(a0,late));
 A.deepEqual(va.current().board,vb.current().board);
 frame('新会话读到和 B 一致的任务状态。原任务仍待验收，没有重发。','新授权 · 已同步','已同步');
 A.equal(h.db.prepare("SELECT COUNT(*) n FROM lab_coord_outbox WHERE phase='begin'").get().n,2);
 A(frames.slice(1,4).every(f=>f.cards.length===0));
 A(!/cursor|channel|initial-run|peer-run|inputDigest|sv1-|providerRequestId/.test(JSON.stringify(frames)));
 if(process.env.RIVULE_ACCESS_REPLAY==='1')console.log('RIVULE_ACCESS_REPLAY:'+JSON.stringify(frames));
});


test('R09 owner-lock clears the view before network returns and isolates a fresh lifecycle',t=>{
 const h=fixture(t),a=owner(),v=makeCoordinatorViewSession(),old=v.start();
 h.add('draft');A(v.receive(old,h.stream.bootstrap(a)));
 const copy=v.current();copy.board.cards.length=0;A.equal(v.current().board.cards.length,1);
 h.add('next');const delayed=h.stream.poll(a,v.cursor());
 v.revoke();
 A(!v.receive(old,delayed));A(!v.receive(old,h.stream.bootstrap(a)));A.equal(v.cursor(),null);
 const next=v.start(),current=h.stream.bootstrap({...a,policyEpoch:'grant2'});
 A(!v.receive(old,current));A(v.receive(next,current));
 A(!v.receive(old,{error:'invalid_cursor'}));A.equal(v.current().board.cards.length,2);
});

const reviewOwner=(subject='primary',view='tab-one',over={})=>owner(subject,view,{
 rights:new Set(['coordinator:board:replay','coordinator:board:review-queue']),...over
});
function reviewBoard(h){
 const profile=worker=>({worker,provider:worker==='third'?'cue':'local-fixture',lane:'fixture',capabilities:['research'],dataRegions:['us'],authorized:true,ready:true});
 const stage=(task,requires)=>h.append({type:'add',task,id:'new-'+task,capability:'research',allowedRegions:['us'],inputDigest:artifact,requires});
 for(const id of ['independent','source','unknown','in-progress'])stage(id,[]);
 stage('merge',['source','unknown']);stage('digest',['source']);
 const work=(t,w,kind,fields={})=>h.append({type:kind,task:t,id:t+'-'+kind,...fields},{scope:board,role:'worker',subject:w},profile(w));
 const report=(t,w)=>{
  work(t,w,'claim',{worker:w,leaseMs:1000});work(t,w,'begin',{fence:1});
  work(t,w,'acknowledged',{fence:1,receipt:'receipt-'+t});
  return work(t,w,'reported',{fence:1,receipt:'receipt-'+t,artifact}).version;
 };
 const unknown=()=>{
  work('unknown','third','claim',{worker:'third',leaseMs:1000});work('unknown','third','begin',{fence:1});
  work('unknown','third','uncertain',{fence:1});
 };
 const accept=t=>h.append({type:'accept',id:t+'-accept',task:t,fence:1,artifact}).version;
 return {report,unknown,accept};
}
test('R11 review queue ranks only submitted tasks by direct dependencies and keeps unknown delivery separate',t=>{
 const h=fixture(t),x=reviewBoard(h),ind=x.report('independent','helper-a'),source=x.report('source','helper-b');
 x.unknown();const live=h.stream.reviewQueue(reviewOwner()),durable=h.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n;
 A.deepEqual(live.pending,[{task:'source',reportedAtVersion:source,waitingDirectTasks:2},{task:'independent',reportedAtVersion:ind,waitingDirectTasks:0}]);
 A.deepEqual(live.counts,{reported:2,deliveryUnknown:1});
 A.equal(h.journal.projectAll(board).cards.find(c=>c.task==='merge').state,'blocked');
 A(!new RegExp(artifact+'|helper-|receipt-|inputDigest|fence|permit|policyEpoch|cursor').test(JSON.stringify(live)));
 A.deepEqual(h.open().stream.reviewQueue(reviewOwner('peer','tab-two')),live);
 A.equal(h.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n,durable);
 x.accept('source');
 const next=h.open().stream.reviewQueue(reviewOwner());
 A.deepEqual(next.pending,[{task:'independent',reportedAtVersion:ind,waitingDirectTasks:0}]);
 A.equal(next.counts.deliveryUnknown,1);
 A.equal(h.journal.projectAll(board).cards.find(c=>c.task==='merge').state,'blocked');
 A.equal(h.journal.projectAll(board).cards.find(c=>c.task==='digest').state,'ready');
});
test('R12 review queue fails closed on revoke or binding change and cold reopen has no implied grant',t=>{
 const h=fixture(t),x=reviewBoard(h),a=reviewOwner(),b=reviewOwner('peer','tab-two');
 x.report('source','helper-b');
 for(const denied of [owner(),reviewOwner('worker','worker-ui',{role:'worker'}),reviewOwner('primary','tab-one',{active:false}),reviewOwner('primary','tab-one',{fullBoard:false})]){
  A.throws(()=>h.stream.reviewQueue(denied),{code:'not_authorized'});
  A.throws(()=>h.open().stream.reviewQueue(denied),{code:'not_authorized'});
 }
 for(const [changed,code] of [[owner(),'not_authorized'],[reviewOwner('primary','tab-one',{policyEpoch:'different'}),'grant_changed']]){
  let reads=0;
  const tab=h.open(()=>++reads===1?a:changed);
  A.throws(()=>tab.stream.reviewQueue('one'),{code});A.equal(reads,2);
 }
 A.equal(h.open().stream.reviewQueue(b).pending[0].task,'source');
 A.equal(h.open().stream.reviewQueue(a).pending[0].task,'source');
 A.equal(h.journal.projectAll(board).cards.find(c=>c.task==='source').state,'reported');
});
test('R13 review queue offline replay is scoped to the active coordinator and never accepts a delivery',t=>{
 const h=fixture(t),x=reviewBoard(h),frames=[],a=reviewOwner(),b=reviewOwner('peer','tab-two');
 const mark=(phase,who)=>{
  const start=h.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n;
  let current=null;
  try{current=h.open().stream.reviewQueue(who);}catch(err){A.equal(err.code,'not_authorized');}
  A.equal(h.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n,start);
  if(!current){frames.push({phase,queue:null});return;}
  const briefing=h.journal.projectAll(board).cards.find(item=>item.task==='digest').state;
  const merge=h.journal.projectAll(board).cards.find(item=>item.task==='merge').state;
  frames.push({phase,queue:{pending:current.pending.map(({task,waitingDirectTasks})=>({task,waitingDirectTasks})),
   deliveryUnknown:current.counts.deliveryUnknown,briefing,merge}});
 };
 x.report('independent','helper-a');x.report('source','helper-b');x.unknown();
 mark('priority',a);mark('revoked',owner());mark('peer',b);x.accept('source');mark('accepted',b);
 A.deepEqual(frames.map(frame=>[frame.phase,frame.queue?.pending.length??null,frame.queue?.deliveryUnknown??null]),
  [['priority',2,1],['revoked',null,null],['peer',2,1],['accepted',1,1]]);
 A.equal(frames.at(-1).queue.briefing,'ready');A.equal(frames.at(-1).queue.merge,'blocked');
 A(!/helper-|receipt-|inputDigest|fence|permit|policyEpoch|cursor/.test(JSON.stringify(frames)));
 if(process.env.RIVULE_REVIEW_QUEUE_REPLAY==='1')console.log('RIVULE_REVIEW_QUEUE_REPLAY:'+JSON.stringify(frames));
});

const traceOwner=(over={})=>owner('primary','tab-one',{
 rights:new Set(['coordinator:board:replay','coordinator:board:dependency-trace']),...over
});
const tracePair=(h,task,requires)=>h.append({
 type:'add',task,id:'new-'+task,capability:'research',allowedRegions:['us'],inputDigest:artifact,requires
});
test('R14 deliverable dependency trace deduplicates shared blockers and distinguishes approval from unknown delivery',t=>{
 const h=fixture(t),x=reviewBoard(h);
 tracePair(h,'publish',['merge','digest']);tracePair(h,'alternate',['digest']);
 x.report('independent','helper-a');x.report('source','helper-b');x.unknown();
 const rows=()=>h.db.prepare('SELECT v, phase FROM lab_coord_outbox ORDER BY v').all();
 const snapshot=rows(),trace=h.open().stream.inspectDeliverable(traceOwner(),'publish');
 A.deepEqual(trace.target,{task:'publish',state:'blocked'});
 A.deepEqual(trace.waiting,['digest','merge','publish']);
 A.deepEqual(trace.frontier,[{task:'source',next:'verify_artifact'},{task:'unknown',next:'reconcile_delivery'}]);
 A.deepEqual(snapshot,rows());
 A(!new RegExp(artifact+'|helper-|receipt-|inputDigest|fence|permit|policyEpoch|cursor|alternate|independent').test(JSON.stringify(trace)));
 x.accept('source');
 const live=h.open().stream.inspectDeliverable(traceOwner(),'publish');
 A.deepEqual(live.waiting,['merge','publish']);
 A.deepEqual(live.frontier,[{task:'digest',next:'ready_for_planning'},{task:'unknown',next:'reconcile_delivery'}]);
 const alt=h.stream.inspectDeliverable(traceOwner(),'alternate');
 A.deepEqual(alt.frontier,[{task:'digest',next:'ready_for_planning'}]);
 const frames=[trace,live,alt].map(({target,frontier,waiting})=>({target,frontier,waiting}));
 if(process.env.RIVULE_TRACE_REPLAY==='1')console.log('RIVULE_TRACE_REPLAY:'+JSON.stringify(frames));
 A.deepEqual(h.stream.inspectDeliverable(traceOwner(),'source').frontier,[]);
 A.equal(rows().filter(x=>x.phase==='begin').length,3);
});
test('R15 deliverable trace distinguishes a terminal blocker from available work; no operations without dedicated grant',t=>{
 const h=fixture(t);h.add('abandoned');h.add('available');
 tracePair(h,'objective',['abandoned','available']);
 h.append({type:'canceled',task:'abandoned',id:'stop-abandoned',fence:0});
 const expected=[{task:'abandoned',next:'replan_required'},{task:'available',next:'ready_for_planning'}];
 A.deepEqual(h.stream.inspectDeliverable(traceOwner(),'objective').frontier,expected);
 A.throws(()=>h.stream.inspectDeliverable(reviewOwner(),'objective'),{code:'not_authorized'});
 A.throws(()=>h.stream.reviewQueue(traceOwner()),{code:'not_authorized'});
 A.throws(()=>h.stream.inspectDeliverable(traceOwner({fullBoard:false}),'objective'),{code:'not_authorized'});
 A.throws(()=>h.stream.inspectDeliverable(traceOwner(),'other'),{code:'unknown_target'});
 A.throws(()=>h.stream.inspectDeliverable(traceOwner(),{task:'objective'}),{code:'invalid_target'});
 for(const [change,code] of [[{active:false},'not_authorized'],[{policyEpoch:'rotated'},'grant_changed']]){
  let n=0;const tab=h.open(()=>traceOwner(++n===1?{}:change));
  A.throws(()=>tab.stream.inspectDeliverable(null,'objective'),{code});
  A.equal(n,2);
 }
 A.deepEqual(h.open().stream.inspectDeliverable(traceOwner(),'objective').frontier,expected);
});
