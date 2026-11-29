import test from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeSqlJournal} from '../storage/sql-journal.mjs';

const scope='boundary-fixture',name='prepared',alias='selected',other='parallel';
const lead={scope,subject:'lead',role:'coordinator'};
const inputDigest='1'.repeat(64);
const slot=n=>({scope,task:n,alias,fence:1});
const base=n=>({auth:lead,alias,readable:[n],budgetReviewed:true,canCloseMock:true,canRecordMockReceipt:true,authorityEpoch:'auth-1',budgetEpoch:'budget-1',inputDigest,
 profile:{worker:'worker-'+n,provider:'mock-local',lane:'lane-'+n,authorized:true,ready:true,dataRegions:['cn-mainland'],capabilities:['text']}});
function setup({withMerge=false,withResult=false,onResolve}={}){
 const dir=mkdtempSync(join(tmpdir(),'rivule-mock-boundary-')),file=join(dir,'synthetic.sqlite');
 const connections=[];let now=10, fault=null, resultReads=0;
 function host(outcome){
  const db=new DatabaseSync(file);connections.push(db);
  let close=false;
  const facade=makeSqlJournal({
   sql:{exec(q,...args){
    if(q===fault?.sql&&!fault.after)throw Error('fixture SQL interrupt');
    const result=q.startsWith('SELECT')?db.prepare(q).all(...args):(db.prepare(q).run(...args),[]);
    if(q===fault?.sql&&fault.after)throw Error('fixture SQL interrupt');
    return result;
   }},
   transactionSync(fn){
    db.exec('BEGIN IMMEDIATE');try{const x=fn();db.exec('COMMIT');return x;}
    catch(e){db.exec('ROLLBACK');throw e;}
   },
   reviewedDispatch:{validatorKey:Buffer.alloc(32,79),
    resolve(request,{task,phase}){
     A(db.isTransaction);
     if(request!=='host'&&request!=='viewer')return null;
     const row=db.prepare('SELECT body FROM fixture_policy WHERE task=?').get(task);
     const a=row&&JSON.parse(row.body);
     if(a&&request==='viewer')a.auth.subject='alternate';
     return onResolve?onResolve(a,{request,task,phase}):a;
    },
    ...(withResult?{resolveMockResult(request,{task}){
     A(db.isTransaction);resultReads++;
     const x=db.prepare('SELECT fields,body FROM fixture_local_artifact WHERE task=?').get(task);
     return x?{...JSON.parse(x.fields),bytes:x.body}:null;
    }}:{}),
    ...(outcome===null?{}:{mockEgress:{clock:()=>{A(db.isTransaction);return now;},outcome}})
   }
  });
  return {db,j:facade,close(){if(!close){close=true;db.close();connections.splice(connections.indexOf(db),1);}}};
 }
 const one=host('accepted'),two=host('accepted');one.j.prepare();
 one.db.exec('CREATE TABLE fixture_policy(task TEXT PRIMARY KEY,body TEXT)');
 if(withResult)one.db.exec('CREATE TABLE fixture_local_artifact(task TEXT PRIMARY KEY, fields TEXT, body BLOB)');
 for(const n of [name,other]){
  one.db.prepare('INSERT INTO fixture_policy VALUES (?,?)').run(n,JSON.stringify(base(n)));
  const version=n===name?0:1;
  one.j.append({auth:lead,at:version+1,expectedVersion:version,command:{id:'add-'+n,type:'add',task:n,inputDigest,allowedRegions:['cn-mainland'],capability:'text',requires:[]}});
 }
 if(withMerge)one.j.append({auth:lead,at:3,expectedVersion:2,command:{id:'add-merge',type:'add',task:'merge',inputDigest,allowedRegions:['cn-mainland'],capability:'text',requires:[name,other]}});
 const policy=(n,patch)=>one.db.prepare('UPDATE fixture_policy SET body=? WHERE task=?').run(JSON.stringify({...base(n),...patch}),n);
 const claim=(n,v,opt={})=>{
  const a=slot(n),{selection}=one.j.inspectChoice('host',a);
  return two.j.claimChoice('host',{...a,selection,id:'claim-'+n,leaseMs:50,at:v+1,expectedVersion:v,...opt});
 };
 const begin=(n,v,j=two.j)=>j.beginChoice('host',{...slot(n),id:'begin-'+n,at:v+1,expectedVersion:v});
 const read=(n,j=two.j,opt={})=>j.inspectMockEgress('host',{...slot(n),...opt});
 const consume=(n,j=two.j,opt={})=>j.consumeMockEgress('host',{...slot(n),...opt});
 const closeAttempt=(n,expectedVersion,j=two.j,opt={})=>j.closeMockEgress('host',{...slot(n),id:'close-'+n,expectedVersion,...opt});
 const count=()=>one.db.prepare('SELECT COUNT(*) AS n FROM lab_coord_mock_egress').get().n;
 const visible=withMerge?[name,other,'merge']:[name,other];
 const project=()=>two.j.project({scope,selected:visible,readable:visible});
 const setArtifact=(n,fields,bytes)=>one.db.prepare('INSERT OR REPLACE INTO fixture_local_artifact VALUES (?,?,?)').run(n,JSON.stringify(fields),bytes);
 return {one,two,host,policy,claim,begin,read,consume,closeAttempt,count,project,setArtifact,resultReads:()=>resultReads,time:n=>{now=n;},
  fault:f=>{fault=f;},close(){for(const db of connections)db.close();rmSync(dir,{recursive:true,force:true});}};
}
const pending={state:'pending',receipt:null,simulation:true};
const unknown={state:'unknown',receipt:null,simulation:true};
const armSQL="INSERT INTO lab_coord_mock_egress (board,task,fence,reviewer,alias,begin_v,state,receipt) VALUES (?,?,?,?,?,?,'pending',NULL)";
const consumeSQL="UPDATE lab_coord_mock_egress SET state=?,receipt=? WHERE board=? AND task=? AND fence=? AND state='pending'";

