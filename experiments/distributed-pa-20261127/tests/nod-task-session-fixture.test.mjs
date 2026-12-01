import test from 'node:test';
import assert from 'node:assert/strict';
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
