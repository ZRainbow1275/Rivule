import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import A from 'node:assert/strict';
import {makeSqlJournal} from '../storage/sql-journal.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
const scope='dify-lab',task='main',peer='parallel',merge='merge',worker='fixture-w',lane='cn-dedicated-dify';
const owner={scope,role:'coordinator',subject:'lead'};
const agent={scope,role:'worker',subject:worker};
const other={scope,role:'worker',subject:'b'};
const profile={provider:'dify-workflow',lane,worker,ready:true,authorized:true,capabilities:['review'],dataRegions:['cn-mainland']};
const otherProfile={...profile,provider:'paper',lane:'cn-paper',worker:other.subject};
const run='197cad49-87cd-42af-9d68-40734b9139c2',workflow='16be5769-afc9-4f67-885c-2fdcc4889db5';
const input='Read fictional project cards.',output='Verified fictional report.',version='2026.11.30-1';
const originalReceipt={source:'original_dispatch_receipt',appKey:'lab-dify-app-secret-alias',instanceKey:'self-hosted',
 workflowId:workflow,runId:run,version,attemptTag:'pinned-main-attempt-1',inputDigest:hash(input)};
function evidence(status='paused',outputs={rivule_result:output}){
 return {
  httpStatus:200,audit:{fixtureVerified:true,policyCurrent:true,exclusiveApp:true,noExternalTools:true,currentMode:'workflow',
   instanceKey:'self-hosted',appKey:'lab-dify-app-secret-alias',pinnedVersion:version,requestedRunId:run},
  body:{id:run,workflow_id:workflow,status,inputs:{rivule_version:version,rivule_attempt:'pinned-main-attempt-1',rivule_text:input},
   created_at:45,finished_at:status==='paused'?null:56,outputs,error:null}
 };
}
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'rivule-dify-board-')),file=join(dir,'board.sqlite'),connections=new Set();
 const f={response:evidence(),binding:originalReceipt,rollback:false,revoked:false,epoch:'v1',resolveCount:0,flip:false,noLocator:false};
 t.after(()=>{for(const db of connections)db.close();rmSync(dir,{recursive:true,force:true})});
 f.open=(enabled=true)=>{
  const db=new DatabaseSync(file);connections.add(db);
  db.exec('PRAGMA busy_timeout=5000');
  const board=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):(a.length?db.prepare(q).run(...a):db.exec(q),[])}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();if(f.rollback)throw Error('rollback');db.exec('COMMIT');return v}
    catch(e){db.exec('ROLLBACK');throw e}},
   difyFixture:{enabled,resolve(request,target){
    f.resolveCount++;
    if(f.revoked||request!=='local-review-session'||target.scope!==scope||target.task!==task||target.fence!==1)return null;
    return {...target,auth:owner,epoch:f.flip&&f.resolveCount%2===0?'v2':f.epoch,worker,lane,
     binding:f.noLocator?undefined:f.binding,read:f.response};
   }}
  });
  board.prepare();
  return {...board,db,close(){if(connections.delete(db))db.close()}};
 };
 return f;
}
function write(b,as,v,t,type,fields,route,attestation){
 return b.append({auth:as,at:100+v,expectedVersion:v,command:{type,task:t,id:'e-'+(v+1),...fields},profile:route,attestation});
}
function prepare(b,receipt=run){
 for(const [i,t,requires] of [[0,task,[]],[1,peer,[]],[2,merge,[task,peer]]])
  A(write(b,owner,i,t,'add',{capability:'review',inputDigest:hash(t===task?input:t),requires,allowedRegions:['cn-mainland']}).committed);
 A(write(b,agent,3,task,'claim',{worker,leaseMs:800},profile).committed);
 A.equal(write(b,agent,4,task,'begin',{fence:1},profile).permit.provider,profile.provider);
 A(write(b,agent,5,task,'acknowledged',{fence:1,receipt}).committed);
}
const selected=[task,peer,merge];
const look=(b,readable=selected)=>b.project({scope,selected,readable});
const read=(b,v,over={})=>b.recordDifyFixture('local-review-session',{scope,task,fence:1,expectedVersion:v,at:100+v,id:'e-'+(v+1),...over});
const beginCount=b=>b.outboxAfter(scope).filter(e=>e.task===task&&e.phase==='begin').length;
test('original Dify pause survives restart, independent work completes, and only original read plus exact owner acceptance unlock merge',t=>{
 const f=fixture(t),b=f.open(),frames=[];
 prepare(b);
 const snap=phase=>{const {main:m,parallel:p,merge:j}=Object.fromEntries(look(cold??b).cards.map(c=>[c.task,c]));
  frames.push({phase,main:m.deliveryState??m.state,peer:p.state,merge:j.state});};
 let cold;
 snap('original_received');
 A.deepEqual(read(b,6),{state:'waiting_for_human_input',recorded:true});
 snap('owner_input');
 b.close();cold=f.open();
 A.deepEqual(read(cold,7),{state:'waiting_for_human_input',recorded:false});
 A.throws(()=>write(cold,owner,7,task,'accept',{fence:1,artifact:hash(output)}),/artifact_mismatch/);
 A.throws(()=>write(cold,owner,7,task,'reconcile',{fence:1,attestation:hash('fake')}),/not_under_review/);
 A(write(cold,other,7,peer,'claim',{worker:other.subject,leaseMs:800},otherProfile).committed);
 A(write(cold,other,8,peer,'begin',{fence:1},otherProfile).committed);
 A(write(cold,other,9,peer,'acknowledged',{fence:1,receipt:'parallel-id'}).committed);
 A(write(cold,other,10,peer,'reported',{fence:1,receipt:'parallel-id',artifact:hash(peer)}).committed);
 A(write(cold,owner,11,peer,'accept',{fence:1,artifact:hash(peer)}).committed);
 snap('peer_accepted');
 f.response=evidence('partial-succeeded');
 A.deepEqual(read(cold,12),{state:'waiting_for_human_input',recorded:false});
 f.response=evidence('succeeded',{});
 A.deepEqual(read(cold,12),{state:'waiting_for_human_input',recorded:false});
 f.response=evidence('succeeded');
 A.deepEqual(read(cold,12),{state:'awaiting_coordinator_review',recorded:true});
 snap('original_reported');
 A.deepEqual(read(cold,13),{state:'stale_or_closed',recorded:false});
 A.throws(()=>write(cold,owner,13,task,'accept',{fence:1,artifact:hash('replacement')}),/artifact_mismatch/);
 A.throws(()=>write(cold,agent,13,task,'accept',{fence:1,artifact:hash(output)}),{code:"wrong_role"});
 A(write(cold,owner,13,task,'accept',{fence:1,artifact:hash(output)}).committed);
 snap('original_accepted');
 A.deepEqual(frames,[
  {phase:'original_received',main:'running',peer:'ready',merge:'blocked'},
  {phase:'owner_input',main:'owner_input_required',peer:'ready',merge:'blocked'},
  {phase:'peer_accepted',main:'owner_input_required',peer:'accepted',merge:'blocked'},
  {phase:'original_reported',main:'reported',peer:'accepted',merge:'blocked'},
  {phase:'original_accepted',main:'accepted',peer:'accepted',merge:'ready'},
 ]);
 A.equal(beginCount(cold),1);
 const saved=JSON.stringify(cold.db.prepare('SELECT body FROM lab_coord_event').all());
 for(const secret of [input,output,workflow,version,originalReceipt.appKey,originalReceipt.instanceKey,originalReceipt.attemptTag])
  A(!saved.includes(secret));
 A.deepEqual(look(cold,[peer]).cards.map(c=>c.task),[peer]);
 if(process.env.RIVULE_DIFY_REPLAY==='1')console.log('RIVULE_DIFY_REPLAY:'+JSON.stringify(frames));
});
test('stale grant or revision, cross-scope observations and rollback cannot create checkpoints',t=>{
 const f=fixture(t),b=f.open();
 prepare(b);
 const state=()=>look(b).asOfVersion;
 A.throws(()=>read(f.open(false),6),/dify_fixture_disabled/);
 A.throws(()=>read(b,6,{fence:2}),/dify_fixture_not_authorized/);
 A.throws(()=>read(b,6,{scope:'unrelated'}),/dify_fixture_not_authorized/);
 A.throws(()=>b.recordDifyFixture('different-session',{scope,task,fence:1,expectedVersion:6,at:106,id:'fake'}),/not_authorized/);
 A.deepEqual(read(b,5),{state:'stale_or_closed',recorded:false});
 f.noLocator=true;
 A.deepEqual(read(b,6),{state:'awaiting_original_dispatch_receipt',recorded:false});f.noLocator=false;
 f.response.body.inputs.rivule_attempt='neighbor';
 A.deepEqual(read(b,6),{state:'original_input_unproven',recorded:false});f.response=evidence();
 f.resolveCount=0;f.flip=true;
 A.throws(()=>read(b,6),/dify_fixture_grant_changed/);f.flip=false;
 f.revoked=true;A.throws(()=>read(b,6),/dify_fixture_not_authorized/);f.revoked=false;
 f.rollback=true; A.throws(()=>read(b,6),/rollback/); f.rollback=false;
 A.equal(state(),6);
 A.deepEqual(read(b,6),{state:'waiting_for_human_input',recorded:true});
 A.equal(state(),7);
 A.equal(beginCount(b),1);
});
test('exact original board receipt and input digest must match trusted Dify evidence; generic reports are barred',t=>{
 const f=fixture(t),b=f.open();prepare(b,'another-original');
 A.throws(()=>read(b,6),/invalid_attestation/);
 A.throws(()=>write(b,agent,6,task,'reported',{fence:1,receipt:'another-original',artifact:hash(output)}),/dify_checkpoint_required/);
 A.throws(()=>write(b,owner,6,task,'dify_checkpoint',{fence:1,attestation:hash('fake')}),/dify_host_readback_required/);
 f.binding={...originalReceipt,runId:'another-original'};
 A.deepEqual(read(b,6),{state:'awaiting_original_dispatch_receipt',recorded:false});
 A(write(b,agent,6,task,'uncertain',{fence:1}).committed);
 const h=hash('plausible');
 A.throws(()=>write(b,owner,7,task,'reconcile',{fence:1,attestation:h},undefined,{verified:true,scope,task,fence:1,
  worker,provider:profile.provider,lane,key:scope+'/'+task+'/1',digest:h,receipt:'another-original',artifact:hash(output),
  verdict:'result_verified'}),/dify_checkpoint_required/);
 A.equal(look(b).asOfVersion,7);
});
test('even a well-formed response for this provider run cannot replace the board input',t=>{
 const f=fixture(t),b=f.open();prepare(b);
 const wrong='A different but otherwise eligible fixture request.';
 f.binding={...originalReceipt,inputDigest:hash(wrong)};
 f.response.body.inputs.rivule_text=wrong;
 A.throws(()=>read(b,6),/invalid_attestation/);
 A.equal(look(b).asOfVersion,6);
 A.equal(look(b).cards[0].state,'running');
});