test('after durable begin, current authority, budget, input, profile, exact regions and lease are checked again at mock egress',()=>{
 const f=setup();
 try{
  A(f.claim(name,2).committed);
  A.deepEqual(f.read(name),null);
  A.throws(()=>f.consume(name),{code:'mock_egress_not_armed'});
  const b=f.begin(name,3);
  A(b.committed);A.equal(b.permit,null);A.equal(b.simulation,'pending');
  A.deepEqual(f.read(name),pending);
  A(f.begin(name,3).duplicate);A.equal(f.count(),1);
  const profile=base(name).profile;
  for(const [values,code] of [
   [{budgetReviewed:false},'budget_unreviewed'],
   [{budgetEpoch:'budget-2'},'dispatch_review_changed'],
   [{authorityEpoch:'auth-2'},'dispatch_review_changed'],
   [{inputDigest:'a'.repeat(64)},'review_input_changed'],
   [{profile:{...profile,lane:'lane-other'}},'route_changed'],
   [{profile:{...profile,provider:'mock-different'}},'route_changed'],
   [{profile:{...profile,ready:false}},'worker_unavailable'],
   [{profile:{...profile,dataRegions:['cn-mainland','sg']}},'region_mismatch'],
   [{readable:[other]},'not_authorized']
  ]){
   f.policy(name,values);A.throws(()=>f.consume(name),{code});
   A.equal(f.project().asOfVersion,4);
   A.equal(f.count(),1);
  }
  f.policy(name,{authorityEpoch:'auth-2'});
  A.deepEqual(f.read(name),pending); // authorized history read doesn't confer dispatch rights
  A.throws(()=>f.two.j.inspectMockEgress('viewer',slot(name)),{code:'not_authorized'});
  A.throws(()=>f.two.j.consumeMockEgress('anonymous',slot(name)),{code:'not_authorized'});
  A(f.claim(other,4).committed);A(f.begin(other,5).committed);
  const k=f.consume(other);
  A(k.receipt&&k.state==='accepted'&&!k.duplicate&&k.simulation);
  A.deepEqual(f.read(name),pending);
  A.throws(()=>f.consume(name),{code:'dispatch_review_changed'});
  f.policy(name,{});f.time(53);
  A.throws(()=>f.consume(name),{code:'lease_expired'});
  A.equal(f.project().asOfVersion,6);
 }finally{f.close();}
});

test('a durable mock receipt survives loss of the response and is read back without a second attempt',()=>{
 const f=setup();
 try{
  f.claim(name,2);f.begin(name,3);
  const first=f.consume(name);
  A.equal(first.duplicate,false);A.equal(first.state,'accepted');
  f.two.close();
  f.policy(name,{budgetReviewed:false,budgetEpoch:'budget-2',authorityEpoch:'auth-2'});
  const reopened=f.host('unknown'); // changed adapter result cannot change a consumed attempt
  const read=f.read(name,reopened.j);
  A.deepEqual(read,{state:'accepted',receipt:first.receipt,simulation:true});
  A.deepEqual(f.consume(name,reopened.j),{...read,duplicate:true});
  A.deepEqual(f.read(name,reopened.j,{fence:2}),null);
  A.throws(()=>f.consume(name,reopened.j,{fence:2}),{code:'mock_egress_not_armed'});
  A.equal(f.count(),1);
 }finally{f.close();}
});

test('an ambiguous mock response is retained against the original fence and never resent automatically',()=>{
 const f=setup();
 try{
  f.claim(name,2);
  const flaky=f.host('unknown');
  A(f.begin(name,3,flaky.j).committed);
  A.deepEqual(f.consume(name,flaky.j),{...unknown,duplicate:false});
  flaky.close();
  A.deepEqual(f.read(name),unknown);
  A.deepEqual(f.consume(name),{...unknown,duplicate:true});
  A.equal(f.count(),1);
  A.equal(f.project().cards.find(c=>c.task===name).state,'submitting');
 }finally{f.close();}
});

