import test from 'node:test';
import A from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openObserverLab} from '../workspace/dsh-a2a-observer-lab.mjs';
import {makeAgnoA2aReadbackFixture} from '../adapter/agno-a2a-task-readback-fixture.mjs';

const project='fixture-manual', dsh={project,work:'fixture-draft',seat:'fixture-dsh-seat',attempt:'fixture-draft-attempt',epoch:1,ref:'fixture-delegation',source:'dsh',region:'fixture-cn',node:'fixture-sender',peer:'fixture-receiver',route:'RELAY'};
const a2a={project,work:'fixture-review',seat:'fixture-a2a-seat',attempt:'fixture-review-attempt',epoch:1,ref:'fixture-review-task',source:'a2a',region:'fixture-intl'};
const p=(status,revision,opts={})=>({found:true,direction:'OUTGOING',delegationId:dsh.ref,peerNodeId:dsh.peer,deliveryStatus:'STORED_BY_RELAY',status,revision,...opts});
function open(t){
 const dir=mkdtempSync(join(tmpdir(),'rivule-observe-')),file=join(dir,'db.sqlite'),pool=new Set();
 const connect=()=>{const db=new DatabaseSync(file);pool.add(db);return {db,app:openObserverLab(db,[dsh,a2a]),close(){db.close();pool.delete(db);}};};
 t.after(()=>{for(const db of pool)db.close();rmSync(dir,{recursive:true,force:true});});
 return connect;
}
function readD(h,state,rev,opts){const ticket=h.app.start(project,dsh.work);return h.app.readDsh(project,dsh.work,ticket,dsh.node,p(state,rev,opts));}
test('DSH offline during independent A2A finish, then resumes same task with distinct delivery and execution',async t=>{
 const connect=open(t);let h=connect(),calls=[];
 A.equal(readD(h,'QUEUED',0),'current');
 const denied=h.app.start(project,dsh.work);
 A.equal(h.app.readDsh(project,dsh.work,denied,dsh.node,null),'unavailable');
 h.close();h=connect();
 const grant={owner:'fixture-owner',seat:a2a.seat,task:a2a.work,attempt:a2a.attempt,epoch:1,region:'intl-fixture',
  instanceRef:'fixture-host',endpointRef:'fixture-endpoint',accountRef:'fixture-account',principal:'sa:fixture-review-bot',
  agent:'fixture-agent',context:'fixture-context',remoteTask:a2a.ref,
  contract:'a2a-jsonrpc-1.0.1',version:'3.2.1',authorizationEnforced:true,tenantMode:'fixture-single-tenant',
  scopes:['agents:fixture-agent:read'],grant:'synthetic_original_task_metadata'};
 const adapter=makeAgnoA2aReadbackFixture({enabled:true,resolveBinding:async()=>grant,invokeSynthetic:async ({request})=>{
  calls.push(request);A.deepEqual(request.params,{id:a2a.ref,historyLength:0});
  return {jsonrpc:'2.0',id:request.id,result:{id:a2a.ref,contextId:'fixture-context',status:{
   state:'TASK_STATE_COMPLETED',get message(){throw Error('private body must not be read');}}}};
 }});
 const ticket=h.app.start(project,a2a.work);
 const proof=await adapter.inspect(grant.owner,a2a.seat,a2a.work);
 A.equal(h.app.readA2a(project,a2a.work,ticket,a2a.ref,proof),'current');
 A.deepEqual(h.app.board(project).map(x=>[x.connection,x.execution,x.next]),[
  ['unavailable','QUEUED',null],['current','provider_done_review_required','artifact_review_pending']]);
 A.equal(readD(h,'WAITING_HUMAN',1),'current');
 A.deepEqual(h.app.board(project)[0],{work:dsh.work,seat:dsh.seat,provider:'dsh',connection:'current',
  delivery:'STORED_BY_RELAY',execution:'WAITING_HUMAN',next:'receiver_decides'});
 A.equal(readD(h,'COMPLETED',2,{}),'current');
 A.equal(h.app.board(project)[0].next,'artifact_review_pending');
 A.deepEqual(calls.map(x=>x.method),['GetTask']);
 A.equal(h.app.dispatch,undefined);A.equal(h.app.approve,undefined);
});
test('two coordinators and cold restart keep an earlier read from overwriting a newer issued ticket',t=>{
 const connect=open(t);let a=connect(),b=connect();
 const earlier=a.app.start(project,dsh.work);
 const fresh=b.app.start(project,dsh.work);
 A.equal(a.app.readDsh(project,dsh.work,earlier,dsh.node,p('COMPLETED',50)),'obsolete');
 A.equal(b.app.readDsh(project,dsh.work,fresh,dsh.node,p('RUNNING',1)),'current');
 b.close();b=connect();
 A.equal(b.app.readDsh(project,dsh.work,fresh,dsh.node,p('FAILED',52)),'obsolete');
 A.equal(b.app.board(project)[0].execution,'RUNNING');
 A.equal(readD(b,'QUEUED',0),'conflict');
 A.equal(b.app.board(project)[0].execution,'RUNNING');
});
test('wrong work, wrong task source, stale reads and a new epoch have independent rows',t=>{
 const h=open(t)();
 A.equal(readD(h,'WAITING_HUMAN',2),'current');
 const ticket=h.app.start(project,a2a.work);
 A.equal(h.app.readDsh(project,dsh.work,ticket,dsh.node,p('COMPLETED',3)),'obsolete');
 A.equal(h.app.readA2a(project,a2a.work,ticket,'fixture-other',{state:'provider_done_review_required'}),'unavailable');
 A.equal(h.app.board(project)[1].execution,null);
 const newEpoch=openObserverLab(h.db,[{...dsh,epoch:2},a2a]);
 A.equal(newEpoch.board(project)[0].execution,null);
 A.equal(newEpoch.board('fixture-other').length,0);
 A.equal(h.app.board(project)[0].execution,'WAITING_HUMAN');
});
test('completion then contradictory response preserves only last verified metadata; no bodies stored',t=>{
 const h=open(t)();
 const clean=p('COMPLETED',2);
 Object.defineProperty(clean,'outputs',{get(){throw Error('private output must not be read')}});
 Object.defineProperty(clean,'summary',{value:'fixture contents never persisted'});
 let ticket=h.app.start(project,dsh.work);
 A.equal(h.app.readDsh(project,dsh.work,ticket,dsh.node,clean),'current');
 A.equal(readD(h,'FAILED',3),'conflict');
 A.equal(h.app.board(project)[0].execution,'COMPLETED');
 A.doesNotMatch(JSON.stringify(h.db.prepare('SELECT * FROM rv_observer_lab').all()),/fixture contents never persisted|outputs/);
 ticket=h.app.start(project,a2a.work);
 A.equal(h.app.readA2a(project,a2a.work,ticket,a2a.ref,{state:'provider_done_review_required'}),'current');
 ticket=h.app.start(project,a2a.work);
 A.equal(h.app.readA2a(project,a2a.work,ticket,a2a.ref,{state:'provider_failed'}),'conflict');
 A.equal(h.app.board(project)[1].next,'artifact_review_pending');
});
test('an interrupted poll remains checking after restart, with an explicit refresh of the bound task',t=>{
 const connect=open(t);let h=connect();
 A.equal(readD(h,'WAITING_HUMAN',1),'current');
 const interrupted=h.app.start(project,dsh.work);
 h.close();h=connect();
 A.equal(h.app.board(project)[0].connection,'checking');
 A.equal(h.app.board(project)[0].execution,'WAITING_HUMAN');
 const refresh=h.app.start(project,dsh.work);
 A.equal(h.app.readDsh(project,dsh.work,interrupted,dsh.node,p('FAILED',4)),'obsolete');
 A.equal(h.app.readDsh(project,dsh.work,refresh,dsh.node,p('RUNNING',2)),'current');
 A.equal(h.app.board(project)[0].execution,'RUNNING');
});

