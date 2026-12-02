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