test('mock row and journal begin are atomic; a failed local status write never appears accepted',()=>{
 const f=setup();
 try{
  f.claim(name,2);
  f.fault({sql:armSQL,after:true});
  A.throws(()=>f.begin(name,3),/fixture SQL interrupt/);
  A.equal(f.count(),0);A.equal(f.project().asOfVersion,3);
  A.deepEqual(f.two.j.outboxAfter(scope,3),[]);
  f.fault(null);A(f.begin(name,3).committed);
  f.fault({sql:consumeSQL,after:true});
  A.throws(()=>f.consume(name),/fixture SQL interrupt/);
  A.deepEqual(f.read(name),pending);A.equal(f.count(),1);
  f.fault(null);A.equal(f.consume(name).state,'accepted');
 }finally{f.close();}
});

test('a begin issued without this feature cannot be turned into mock egress on re-open',()=>{
 const f=setup();
 try{
  const legacy=f.host(null);
  f.claim(name,2);A(f.begin(name,3,legacy.j).permit);
  A.throws(()=>legacy.j.consumeMockEgress('host',slot(name)),{code:'mock_egress_disabled'});
  A.throws(()=>f.consume(name),{code:'mock_egress_not_armed'});
  A(f.begin(name,3).duplicate);
  A.equal(f.count(),0);
 }finally{f.close();}
});


test('mock egress offline board demonstrates revocation after begin and original receipt readback',()=>{
 const f=setup({withMerge:true});
 try{
  const view=phase=>{
   const board=f.project();
   const cards=board.cards.map(c=>({...c,worker:({'worker-prepared':'first-demo','worker-parallel':'second-demo'})[c.worker]??null}));
   return {...board,cards,egress:{phase,first:f.read(name)?.state??null,second:f.read(other)?.state??null}};
  };
  A(f.claim(name,3).committed);A.equal(f.begin(name,4).simulation,'pending');
  const frames=[view('armed')];
  f.policy(name,{authorityEpoch:'auth-2'});
  A.throws(()=>f.consume(name),{code:'dispatch_review_changed'});
  frames.push(view('revoked'));
  A.equal(frames[1].asOfVersion,frames[0].asOfVersion);
  A(f.claim(other,5).committed);A(f.begin(other,6).committed);
  const firstProcess=f.host('accepted');
  A.equal(f.consume(other,firstProcess.j).state,'accepted');
  firstProcess.close();
  frames.push(view('parallel'));
  const nextProcess=f.host('unknown');
  const read=f.read(other,nextProcess.j);A.equal(read.state,'accepted');
  A.deepEqual(f.consume(other,nextProcess.j),{...read,duplicate:true});
  A.throws(()=>f.consume(name),{code:'dispatch_review_changed'});
  frames.push(view('readback'));
  A.equal(frames[2].asOfVersion,frames[3].asOfVersion);
  A(frames.every(x=>x.cards.find(c=>c.task==='merge').state==='blocked'&&x.egress.first==='pending'));
  A.deepEqual(frames.map(x=>x.egress.second),[null,null,'accepted','accepted']);
  A(!JSON.stringify(frames).includes(read.receipt));
  if(process.env.RIVULE_MOCK_EGRESS_REPLAY==='1')console.log('RIVULE_MOCK_EGRESS_REPLAY:'+JSON.stringify(frames));
 }finally{f.close();}
});


test('explicit closure unlocks a new fenced attempt only when atomic local storage proves no receive',()=>{
 const f=setup();
 try{
  const n=name, stale=f.one.j.inspectChoice('host',slot(n)).selection;
  f.claim(n,2);f.begin(n,3);
  f.policy(n,{budgetReviewed:false,authorityEpoch:'auth-2',canCloseMock:false});
  A.throws(()=>f.consume(n),{code:'budget_unreviewed'});
  A.throws(()=>f.closeAttempt(n,4),{code:'mock_close_not_authorized'});
  f.policy(n,{budgetReviewed:false,authorityEpoch:'auth-2'});
  A.throws(()=>f.closeAttempt(n,3),{code:'revision_conflict'});
  const raw={auth:lead,mockClose:true,expectedVersion:4,at:10,command:{type:'mock_close',id:'bogus',task:n,fence:1}};
  A.throws(()=>f.two.j.append(raw),{code:'mock_closure_required'});
  const close=f.closeAttempt(n,4);
  A.deepEqual(close,{state:'closed_no_send',receipt:null,simulation:true,duplicate:false,closeVersion:5});
  A.equal(f.project().cards.find(c=>c.task===n).state,'ready');
  A.deepEqual(f.consume(n),{state:'closed_no_send',receipt:null,simulation:true,duplicate:true});
  A.deepEqual(f.closeAttempt(n,4),{...close,duplicate:true});
  A.throws(()=>f.claim(n,5),{code:'budget_unreviewed'});
  f.policy(n,{budgetEpoch:'budget-2',authorityEpoch:'auth-2'});
  A.throws(()=>f.two.j.claimChoice('host',{...slot(n),selection:stale,id:'stale',at:11,leaseMs:50,expectedVersion:5}),{code:'dispatch_review_changed'});
  f.time(13);
  A(f.claim(n,5,{id:'claim-fresh',at:11}).committed);
  A.throws(()=>f.two.j.beginChoice('host',{...slot(n),id:'attempt-begin',at:12,expectedVersion:6}),{code:'stale_fence'});
  A(f.two.j.beginChoice('host',{...slot(n),fence:2,id:'attempt-begin',at:12,expectedVersion:6}).committed);
  A.equal(f.consume(n,f.two.j,{fence:2}).state,'accepted');
  A.equal(f.count(),2);A.equal(f.read(n).state,'closed_no_send');
  const closedOutbox=f.two.j.outboxAfter(scope,4).filter(x=>x.phase==='mock_close');
  A.deepEqual(closedOutbox,[{version:5,phase:'mock_close',task:n}]);
 }finally{f.close();}
});

