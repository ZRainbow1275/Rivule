import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
import { makeNodTaskSessionFixture } from '../adapter/nod-task-session-fixture.mjs';

const pin={owner:'owner-1',task:'riv-1',instance:'local-1',grantEpoch:'g-1',attempt:'try-1',localTask:'nt-1',session:'ns-1',active:true};
const row={source:'synthetic-local-task-ledger',localTask:'nt-1',session:'ns-1',ownerRevision:2,deliveredRevision:2,
 status:'open',lastTurn:{id:'turn-2',session:'ns-1',phase:'succeeded'},waiting:null,result:null};
const run=(over={},hooks={})=>makeNodTaskSessionFixture({enabled:true,resolveBinding:()=>({...pin}),
 readLedger:()=>({...row,...over}),...hooks}).inspect('owner-1','riv-1');
const state=x=>({state:x});
const done={status:'done',result:{digest:'a'.repeat(64),ownerRevision:2,turn:'turn-2'}};
const asked={lastTurn:{...row.lastTurn,phase:'waiting'},waiting:{kind:'approval',turn:'turn-2',ownerRevision:2}};
test('disabled means no callbacks; runtime has no request, reply or approval method',()=>{
 const offline=makeNodTaskSessionFixture({resolveBinding:()=>{throw Error('touched')},readLedger:()=>{throw Error('touched')}});
 assert.deepEqual(Object.keys(offline),['inspect']);
 assert.deepEqual(offline.inspect('owner-1','riv-1'),state('disabled'));
});
test('a succeeded turn leaves an open task unresolved; a completed exact revision only enters review',()=>{
 assert.deepEqual(run(),state('turn_succeeded_task_still_open'));
 assert.deepEqual(run(done),state('original_result_pending_rivule_review'));
 assert.deepEqual(run({...done,result:{...done.result,turn:'turn-1'}}),state('completion_not_proven'));
 assert.deepEqual(run({...done,result:{...done.result,ownerRevision:1}}),state('completion_not_proven'));
});
test('approval never leaves native session; an old waiting row after correction does not authorize',()=>{
 assert.deepEqual(run(asked),state('owner_approval_in_native_session'));
 assert.deepEqual(run({...asked,waiting:{...asked.waiting,kind:'decision'}}),state('owner_decision_in_native_session'));
 assert.deepEqual(run({...asked,ownerRevision:3}),state('owner_update_queued'));
 assert.deepEqual(run({...asked,ownerRevision:3,deliveredRevision:3}),state('superseded_wait'));
 assert.deepEqual(run({...asked,waiting:{...asked.waiting,turn:'turn-1'}}),state('superseded_wait'));
});
test('stopped is not proof of no external effect; trace and wrong session cannot replace exact task',()=>{
 assert.deepEqual(run({status:'stopped'}),state('stopped_external_effect_unknown'));
 assert.deepEqual(run({...done,source:'conversation-trace'}),state('original_task_unproven'));
 assert.deepEqual(run({...done,session:'ns-neighbor'}),state('original_task_unproven'));
 assert.deepEqual(run({...done,lastTurn:{...row.lastTurn,session:'ns-neighbor'}}),state('original_task_unproven'));
 assert.deepEqual(run({...done,localTask:'nt-neighbor'}),state('original_task_unproven'));
});
test('rebind or withdrawal after read discards the candidate; only sanitized state is returned',()=>{
 for(const update of [{grantEpoch:'g-2'},{session:'ns-2'},{attempt:'try-2'},{active:false},{instance:'local-2'}]){
  let b={...pin};const out=run(done,{resolveBinding:()=>b,readLedger:frozen=>{
   assert(Object.isFrozen(frozen));assert.equal(frozen.attempt,'try-1');
   b={...b,...update};return {...row,...done};
  }});
  assert.deepEqual(out,state('binding_changed'));assert(Object.isFrozen(out));
 }
});
test('wrong owner is not read, malformed or failed evidence fails closed',()=>{
 let n=0;
 const mock=makeNodTaskSessionFixture({enabled:true,resolveBinding:()=>({...pin}),readLedger:()=>{n++;return row;}});
 assert.deepEqual(mock.inspect('owner-2','riv-1'),state('scope_unavailable'));assert.equal(n,0);
 assert.deepEqual(run({ownerRevision:1,deliveredRevision:2}),state('original_task_unproven'));
 assert.deepEqual(run({}, {readLedger:()=>{throw Error('secret path')}}),state('local_ledger_unavailable'));
 assert.deepEqual(run({waiting:null,lastTurn:asked.lastTurn}),state('wait_not_proven'));
 assert.deepEqual(run({extra:'content-is-not-a-contract-field'}),state('original_task_unproven'));
});
test('Nod correction-to-result replay: one native wait, no advance without accepted original',t=>{
 const dir=mkdtempSync(join(tmpdir(),'rivule-nod-')),file=join(dir,'coord.sqlite');
 const open=()=>{
  const db=new DatabaseSync(file);
  const j=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
  });j.prepare();return {db,...j};
 };
 let left=open();const right=open();t.after(()=>{left.db.close();right.db.close();rmSync(dir,{recursive:true,force:true});});
 const scope='synthetic-nod',original=pin.task,peer='brief-independent',merge='memo-merge';
 const owner={scope,role:'coordinator',subject:pin.owner};
 const na={scope,role:'worker',subject:'nod-seat'},pa={scope,role:'worker',subject:'brief-seat'};
 const h=x=>createHash('sha256').update(x).digest('hex');
 const write=(j,v,auth,task,type,fields={},profile)=>{
  const tx=j.append({auth,at:30+v,expectedVersion:v,command:{id:'evt-'+(v+1),task,type,...fields},profile});
  assert.equal(tx.committed,true,JSON.stringify(tx));
 };
 [[original,[]],[peer,[]],[merge,[original,peer]]].forEach(([task,requires],v)=>
  write(left,v,owner,task,'add',{capability:'verify',inputDigest:h(task),requires,allowedRegions:['us']}));
 const start=(j,v,auth,task,receipt)=>{
  const profile={worker:auth.subject,provider:'local-offline-fixture',lane:auth.subject,ready:true,authorized:true,capabilities:['verify'],dataRegions:['us']};
  write(j,v,auth,task,'claim',{worker:auth.subject,leaseMs:500},profile);
  write(j,v+1,auth,task,'begin',{fence:1},profile);
  write(j,v+2,auth,task,'acknowledged',{fence:1,receipt});
 };
 start(left,3,na,original,'native-synthetic-receipt');
 const read=()=>[left.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),left.outboxAfter(scope)];
 const frames=[];
 const take=(phase,input,expected,peerState)=>{
  const before=read();
  const out=run(input);
  assert.deepEqual(out,state(expected));
  assert.deepEqual(read(),before);
  const p=Object.fromEntries(left.projectAll(scope).cards.map(c=>[c.task,c]));
  assert.equal(p[original].state,'running');assert.equal(p[peer].state,peerState);assert.equal(p[merge].state,'blocked');
  const begins=left.outboxAfter(scope).filter(x=>x.task===original&&x.phase==='begin').length;
  assert.equal(begins,1);
  frames.push({phase,decision:out.state,peer:p[peer].state,merge:p[merge].state,begins});
 };
 take('native_wait',asked,'owner_approval_in_native_session','ready');
 take('revision_queued',{...asked,ownerRevision:3},'owner_update_queued','ready');
 start(right,6,pa,peer,'isolated-brief');
 write(right,9,pa,peer,'reported',{fence:1,receipt:'isolated-brief',artifact:h(peer)});
 write(right,10,owner,peer,'accept',{fence:1,artifact:h(peer)});
 const before=read();left.db.close();left=open();assert.deepEqual(read(),before);
 take('old_wait_retired',{...asked,ownerRevision:3,deliveredRevision:3},'superseded_wait','accepted');
 const recent={ownerRevision:3,deliveredRevision:3,lastTurn:{id:'turn-3',session:pin.session,phase:'succeeded'}};
 take('turn_only',recent,'turn_succeeded_task_still_open','accepted');
 take('result_read',{...recent,status:'done',result:{digest:h(original),ownerRevision:3,turn:'turn-3'}},
  'original_result_pending_rivule_review','accepted');
 const data=JSON.stringify(frames);
 for(const val of [pin.owner,pin.task,pin.session,pin.localTask,pin.attempt,'turn-3',h(original),'isolated-brief'])assert(!data.includes(val));
 if(process.env.RIVULE_NOD_BOARD_REPLAY==='1')console.log('RIVULE_NOD_BOARD_REPLAY:'+data);
});
