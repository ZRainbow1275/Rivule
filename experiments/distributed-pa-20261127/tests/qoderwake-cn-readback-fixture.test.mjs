import test from 'node:test';import a from 'node:assert/strict';
import {createQoderWakeCnReadback,projectQoderWakeCnNotification} from '../adapter/qoderwake-cn-readback-fixture.mjs';
const x={owner:'fixture-owner',seat:'fixture-cn',task:'fixture-task',attempt:'fixture-1',epoch:1,region:'cn-fixture',account:'fixture-acct',
 automation:'fixture-auto',conversation:'fixture-same-session',dispatchWitness:'fixture-accepted-1'};
const witness={...x,runId:'fixture-original',waker:'fixture-waker',authority:'fixture-verified-invoke-to-run'};
const row={runId:'fixture-original',waker:'fixture-waker',source:'api',status:'success'};
const scenario=(o={})=>{const ledger=[];const g=createQoderWakeCnReadback({enabled:true,bindingFor:()=>x,originalWitness:()=>witness,readRun:q=>{ledger.push(q);return row;},...o});
 return {g,ledger,go:()=>g.inspect(x.owner,x.seat,x.task)};};
test('disabled, without transport even present',async()=>a.equal((await createQoderWakeCnReadback().inspect()).state,'disabled'));
test('HTTP acceptance and reused context are insufficient and do not use newest run',async()=>{
 const t=scenario({originalWitness:()=>null});a.equal((await t.go()).state,'original_run_unmapped_keep_dispatch');a.equal(t.ledger.length,0);
 a.equal(t.g.send,undefined);a.equal(t.g.retry,undefined);a.equal(t.g.cancel,undefined);
});
test('two abstract runs under same session: exact first read only, status still requires artifact',async()=>{
 const t=scenario();a.equal((await t.go()).state,'provider_done_artifact_required');a.equal(t.ledger.length,1);
 a.equal(t.ledger[0].runId,'fixture-original');a.equal(t.g.accept,undefined);
 const swapped=scenario({readRun:()=>({...row,runId:'fixture-second'})});
 a.equal((await swapped.go()).state,'original_run_unavailable_keep_dispatch');
});
test('related later attempt, stale proof or different Waker gives no positive status',async()=>{
 const t=scenario({originalWitness:()=>({...witness,attempt:'fixture-2',runId:'fixture-second'})});a.equal((await t.go()).state,'original_run_unmapped_keep_dispatch');a.equal(t.ledger.length,0);
 const w=scenario({readRun:()=>({...row,waker:'fixture-other'})});a.equal((await w.go()).state,'original_run_unavailable_keep_dispatch');
});
test('not visible on another seat; no synthetic reads',async()=>{
 const t=scenario();a.deepEqual(await t.g.inspect(x.owner,'fixture-other',x.task),{state:'unavailable'});a.equal(t.ledger.length,0);
});
test('rebind or witness withdrawal during the read denies a stale positive',async()=>{
 let b=x;const t=scenario({bindingFor:()=>b,readRun:()=>{b={...x,epoch:2};return row;}});a.equal((await t.go()).state,'unavailable');
 let proof=witness;const u=scenario({originalWitness:()=>proof,readRun:()=>{proof=null;return row;}});
 a.equal((await u.go()).state,'unavailable');
});
test('native fallback latest-result and output fields never become metadata',async()=>{
 for(const r of [{...row,source:'cli'},{...row,prompt:'sample'},[{...row}]]){
  const t=scenario({readRun:()=>r});a.equal((await t.go()).state,'original_run_unavailable_keep_dispatch');
 }
});
test('parallel repeat single flight before a verified exact read returns',async()=>{
 let resolve,entered;const hit=new Promise(r=>entered=r),wait=new Promise(r=>resolve=r);
 const t=scenario({readRun:async()=>{entered();await wait;return row;}});const p=t.go();await hit;
 a.equal((await t.go()).state,'lookup_in_progress');resolve();a.equal((await p).state,'provider_done_artifact_required');
});
test('connected QQ is not per-task receipt, and plain first line on both channels names execution source',()=>{
 const n='fixture-message-x',d={notification:n,channel:'discord',actor:'qoderwake-cn',actualDelivery:true};
 const q=projectQoderWakeCnNotification({notification:n,connection:{qq:true,discord:true},receipts:[d,{...d,channel:'qq',notification:'fixture-other'}]});
 a.deepEqual([q.qq.connected,q.qq.received,q.discord.received],[true,false,true]);
 a.equal(q.qq.firstLine,'来源：QoderWake CN');a.equal(q.discord.firstLine,q.qq.firstLine);
 const next=projectQoderWakeCnNotification({notification:n,connection:{qq:true,discord:true},receipts:[d,{...d,channel:'qq'}]});
 a.equal(next.qq.received,true);
});