test('unknown and accepted mock outcomes never turn into unsent, even with a legacy facade or a closed provider assertion',()=>{
 for(const outcome of ['unknown','accepted']){
  const f=setup();
  try{
   const n=name, second=f.host(outcome),legacy=f.host(null);
   f.claim(n,2);f.begin(n,3,second.j);f.consume(n,second.j);
   A.throws(()=>f.closeAttempt(n,4),{code:'mock_not_closable'});
   A.throws(()=>legacy.j.closeMockEgress('host',{...slot(n),id:'legacy-close',expectedVersion:4}),{code:'mock_egress_disabled'});
   const worker={scope,role:'worker',subject:base(n).profile.worker};
   A.throws(()=>legacy.j.append({auth:worker,at:7,expectedVersion:4,command:{type:'acknowledged',id:'fakeAck',task:n,fence:1,receipt:'fake-receipt'}}),{code:'mock_outcome_requires_local_evidence'});
   A(legacy.j.append({auth:worker,at:7,expectedVersion:4,command:{type:'uncertain',id:'hold',task:n,fence:1}}).committed);
   const digest='2'.repeat(64);
   const forged={verified:true,scope,task:n,fence:1,worker:worker.subject,provider:'mock-local',lane:'lane-'+n,
    key:scope+'/'+n+'/1',digest,verdict:'closed_not_sent',submitterQuiesced:true,remoteRequestClosed:true};
   A.throws(()=>legacy.j.append({auth:lead,at:8,expectedVersion:5,attestation:forged,command:{type:'reconcile',id:'fake-close',task:n,fence:1,attestation:digest}}),{code:'mock_outcome_requires_local_evidence'});
   A.equal(f.read(n).state,outcome);
   A.equal(f.project().cards.find(c=>c.task===n).state,'needs_review');
  }finally{f.close();}
 }
});

test('closure write failure rolls back the board and outbox as well; the old fixture table upgrades in place',()=>{
 const f=setup();
 try{
  f.one.db.exec('DROP TABLE lab_coord_mock_closure');
  f.claim(name,2);f.begin(name,3);
  f.one.j.prepare();A.deepEqual(f.read(name),pending);
  f.fault({sql:'INSERT INTO lab_coord_mock_closure (board,task,fence,close_v) VALUES (?,?,?,?)',after:true});
  A.throws(()=>f.closeAttempt(name,4),/fixture SQL interrupt/);
  A.equal(f.project().asOfVersion,4);A.deepEqual(f.read(name),pending);
  A.deepEqual(f.two.j.outboxAfter(scope,4),[]);
  f.fault(null);A.equal(f.closeAttempt(name,4).state,'closed_no_send');
  const reopen=f.host('unknown');reopen.j.prepare();A.equal(f.read(name,reopen.j).state,'closed_no_send');
 }finally{f.close();}
});

test('mock closure offline board contrasts confirmed not sent and unknown response',()=>{
 const f=setup({withMerge:true});
 try{
  const frame=phase=>{
   const {cards,...board}=f.project();
   return {...board,cards:cards.map(c=>({...c,worker:({'worker-prepared':'first-demo','worker-parallel':'second-demo'})[c.worker]??null})),
    closure:{phase,original:f.read(name)?.state??null,unknown:f.read(other)?.state??null,replacement:f.read(name,f.two.j,{fence:2})?.state??null}};
  };
  f.claim(name,3);f.begin(name,4);
  f.claim(other,5);f.begin(other,6);
  const remoteLookalike=f.host('unknown');
  A.equal(f.consume(other,remoteLookalike.j).state,'unknown');
  f.policy(name,{budgetReviewed:false,authorityEpoch:'auth-2'});
  A.throws(()=>f.consume(name),{code:'budget_unreviewed'});
  const frames=[frame('separate')];
  A.throws(()=>f.closeAttempt(other,7),{code:'mock_not_closable'});
  A.equal(f.closeAttempt(name,7).state,'closed_no_send');
  frames.push(frame('closed'));
  A.throws(()=>f.claim(name,8,{id:'new-claim',at:11}),{code:'budget_unreviewed'});
  f.policy(name,{budgetEpoch:'budget-2',authorityEpoch:'auth-2'});
  A(f.claim(name,8,{id:'new-claim',at:11}).committed);
  frames.push(frame('fresh'));
  A(f.two.j.beginChoice('host',{...slot(name),fence:2,id:'new-begin',at:12,expectedVersion:9}).committed);
  f.time(13);A.equal(f.consume(name,f.two.j,{fence:2}).state,'accepted');
  A.equal(f.consume(other).state,'unknown');
  frames.push(frame('replaced'));
  A.deepEqual(frames.map(x=>x.asOfVersion),[7,8,9,10]);
  A(frames.every(x=>x.cards.find(c=>c.task==='merge').state==='blocked'));
  if(process.env.RIVULE_MOCK_CLOSURE_REPLAY==='1')console.log('RIVULE_MOCK_CLOSURE_REPLAY:'+JSON.stringify(frames));
 }finally{f.close();}
});

