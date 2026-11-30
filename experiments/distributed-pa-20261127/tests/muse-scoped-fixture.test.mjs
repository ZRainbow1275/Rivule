import test from 'node:test';
import A from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
import {makeMuseScopedFixture} from '../storage/muse-scoped-fixture.mjs';

const board='split-board',task='assigned-a',key=Buffer.alloc(32,111),artifact='a'.repeat(64);
const coordinator={scope:board,role:'coordinator',subject:'supervisor'};
const authorities=new Set(['pa:assignment:read','pa:assignment:claim','pa:assignment:report']);
function principal(subject='seat-a',options={}){
 const profile={provider:'muse-personal',worker:subject,lane:'lane-'+subject,ready:true,authorized:true,
  capabilities:['public-research'],dataRegions:['us']};
 return {board,subject,policyEpoch:'initial',taskIds:new Set([task]),rights:authorities,active:true,provider:'muse-personal',profile,...options};
}
function handles(file,resolve,failure=()=>false,at=()=>100,poolPolicy){
 const db=new DatabaseSync(file);db.exec('PRAGMA busy_timeout=5000');
 const sql={exec:(q,...a)=>q.startsWith('SELECT')?db.prepare(q).all(...a):(a.length?db.prepare(q).run(...a):db.exec(q),[])};
 const transactionSync=f=>{db.exec('BEGIN IMMEDIATE');try{const out=f();if(failure())throw Error('forced rollback');db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}};
 const opts={sql,transactionSync,resolve,clock:at,validatorKey:key,poolPolicy};
 let external;try{external=makeMuseScopedFixture({...opts,enabled:true});}catch(err){db.close();throw err;}
 const store=makeSqlJournal(opts);
 return {external,store,db,opts};
}
function env(t,pool){
 const dir=mkdtempSync(join(tmpdir(),'muse-scoped-')),file=join(dir,'db.sqlite'),instances=[];
 t.after(()=>{for(const x of instances)x.db.close();rmSync(dir,{recursive:true,force:true})});
 let state=principal(),abort=false,clock=100;
 const open=(resolver=()=>state,p=pool)=>{const h=handles(file,resolver,()=>abort,()=>clock,p);instances.push(h);return h};
 const w=open();function put(command,auth=coordinator,profile){
  const p=w.store.project({scope:board,selected:[],readable:[]});
  return w.store.append({auth,at:clock,expectedVersion:p.asOfVersion,command,profile});
 }
 const add=(t,requires=[],regions=['us'])=>put({type:'add',task:t,id:'add-'+t,inputDigest:artifact,capability:'public-research',allowedRegions:regions,requires});
 return {...w,open,put,add,file,set:v=>{state=v},abort:v=>{abort=v},at:v=>{clock=v}};
}
const list=h=>h.external.list({});
const row=h=>list(h).cards.find(c=>c.task===task);
const claim=(h,event='take')=>({task,eventId:event,validator:row(h).validator});
function ack(h){
 const p=principal(),a={scope:board,subject:p.subject,role:'worker'};
 const b=h.put({type:'begin',id:'host-begin',task,fence:1},a,p.profile);
 A(b.permit);
 h.put({type:'acknowledged',id:'host-ack',task,fence:1,receipt:'exact-work'},a);
}
if(!isMainThread){
 const who=workerData.who,h=handles(workerData.file,()=>workerData.principal??principal(who),undefined,undefined,workerData.pool),sync=new Int32Array(workerData.barrier);
 parentPort.postMessage({ready:true});
 Atomics.wait(sync,0,0,7000);
 try{parentPort.postMessage(h.external.claim({},workerData.input));}
 catch(e){parentPort.postMessage({error:e.code??e.message});}
 finally{h.db.close();}
}else{
 test('M01 unrelated traffic leaves list byte-identical and scoped claim still valid; no public revision or permit',t=>{
  const h=env(t);h.add(task);const before=list(h),i=claim(h);
  h.add('other-private'); A.deepEqual(list(h),before);
  A.deepEqual(h.external.claim({},i),{state:'leased'});
  A.deepEqual(h.open().external.claim({},i),{state:'already_observed'});
  A.equal(h.db.prepare('SELECT COUNT(*) AS n FROM lab_coord_event').get().n,3);
  A.throws(()=>h.external.claim({},{...i,validator:row(h).validator}),{code:'assignment_conflict'});
  A(!JSON.stringify(list(h)).includes('other-private'));A(!('asOfVersion'in list(h)));
 });
 test('M02 simultaneous same-task claims from two authorized seats grant exactly one lease',async t=>{
  const h=env(t);h.add(task);
  const b=h.open(()=>principal('seat-b')),barrier=new SharedArrayBuffer(4),sync=new Int32Array(barrier),workers=[],ready=[],done=[];
  for(const [who,input] of [['seat-a',claim(h)],['seat-b',claim(b)]]){
   const w=new Worker(new URL(import.meta.url),{workerData:{who,input,barrier,file:h.file}});workers.push(w);
   ready.push(new Promise((yes,no)=>{w.once('message',m=>m.ready?yes():no(Error(JSON.stringify(m))));w.once('error',no)}));
   done.push(new Promise((yes,no)=>{w.on('message',m=>{if(!m.ready)yes(m)});w.once('error',no)}));
  }
  try{
   await Promise.all(ready);Atomics.store(sync,0,1);Atomics.notify(sync,0);
   const rs=await Promise.all(done);
   A.equal(rs.filter(r=>r.state==='leased').length,1);A.equal(rs.filter(r=>r.error==='assignment_conflict').length,1);
   A.equal(h.db.prepare('SELECT COUNT(*) AS n FROM lab_muse_lease').get().n,1);
  }finally{await Promise.all(workers.map(w=>w.terminate()));}
 });
 test('M03 authorized exact report uses committed receipt; repeats and changes cannot resubmit',t=>{
  const h=env(t);h.add(task);h.external.claim({},claim(h));ack(h);
  const r={task,eventId:'result-a',validator:row(h).validator,fence:1,receipt:'exact-work',artifact};
  A.throws(()=>h.external.report({},{...r,receipt:'not-ours'}),{code:'assignment_conflict'});
  h.add('private-event');
  A.deepEqual(h.external.report({},r),{state:'awaiting_coordinator_review'});
  A.deepEqual(h.open().external.report({},r),{state:'already_observed'});
  A.throws(()=>h.external.report({},{...r,artifact:'b'.repeat(64)}),{code:'assignment_conflict'});
  A.equal(row(h).state,'reported');
 });
 test('M04 revocation and re-enrollment deny old preconditions, results and exact replay',t=>{
  const h=env(t);h.add(task);const i=claim(h);h.external.claim({},i);ack(h);
  const r={task,eventId:'result-a',validator:row(h).validator,fence:1,receipt:'exact-work',artifact};const cold=h.open();
  h.set(principal('seat-a',{active:false}));
  A.throws(()=>list(cold),{code:'not_authorized'});
  A.throws(()=>cold.external.claim({},i),{code:'not_authorized'});
  A.throws(()=>cold.external.report({},r),{code:'not_authorized'});
  h.set(principal('seat-a',{policyEpoch:'new'}));
  A.throws(()=>cold.external.claim({},i),{code:'assignment_conflict'});
  A.throws(()=>cold.external.report({},r),{code:'assignment_conflict'});
  A.throws(()=>cold.external.report({},{...r,validator:row(cold).validator}),{code:'assignment_conflict'});
 });
 test('M05 transaction abort rolls back both lease decision and intent; one retry can commit',t=>{
  const h=env(t);h.add(task);const before=list(h),i=claim(h);
  h.abort(true);A.throws(()=>h.external.claim({},i),/rollback/);h.abort(false);
  const fresh=h.open();A.deepEqual(list(fresh),before);
  A.equal(h.db.prepare('SELECT COUNT(*) AS n FROM lab_muse_intent').get().n,0);
  A.deepEqual(fresh.external.claim({},i),{state:'leased'});
 });
 test('M06 hidden prerequisite alters visible readiness, without naming it; disabled mode has no side-effects',t=>{
  const h=env(t);A.throws(()=>makeMuseScopedFixture(h.opts),{code:'offline_bridge_disabled'});
  h.add('private-prerequisite');h.add(task,['private-prerequisite']);const blocked=claim(h);
  A.equal(row(h).state,'blocked');A(!JSON.stringify(list(h)).includes('private-prerequisite'));
  A.throws(()=>h.external.claim({},blocked),{code:'assignment_conflict'});
  const w={scope:board,subject:'anon',role:'worker'},profile={worker:w.subject,lane:'other-lane',provider:'fixture-peer',dataRegions:['us'],capabilities:['public-research'],ready:true,authorized:true};
  h.put({type:'claim',id:'peer-lease',task:'private-prerequisite',worker:w.subject,leaseMs:1000},w,profile);
  h.put({type:'begin',id:'peer-begin',task:'private-prerequisite',fence:1},w,profile);
  h.put({type:'acknowledged',id:'peer-ack',task:'private-prerequisite',fence:1,receipt:'peer-r'},w);
  h.put({type:'reported',id:'peer-report',task:'private-prerequisite',fence:1,receipt:'peer-r',artifact},w);
  h.put({type:'accept',id:'peer-accept',task:'private-prerequisite',fence:1,artifact});
  A.equal(row(h).state,'ready');A.throws(()=>h.external.claim({},blocked),{code:'assignment_conflict'});
  A.deepEqual(h.external.claim({},claim(h)),{state:'leased'});
 });

 const pool=(total=2,alimit=1,blimit=2)=>({board,total,seats:[{subject:'seat-a',limit:alimit,regions:['us']},{subject:'seat-b',limit:blimit,regions:['eu-eea']}]});
 function seat(name,taskIds,options={}){
  const p=principal(name),profile={...p.profile,dataRegions:[name==='seat-a'?'us':'eu-eea'],...(options.profile??{})};
  return {...p,taskIds:new Set(taskIds),...options,profile};
 }
 const intent=(h,t,tag='take')=>({task:t,eventId:tag,validator:list(h).cards.find(c=>c.task===t).validator});
 function settle(h,seatHandle,p,job){
  const who={scope:board,role:'worker',subject:p.subject};
  A(h.put({type:'begin',id:'begin-'+job,task:job,fence:1},who,p.profile).permit);
  h.put({type:'acknowledged',id:'ack-'+job,task:job,fence:1,receipt:'work-'+job},who);
  A.deepEqual(seatHandle.external.report({},{
   ...intent(seatHandle,job,'report-'+job),fence:1,receipt:'work-'+job,artifact
  }),{state:'awaiting_coordinator_review'});
  h.put({type:'accept',id:'accept-'+job,task:job,fence:1,artifact});
 }
 const used=h=>h.db.prepare('SELECT COUNT(*) AS n FROM lab_muse_pool_slot').get().n;
 const version=h=>h.store.project({scope:board,selected:[],readable:[]}).asOfVersion;
 test('M07 Muse pool durable replay: region, seat limit, revocation and shared non-failover',t=>{
  const second='second-a',peer='peer-b',extra='extra-b',wrong='region-negative';
  const h=env(t,pool()),a=seat('seat-a',[task,second,wrong]),b=seat('seat-b',[peer,extra]);
  h.set(a);h.add(task);h.add(second);h.add(peer,[],['eu-eea']);h.add(extra,[],['eu-eea']);h.add(wrong,[],['eu-eea']);
  const q=h.open(()=>b),before=intent(h,task),frames=[];
  A.deepEqual(h.external.claim({},before),{state:'leased'});
  frames.push({phase:'first_seat',slots:used(h),other:'ready'});
  A.deepEqual(h.open().external.claim({},before),{state:'already_observed'});
  settle(h,h,a,task);
  const v=version(h);
  A.throws(()=>h.external.claim({},intent(h,wrong,'wrong-region')),{code:'assignment_conflict'});
  frames.push({phase:'region_denied',slots:used(h),other:'ready'});
  A.throws(()=>h.external.claim({},intent(h,second,'next-a')),{code:'pool_holding'});
  A.equal(version(h),v);A.equal(used(h),1);
  frames.push({phase:'seat_limit',slots:used(h),other:'ready'});
  h.set({...a,active:false});A.throws(()=>h.external.claim({},before),{code:'not_authorized'});
  A.deepEqual(q.external.claim({},intent(q,peer,'own-work')),{state:'leased'});
  frames.push({phase:'peer_claimed',slots:used(h),other:'leased'});
  settle(h,q,b,peer);
  const fresh=h.open(()=>b),end=version(h);
  A.throws(()=>fresh.external.claim({},intent(fresh,extra,'peer-extra')),{code:'pool_holding'});
  A.equal(version(h),end);A.equal(used(h),2);
  A.equal(h.db.prepare('SELECT COUNT(*) AS n FROM lab_muse_intent').get().n,4);
  frames.push({phase:'shared_limit',slots:used(h),other:'accepted'});
  if(process.env.RIVULE_MUSE_POOL_REPLAY==='1')console.log('RIVULE_MUSE_POOL_REPLAY:'+JSON.stringify(frames));
 });
 test('M08 Muse pool: a rollback cannot spend, re-enrollment cannot refill, and policy cannot be removed',t=>{
  const h=env(t,pool()),a=seat('seat-a',[task,'second-a']);h.set(a);h.add(task);h.add('second-a');
  const i=intent(h,task);
  h.abort(true);A.throws(()=>h.external.claim({},i),/rollback/);h.abort(false);
  A.equal(used(h),0);A.equal(h.db.prepare('SELECT COUNT(*) AS n FROM lab_muse_lease').get().n,0);
  A.deepEqual(h.open().external.claim({},i),{state:'leased'});
  const unchecked=handles(h.file,()=>a);
  try{A.throws(()=>unchecked.external.list({}),{code:'offline_pool_required'});}finally{unchecked.db.close();}
  A.throws(()=>h.open(()=>a,pool(3)),{code:'pool_policy_changed'});
  settle(h,h,a,task);
  h.set({...a,policyEpoch:'new'});
  A.throws(()=>h.external.claim({},intent(h,'second-a','fresh-epoch')),{code:'pool_holding'});
  h.set(seat('seat-a',[task],{profile:{dataRegions:['us','eu-eea']}}));
  A.throws(()=>h.external.list({}),{code:'not_authorized'});
  A.equal(used(h),1);
 });
 test('M09 Muse pool: two independent seats racing one shared slot grant exactly one distinct-task lease',async t=>{
  const spec=pool(1,1,1),h=env(t,spec),a=seat('seat-a',[task]),b=seat('seat-b',['peer-b']);h.set(a);
  h.add(task);h.add('peer-b',[],['eu-eea']);
  const q=h.open(()=>b),barrier=new SharedArrayBuffer(4),sync=new Int32Array(barrier),workers=[],ready=[],done=[];
  for(const [p,input] of [[a,intent(h,task)],[b,intent(q,'peer-b')]]){
   const w=new Worker(new URL(import.meta.url),{workerData:{principal:p,input,barrier,pool:spec,file:h.file}});workers.push(w);
   ready.push(new Promise((yes,no)=>{w.once('message',m=>m.ready?yes():no(Error(JSON.stringify(m))));w.once('error',no)}));
   done.push(new Promise((yes,no)=>{w.on('message',m=>{if(!m.ready)yes(m)});w.once('error',no)}));
  }
  try{
   await Promise.all(ready);Atomics.store(sync,0,1);Atomics.notify(sync,0);
   const rs=await Promise.all(done);
   A.equal(rs.filter(r=>r.state==='leased').length,1);A.equal(rs.filter(r=>r.error==='pool_holding').length,1);
   A.equal(used(h),1);A.equal(version(h),3);
  }finally{await Promise.all(workers.map(w=>w.terminate()));}
 });
 test('M10 a new pool cannot enroll on top of earlier unmetered fixture leases',t=>{
  const h=env(t);h.add(task);h.external.claim({},claim(h));
  A.throws(()=>h.open(undefined,pool()),{code:'pool_requires_fresh_admission'});
  A.equal(version(h),2);
 });
}
