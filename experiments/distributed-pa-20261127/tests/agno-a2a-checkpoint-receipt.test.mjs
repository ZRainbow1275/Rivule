import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
import {makeAgnoA2aReadbackFixture} from '../adapter/agno-a2a-task-readback-fixture.mjs';

test('same-name Agno account replacement discards the late result but the peer finishes; original receipt remains',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'rv-a2a-status-')),path=join(dir,'joint.sqlite');
 const open=()=>{
  const db=new DatabaseSync(path);
  const journal=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
  });journal.prepare();return {db,...journal};
 };
 let a=open(),b=open();t.after(()=>{a.db.close();b.db.close();rmSync(dir,{recursive:true,force:true});});
 const scope='agno-offline-proof',task='research-remote',peer='fact-review',merge='edit-synthesis';
 const own={scope,role:'coordinator',subject:'master'},left={scope,role:'worker',subject:'reader'},right={scope,role:'worker',subject:'independent'};
 const digest=s=>createHash('sha256').update(s).digest('hex');
 const beginCount=()=>a.outboxAfter(scope).filter(e=>e.task===task&&e.phase==='begin').length;
 const capture=()=>[a.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),a.outboxAfter(scope)];
 const project=()=>Object.fromEntries(a.projectAll(scope).cards.map(c=>[c.task,c.state]));
 let ver=0;
 function append(led,auth,task,type,extra={},profile){
  const z=led.append({auth,at:100+ver,expectedVersion:ver,command:{id:'agno-branch-'+ver,type,task,...extra},profile});
  assert.equal(z.committed,true,JSON.stringify(z));ver++;
 }
 const profile=worker=>({worker,provider:'fixture',lane:worker,ready:true,authorized:true,dataRegions:['us'],capabilities:['read']});
 function begin(led,auth,id){
  append(led,auth,id,'claim',{worker:auth.subject,leaseMs:1000},profile(auth.subject));
  append(led,auth,id,'begin',{fence:1},profile(auth.subject));
  append(led,auth,id,'acknowledged',{fence:1,receipt:id+'-opaque-receipt'},profile(auth.subject));
 }
 for(const [id,requires] of [[task,[]],[peer,[]],[merge,[task,peer]]])
  append(a,own,id,'add',{capability:'read',inputDigest:digest(id),requires,allowedRegions:['us']});
 begin(a,left,task);
 const frame=[];
 const fixed={owner:own.subject,seat:left.subject,task,attempt:'attempt-one',epoch:1,region:'intl-fixture',
  instanceRef:'fixture-site',endpointRef:'fixture-agent-a2a',accountRef:'fixture-first-key',principal:'sa:fixture-status',
  agent:'fixture-status-agent',context:'original-fixture-context',remoteTask:task+'-opaque-receipt',
  contract:'a2a-jsonrpc-1.0.1',version:'3.2.1',authorizationEnforced:true,tenantMode:'fixture-single-tenant',
  scopes:['agents:fixture-status-agent:read'],grant:'synthetic_original_task_metadata'};
 let current=fixed,mode='TASK_STATE_INPUT_REQUIRED',send,unblock,call=0,entered;
 const reply=(q,state)=>({jsonrpc:'2.0',id:q.request.id,result:{id:q.request.params.id,contextId:q.expectedContext,status:{state,message:{button:'external action, not authorization'}}}});
 const host=makeAgnoA2aReadbackFixture({enabled:true,resolveBinding:()=>current,invokeSynthetic:q=>{
  call++;assert.equal(q.request.method,'GetTask');assert.equal(q.request.params.id,fixed.remoteTask);
  if(mode==='defer')return new Promise(r=>{send=q;unblock=r;entered();});
  return reply(q,mode);
 }});
 async function beforeAfter(phase,expected){
  const first=capture();
  assert.deepEqual(await host.inspect(own.subject,right.subject,task),{state:'not_visible'});
  const got=await host.inspect(own.subject,left.subject,task);
  assert.deepEqual(got,{state:expected});assert.deepEqual(capture(),first);
  record(phase,got.state);
 }
 function record(phase,state){
  const p=project(),begins=beginCount();
  assert.equal(p[merge],'blocked');assert.equal(p[task],'running');assert.equal(begins,1);
  frame.push({phase,state,peer:p[peer],merge:p[merge],begins});
 }
 await beforeAfter('original_needs_input','provider_waits_for_input');
 mode='defer';const pending=new Promise(r=>entered=r);
 const old=host.inspect(own.subject,left.subject,task);await pending;
 // The provider has not returned, therefore local work in the other seat still proceeds.
 begin(b,right,peer);append(b,right,peer,'reported',{fence:1,receipt:peer+'-opaque-receipt',artifact:digest(peer)});
 append(b,own,peer,'accept',{fence:1,artifact:digest(peer)});
 const now=capture();assert.equal(project()[peer],'accepted');
 record('peer_accepted_lookup_pending','lookup_in_progress');
 // The display principal is unchanged. The host's immutable credential ref is different.
 // Until a new binding is separately validated, do not silently keep or fetch with it.
 current={...fixed,accountRef:'fixture-replacement-key',epoch:2};unblock(reply(send,'TASK_STATE_COMPLETED'));
 assert.deepEqual(await old,{state:'not_visible'});assert.deepEqual(capture(),now);
 record('retired_account_result_discarded','not_visible');
 a.db.close();a=open();assert.deepEqual(capture(),now);
 // Separate synthetic check over the preserved task, explicitly restore its original binding.
 current={...fixed,epoch:3};mode='TASK_STATE_COMPLETED';
 await beforeAfter('original_done_still_requires_acceptance','provider_done_review_required');
 assert.equal(call,3);assert.equal(beginCount(),1);
 if(process.env.RIVULE_AGNO_STATUS_REPLAY==='1')console.log('RIVULE_AGNO_STATUS_REPLAY:'+JSON.stringify(frame));
});