const record=(facade,n,v,input={})=>facade.recordMockReceipt('host',{...slot(n),expectedVersion:v,...input});

test('reopen binds an accepted mock receipt to the original attempt once, but does not unlock merge',()=>{
 const f=setup({withMerge:true});
 try{
  f.claim(name,3);f.begin(name,4);
  A.throws(()=>record(f.two.j,name,5),{code:'mock_receipt_unconfirmed'});
  A.throws(()=>record(f.two.j,name,5,{fence:2}),{code:'mock_receipt_unconfirmed'});
  const accepted=f.consume(name);A.equal(accepted.state,'accepted');
  f.two.close();const reopened=f.host('unknown');
  f.policy(name,{budgetReviewed:false,authorityEpoch:'auth-2',budgetEpoch:'budget-2'});
  const before=reopened.j.projectAll(scope);
  A.throws(()=>record(reopened.j,name,4),{code:'revision_conflict'});
  const r=record(reopened.j,name,5,{receipt:'pretend',id:'caller-picked'});
  A.deepEqual(r,{recorded:true,duplicate:false,version:6,simulation:true});
  A.deepEqual(record(f.one.j,name,5),{recorded:false,duplicate:true,version:6,simulation:true});
  A.equal(f.count(),1);A.equal(before.cards.find(x=>x.task===name).state,'submitting');
  const after=reopened.j.projectAll(scope);
  A.equal(after.cards.find(x=>x.task===name).state,'running');
  A.equal(after.cards.find(x=>x.task==='merge').state,'blocked');
  A.deepEqual(reopened.j.outboxAfter(scope,5),[{version:6,phase:'mock_received',task:name}]);
  A(!JSON.stringify({r,after}).includes(accepted.receipt));
 }finally{f.close();}
});

test('unknown receipt stays isolated; explicit read grants and outbox atomicity hold',()=>{
 const f=setup();
 try{
  const flaky=f.host('unknown');f.claim(name,2);f.begin(name,3,flaky.j);
  A.equal(f.consume(name,flaky.j).state,'unknown');
  A.throws(()=>record(f.one.j,name,4),{code:'mock_receipt_unconfirmed'});
  f.claim(other,4);f.begin(other,5);f.consume(other);
  f.policy(other,{canRecordMockReceipt:false});
  A.throws(()=>record(f.two.j,other,6),{code:'mock_record_not_authorized'});
  f.policy(other,{readable:[name]});
  A.throws(()=>record(f.two.j,other,6),{code:'not_authorized'});
  f.policy(other,{});
  const forged={auth:lead,at:10,expectedVersion:6,mockReceived:true,command:{id:'fake',type:'mock_received',task:other,fence:1,receipt:'pretend'}};
  A.throws(()=>f.host(null).j.append(forged),{code:'mock_outcome_requires_local_evidence'});
  f.fault({sql:'INSERT INTO lab_coord_outbox (board, v, phase, task) VALUES (?,?,?,?)',after:true});
  A.throws(()=>record(f.two.j,other,6),/fixture SQL interrupt/);
  A.equal(f.project().asOfVersion,6);A.deepEqual(f.two.j.outboxAfter(scope,6),[]);A.equal(f.read(other).state,'accepted');
  f.fault(null);A.equal(record(f.two.j,other,6).version,7);
  A.equal(f.project().cards.find(x=>x.task===name).state,'submitting');
 }finally{f.close();}
});

test('late readback records delivery without reviving an expired or uncertain worker lease',()=>{
 const f=setup();
 try{
  f.claim(name,2);f.begin(name,3);const r=f.consume(name);
  f.time(60);A(f.one.j.append({auth:lead,at:60,expectedVersion:4,command:{id:'expire-main',type:'expire',task:name,fence:1}}).committed);
  A.equal(record(f.one.j,name,5).version,6);
  const t=f.project().cards.find(x=>x.task===name);
  A.equal(t.state,'needs_review');A.equal(t.deliveryState,'mock_received');A(!JSON.stringify(t).includes(r.receipt));
  A.throws(()=>f.closeAttempt(name,6),{code:'mock_not_closable'});
  A.throws(()=>f.claim(name,6),{code:'not_claimable'});
 }finally{f.close();}
});