test('a genuinely stopped lab executor is different from losing the monitor read',async t=>{
 const {fork}=await import('node:child_process');
 const {once}=await import('node:events');
 const {fileURLToPath}=await import('node:url');
 const dir=mkdtempSync(join(tmpdir(),'rivule-stop-fixture-')),providerFile=join(dir,'fixture-provider.sqlite'),children=[];
 t.after(async()=>{for(const p of children)if(p.exitCode===null&&p.signalCode===null){const end=once(p,'exit');p.kill();await end;}rmSync(dir,{recursive:true,force:true});});
 const start=async mode=>{
  const p=fork(fileURLToPath(new URL('./isolated-executor-process.mjs',import.meta.url)),[providerFile,mode],{stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
  children.push(p);const [v]=await Promise.race([once(p,'message'),once(p,'exit').then(()=>{throw Error('fixture did not start');})]);
  A.equal(v.ready,true);return p;
 };
 const worker=await start('initial-dsh'),other=await start('initial-a2a'),h=open(t)();
 const read=()=>{
  const db=new DatabaseSync(providerFile,{readOnly:true});try{return db.prepare('SELECT * FROM fixture_task ORDER BY provider DESC').all();}finally{db.close();}
 };
 const observeD=row=>readD(h,row.state,row.revision,row.reason?{errorCode:row.reason}:{});
 const observeA=row=>h.app.readA2a(project,a2a.work,h.app.start(project,a2a.work),row.ref,
  {state:row.state==='TASK_STATE_WORKING'?'running':'provider_done_review_required'});
 const snapshot=()=>h.app.board(project).map(({provider,connection,execution,executor,next})=>({provider,connection,execution,executor:executor??null,next}));
 let [d,a]=read();A.equal(observeD(d),'current');A.equal(observeA(a),'current');
 A.deepEqual(snapshot().map(x=>x.executor),['unknown','unknown']);
 // Only the monitor dropped; the independent fixture process is unaffected.
 A.equal(h.app.readDsh(project,dsh.work,h.app.start(project,dsh.work),dsh.node,null),'unavailable');
 A.deepEqual(snapshot().map(x=>x.connection),['unavailable','current']);
 const stop=async p=>{const stopped=once(p,'exit');A.ok(p.kill('SIGTERM'));const [,signal]=await stopped;A.equal(signal,'SIGTERM');};
 await stop(worker);
 A.equal(other.signalCode,null);
 await start('restart-dsh');[d,a]=read();
 A.equal(observeD(d),'current');A.equal(observeA(a),'current');
 A.deepEqual(snapshot(),[
  {provider:'dsh',connection:'current',execution:'FAILED',executor:'interrupted',next:null},
  {provider:'a2a',connection:'current',execution:'running',executor:'unknown',next:null}]);
 await stop(other);
 await start('restart-a2a');[,a]=read();
 A.equal(observeA(a),'current');
 A.equal(snapshot()[1].executor,'unknown','fresh A2A read after executor exit is not a heartbeat');
 A.equal(readD(h,'FAILED',d.revision,{summary:'arbitrary failure reason not exported'}),'current');
 A.equal(snapshot()[0].executor,'interrupted','duplicate minimal response does not erase exact structured reason');
 A.equal(readD(h,'RUNNING',d.revision+1),'conflict');
 A.equal(snapshot()[0].executor,'interrupted');
 A.deepEqual(read().map(r=>[r.ref,r.sends]),[[dsh.ref,1],[a2a.ref,1]]);
 A.equal(h.app.dispatch,undefined);
});
test('only the known structured reason from the pinned DSH task appears; old lab schema is retained',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE rv_observer_lab(binding TEXT PRIMARY KEY, issued INTEGER NOT NULL DEFAULT 0,
  settled INTEGER NOT NULL DEFAULT 0, connection TEXT NOT NULL DEFAULT 'not_checked', delivery TEXT, execution TEXT, revision INTEGER)`);
 const h={app:openObserverLab(db,[dsh,a2a])};
 A.equal(readD(h,'RUNNING',1,{errorCode:'EXECUTION_INTERRUPTED'}),'current');
 A.equal(h.app.board(project)[0].executor,'unknown');
 A.equal(readD(h,'FAILED',2,{errorCode:'fixture private provider reason'}),'current');
 A.equal(h.app.board(project)[0].executor,undefined);
 A.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM rv_observer_lab').all()),/fixture private provider reason/);
});