test('mock receipt offline board separates readback, expired lease, unknown delivery and acceptance',()=>{
 const f=setup({withMerge:true});
 try{
  f.claim(name,3);f.begin(name,4);
  f.claim(other,5);f.begin(other,6);
  const original=f.consume(name);
  const flaky=f.host('unknown');
  A.equal(f.consume(other,flaky.j).state,'unknown');
  const frame=(phase,j,delivery)=>{
   const b=j.projectAll(scope);
   const cards=b.cards.map(c=>({
    task:c.task,state:c.state,taskVersion:c.taskVersion,deliveryState:c.deliveryState,
    worker:({'worker-prepared':'first-demo','worker-parallel':'second-demo'})[c.worker]??null,
    dependencies:c.dependencies.map(({task,state})=>({task,state}))
   }));
   return {scope,asOfVersion:b.asOfVersion,cards,
    readback:{phase,confirmed:delivery.state,other:f.read(other,j).state,attempts:f.count()}};
  };
  const frames=[frame('separate',f.two.j,original)];
  f.time(60);
  A(f.one.j.append({auth:lead,at:60,expectedVersion:7,command:{id:'expire-old',type:'expire',task:name,fence:1}}).committed);
  frames.push(frame('expired',f.two.j,original));
  f.two.close();flaky.close();
  const reopened=f.host('unknown');
  f.policy(name,{budgetReviewed:false,authorityEpoch:'auth-2'});
  const same=f.read(name,reopened.j);
  A.equal(same.receipt,original.receipt);
  A.throws(()=>record(reopened.j,other,8),{code:'mock_receipt_unconfirmed'});
  frames.push(frame('reopened',reopened.j,same));
  A.deepEqual(record(reopened.j,name,8),{recorded:true,duplicate:false,version:9,simulation:true});
  A.deepEqual(record(f.one.j,name,8),{recorded:false,duplicate:true,version:9,simulation:true});
  A.deepEqual(reopened.j.outboxAfter(scope,8),[{version:9,phase:'mock_received',task:name}]);
  f.policy(name,{budgetReviewed:true,authorityEpoch:'auth-2'});
  A.throws(()=>f.claim(name,9),{code:'not_claimable'});
  frames.push(frame('recorded',reopened.j,same));
  A.deepEqual(frames.map(f=>f.asOfVersion),[7,8,8,9]);
  A.deepEqual(frames.map(f=>f.cards.find(c=>c.task===name).state),['submitting','needs_review','needs_review','needs_review']);
  A.equal(frames[3].cards.find(c=>c.task===name).deliveryState,'mock_received');
  A(frames.every(f=>f.readback.attempts===2&&f.readback.other==='unknown'&&f.cards.find(c=>c.task==='merge').state==='blocked'));
  A(!JSON.stringify(frames).includes(original.receipt));
  if(process.env.RIVULE_MOCK_RECEIPT_REPLAY==='1')console.log('RIVULE_MOCK_RECEIPT_REPLAY:'+JSON.stringify(frames));
 }finally{f.close();}
});

test('expired mock result reads only trusted local bytes for the original attempt; report and acceptance stay separate',()=>{
 const f=setup({withMerge:true,withResult:true});
 try{
  f.claim(name,3);f.begin(name,4);const rec=f.consume(name);
  f.claim(other,5);f.begin(other,6);const flaky=f.host('unknown');
  A.equal(f.consume(other,flaky.j).state,'unknown');
  f.time(70);
  A(f.one.j.append({auth:lead,at:70,expectedVersion:7,command:{id:'expire-original',type:'expire',task:name,fence:1}}).committed);
  f.two.close();const cold=f.host('unknown');
  const capture=(phase,j)=>{
   const b=j.projectAll(scope);
   return {scope,asOfVersion:b.asOfVersion,cards:b.cards.map(c=>({
    task:c.task,state:c.state,taskVersion:c.taskVersion,
    worker:({'worker-prepared':'first-demo','worker-parallel':'second-demo'})[c.worker]??null,
    dependencies:c.dependencies.map(({task,state})=>({task,state}))
   })),artifactReview:{phase,attempts:f.count(),other:f.read(other,j).state}};
  };
  const frames=[];
  const bytes=Buffer.from('Synthetic public summary, from the original attempt.');
  const artifact=createHash('sha256').update(bytes).digest('hex');
  const proof={scope,task:name,fence:1,beginVersion:5,receipt:rec.receipt};
  f.policy(name,{canRecordMockResult:true,budgetReviewed:false,authorityEpoch:'auth-2'});
  f.policy(other,{canRecordMockResult:true});
  const save=(n,version,extra={})=>cold.j.recordMockResult('host',{...slot(n),expectedVersion:version,...extra});
  const accept=(v,a)=>cold.j.append({auth:lead,at:70,expectedVersion:v,command:{id:'accept-original',type:'accept',fence:1,task:name,artifact:a}});
  A.throws(()=>save(other,8),{code:'mock_receipt_unconfirmed'});
  A.throws(()=>save(name,8),{code:'mock_receipt_not_recorded'});
  A.equal(f.resultReads(),0);
  A.equal(record(cold.j,name,8).version,9);
  A.throws(()=>save(name,9,{artifact,bytes,receipt:rec.receipt}),{code:'mock_result_unconfirmed'});
  A.throws(()=>accept(9,artifact),{code:'artifact_mismatch'});
  frames.push(capture('receipt',cold.j));
  for(const x of [{scope:'elsewhere'},{task:other},{fence:2},{beginVersion:7},{receipt:'wrong-receipt'}]){
   f.setArtifact(name,{...proof,...x},bytes);
   A.throws(()=>save(name,9),{code:'mock_result_unconfirmed'});
  }
  for(const invalid of [Buffer.alloc(0),Buffer.alloc(1048577)]){
   f.setArtifact(name,proof,invalid);A.throws(()=>save(name,9),{code:'mock_result_unconfirmed'});
  }
  f.setArtifact(name,proof,bytes);
  f.policy(name,{budgetReviewed:false,canRecordMockResult:false});
  const reads=f.resultReads();A.throws(()=>save(name,9),{code:'mock_result_not_authorized'});
  A.equal(f.resultReads(),reads);
  f.policy(name,{budgetReviewed:false,canRecordMockResult:true});
  A.throws(()=>save(name,8),{code:'revision_conflict'});
  f.fault({sql:'INSERT INTO lab_coord_outbox (board, v, phase, task) VALUES (?,?,?,?)',after:true});
  A.throws(()=>save(name,9),/fixture SQL interrupt/);
  A.equal(cold.j.projectAll(scope).asOfVersion,9);A.deepEqual(cold.j.outboxAfter(scope,9),[]);
  f.fault(null);
  A.deepEqual(save(name,9),{recorded:true,duplicate:false,version:10,simulation:true});
  A.deepEqual(save(name,9),{recorded:false,duplicate:true,version:10,simulation:true});
  f.setArtifact(name,proof,Buffer.from('changed'));
  A.throws(()=>save(name,10),{code:'idempotency_conflict'});
  A.throws(()=>accept(10,'0'.repeat(64)),{code:'artifact_mismatch'});
  const board=cold.j.projectAll(scope);
  A.equal(board.cards.find(x=>x.task===name).state,'reported');
  A.equal(board.cards.find(x=>x.task===other).state,'submitting');
  A.equal(board.cards.find(x=>x.task==='merge').state,'blocked');
  A(!JSON.stringify(board).includes(bytes.toString()));
  A(!JSON.stringify(board).includes(rec.receipt));
  frames.push(capture('reported',cold.j));
  f.setArtifact(name,proof,bytes);
  A.equal(accept(10,artifact).version,11);
  const final=cold.j.projectAll(scope);
  A.equal(final.cards.find(x=>x.task===name).state,'accepted');
  A.equal(final.cards.find(x=>x.task==='merge').state,'blocked');
  A.equal(f.count(),2);A.equal(f.read(other,cold.j).state,'unknown');
  frames.push(capture('accepted',cold.j));
  cold.close();
  const reopened=f.host('unknown');
  A.deepEqual(reopened.j.recordMockResult('host',{...slot(name),expectedVersion:9}),{recorded:false,duplicate:true,version:10,simulation:true});
  A.deepEqual(reopened.j.outboxAfter(scope,11),[]);
  frames.push(capture('replayed',reopened.j));
  A.deepEqual(frames.map(x=>x.asOfVersion),[9,10,11,11]);
  A(frames.every(x=>x.artifactReview.other==='unknown'&&x.artifactReview.attempts===2&&x.cards.find(c=>c.task==='merge').state==='blocked'));
  const encoded=JSON.stringify(frames);
  for(const secret of [rec.receipt,artifact,bytes.toString(),inputDigest,'auth-2','worker-prepared'])A(!encoded.includes(secret));
  if(process.env.RIVULE_MOCK_ARTIFACT_REPLAY==='1')console.log('RIVULE_MOCK_ARTIFACT_REPLAY:'+encoded);
 }finally{f.close();}
});

test('mock artifact result seam is explicitly off by default',()=>{
 const f=setup();
 try{A.throws(()=>f.one.j.recordMockResult('host',{...slot(name),expectedVersion:2}),{code:'mock_result_disabled'});}
 finally{f.close();}
});

test('cold waiting-state read distinguishes expired pending, unknown and local receipt without any sending authority',()=>{
 const f=setup();
 try{
  const peek=(n,j=f.two.j,opt={})=>j.inspectMockWait('host',{...slot(n),...opt});
  const wrap=status=>({status,simulation:true});
  f.policy(name,{canInspectMockWait:true});
  A.deepEqual(peek(name),wrap('no_local_record'));
  f.claim(name,2);f.begin(name,3);
  A.deepEqual(peek(name),wrap('waiting_local'));
  f.time(53);
  const cold=f.host('accepted');
  // Exact deadline does not update either store or claim the original was not sent.
  const events=f.one.db.prepare('SELECT COUNT(*) n FROM lab_coord_event').get().n;
  const outbox=f.one.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n;
  for(let i=0;i<3;i++)A.deepEqual(peek(name,cold.j),wrap('expired_wait_review'));
  A.equal(f.one.db.prepare('SELECT COUNT(*) n FROM lab_coord_event').get().n,events);
  A.equal(f.one.db.prepare('SELECT COUNT(*) n FROM lab_coord_outbox').get().n,outbox);
  A.equal(f.read(name).state,'pending');
  A.throws(()=>f.consume(name,cold.j),{code:'lease_expired'});
  f.policy(name,{canInspectMockWait:true,budgetReviewed:false});
  A.deepEqual(peek(name,cold.j),wrap('expired_wait_review'));
  A(f.closeAttempt(name,4).simulation);
  A.deepEqual(peek(name,cold.j),wrap('closed_original'));
  // The new attempt is still subject to the normal review and budget.
  A.throws(()=>f.claim(name,5,{at:54}),{code:'budget_unreviewed'});
  A.throws(()=>cold.j.inspectMockWait('viewer',slot(name)),{code:'not_authorized'});
  A.throws(()=>peek(other,cold.j),{code:'mock_wait_not_authorized'});
 }finally{f.close();}
});

test('waiting-state observer remains read-only through ambiguous delivery, receipt confirmation, and gate changes',()=>{
 for(const outcome of ['unknown','accepted']){
  const f=setup();
  try{
   f.policy(name,{canInspectMockWait:true});
   const origin=f.host(outcome),cold=f.host('unknown');
   f.claim(name,2);f.begin(name,3,origin.j);
   const raw=f.consume(name,origin.j);
   const peek=()=>cold.j.inspectMockWait('host',slot(name));
   A.deepEqual(peek(),{status:outcome==='unknown'?'delivery_unknown':'receipt_available',simulation:true});
   f.time(55);
   A.deepEqual(peek(),{status:outcome==='unknown'?'delivery_unknown':'receipt_available',simulation:true});
   if(outcome==='accepted'){
    A(f.two.j.recordMockReceipt('host',{...slot(name),expectedVersion:4}).recorded);
    const next=peek();
    A.deepEqual(next,{status:'receipt_recorded',simulation:true});
    A(!JSON.stringify(next).includes(raw.receipt));
   }else{
    A.throws(()=>f.closeAttempt(name,4),{code:'mock_not_closable'});
    A(!f.project().cards.some(x=>x.state==='accepted'));
   }
   f.policy(name,{canInspectMockWait:false});
   A.throws(()=>peek(),{code:'mock_wait_not_authorized'});
   A.throws(()=>f.host(null).j.inspectMockWait('host',slot(name)),{code:'mock_egress_disabled'});
  }finally{f.close();}
 }
});

test('waiting-state fails closed on release-policy change and does not predict a newer attempt',()=>{
 let change=false,n=0;
 const f=setup({onResolve:(a,{phase})=>phase==='mock-wait'&&change&&++n===2?{...a,authorityEpoch:'replaced'}:a});
 try{
  f.policy(name,{canInspectMockWait:true});
  f.claim(name,2);f.begin(name,3);
  const cold=f.host('unknown');
  change=true;
  A.throws(()=>cold.j.inspectMockWait('host',slot(name)),{code:'mock_wait_grant_changed'});
  change=false;
  const originalWorker={scope,role:'worker',subject:base(name).profile.worker};
  A(cold.j.append({auth:originalWorker,at:10,expectedVersion:4,command:{id:'pending-suspended',type:'uncertain',task:name,fence:1}}).committed);
  A.deepEqual(cold.j.inspectMockWait('host',slot(name)),{status:'waiting_review',simulation:true});
  f.time(11);A(f.closeAttempt(name,5).simulation);
  A(f.claim(name,6,{id:'replacement-claim',at:12}).committed);
  A(cold.j.beginChoice('host',{...slot(name),fence:2,id:'replacement-begin',at:13,expectedVersion:7}).committed);
  f.time(13);
  A.deepEqual(cold.j.inspectMockWait('host',slot(name)),{status:'closed_original',simulation:true});
  A.deepEqual(cold.j.inspectMockWait('host',{...slot(name),fence:2}),{status:'waiting_local',simulation:true});
  f.one.db.prepare("UPDATE lab_coord_mock_closure SET close_v=1 WHERE board=? AND task=? AND fence=?").run(scope,name,1);
  A.throws(()=>cold.j.inspectMockWait('host',slot(name)),{code:'mock_wait_corrupt'});
 }finally{f.close();}
});

test('R17 cold wait comparison only reads original attempts across four offline trials',()=>{
 const frames=[];
 for(const [outcome,at,status] of [
  [null,52,'waiting_local'],[null,54,'expired_wait_review'],
  ['unknown',54,'delivery_unknown'],['accepted',54,'receipt_available'],
 ]){
  const f=setup({withMerge:true});
  try{
   f.policy(name,{canInspectMockWait:true});
   const origin=f.host(outcome??'accepted');
   A(f.claim(name,3).committed);A(f.begin(name,4,origin.j).committed);
   if(outcome)A.equal(f.consume(name,origin.j).state,outcome);
   origin.close();
   f.time(at);
   const cold=f.host('accepted');
   const before=f.project(),beforeRows=f.count();
   const read=()=>cold.j.inspectMockWait('host',slot(name));
   const x=read();
   A.deepEqual(x,{status,simulation:true});
   A.deepEqual(read(),x);
   const after=f.project();
   A.deepEqual(after,before);A.equal(f.count(),beforeRows);
   A.equal(cold.db.prepare('SELECT total_changes() AS n').get().n,0);
   A.equal(after.cards.find(c=>c.task===other).state,'ready');
   const merge=after.cards.find(c=>c.task==='merge').state;
   A.equal(merge,'blocked');
   frames.push({status:x.status,merge});
  }finally{f.close();}
 }
 if(process.env.RIVULE_WAIT_COMPARE_REPLAY==='1')console.log('RIVULE_WAIT_COMPARE_REPLAY:'+JSON.stringify(frames));
});
