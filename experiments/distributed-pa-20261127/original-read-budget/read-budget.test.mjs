import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { ReadBudget } from './read-budget.mjs';
const pin = (a,b,expires=100000) => ({original:a.repeat(64),scope:b.repeat(64),expires});
const reason = (a,v) => assert.deepEqual(a.reason,v);
function fixture(t,settings={}) {
  const dir=mkdtempSync(join(tmpdir(),'rivule-budget-')), db=join(dir,'fixture.db');
  const gates=[];
  const open=()=>{const gate=new ReadBudget(db,{leaseMs:100,gapMs:10,...settings});gates.push(gate);return gate};
  t.after(()=>{gates.forEach(g=>{if(g.db.isOpen)g.close()});rmSync(dir,{recursive:true,force:true})});
  return open;
}
test('unknown original cannot acquire permission',t=>{
  const g=fixture(t)(); reason(g.begin(pin('1','a').original,0),'unknown-original');
});
test('registered pin is immutable and cannot extend its retention on restart',t=>{
  const open=fixture(t), g=open(), x=pin('1','a',80);
  g.register(x,0); g.close();
  const h=open();reason(h.register(x,2),'already-registered');
  reason(h.register({...x,expires:1000},3),'original-pin-conflict');
  reason(h.register({...x,scope:'b'.repeat(64)},4),'original-pin-conflict');
  reason(h.begin(x.original,80),'expired');
});
test('two connections cannot issue two reads for one original',t=>{
  const open=fixture(t), g=open(), h=open(), x=pin('1','a');
  g.register(x,0);assert.equal(g.begin(x.original,0).token,1);
  reason(h.begin(x.original,10),'read-in-flight');
  assert.equal(h.finish(x.original,1,'temporary',20).action,'recorded');
  reason(g.finish(x.original,1,'observed',21),'stale-read');
});
test('separate originals of one scope serialize; other scope proceeds',t=>{
  const open=fixture(t), g=open(), h=open();
  const [a,b,c]=[pin('1','a'),pin('2','a'),pin('3','b')];
  [a,b,c].forEach(x=>g.register(x,0));
  g.begin(a.original,0);
  reason(h.begin(b.original,3),'scope-gap');
  reason(h.begin(b.original,12),'scope-read-in-flight');
  assert.equal(h.begin(c.original,12).action,'read-original-fixture');
});
test('rate limit survives restart and covers other originals of that scope only',t=>{
  const open=fixture(t), g=open();
  const [a,b,c]=[pin('1','a'),pin('2','a'),pin('3','b')];
  [a,b,c].forEach(x=>g.register(x,0));
  g.begin(a.original,0);g.finish(a.original,1,'rate-limited',20,{retryMs:3600});g.close();
  const h=open();
  assert.deepEqual(h.begin(b.original,21),{action:'none',reason:'scope-rate-limit',after:3620});
  assert.equal(h.begin(c.original,22).action,'read-original-fixture');
  assert.equal(h.begin(b.original,3620).action,'read-original-fixture');
});
test('short Retry-After cannot bypass minimum backoff',t=>{
  const g=fixture(t)(), a=pin('1','a'), b=pin('2','a');
  g.register(a,0);g.register(b,0);g.begin(a.original,0);
  g.finish(a.original,1,'rate-limited',2,{retryMs:1});
  assert.equal(g.begin(b.original,12).after,1002);
});
test('auth lost pauses same scope across cold open',t=>{
  const open=fixture(t),g=open(),a=pin('1','a'),b=pin('2','a');
  g.register(a,0);g.register(b,0);g.begin(a.original,0);
  g.finish(a.original,1,'auth-required',10);g.close();
  reason(open().begin(b.original,9999),'auth-required');
});
test('evidence conflict stops only the implicated original',t=>{
  const g=fixture(t)(),a=pin('1','a'),b=pin('2','a');
  g.register(a,0);g.register(b,0);g.begin(a.original,0);g.finish(a.original,1,'conflict',5);
  reason(g.begin(a.original,10),'evidence-conflict');
  assert.equal(g.begin(b.original,10).action,'read-original-fixture');
});
test('expired lease is charged and late success cannot replace new read',t=>{
  const open=fixture(t),g=open(),a=pin('1','a');g.register(a,0);
  g.begin(a.original,0);g.close();const h=open();
  assert.equal(h.begin(a.original,100).token,2);
  reason(h.finish(a.original,1,'observed',101),'stale-read');
  assert.equal(h.finish(a.original,2,'temporary',102).action,'recorded');
  assert.equal(h.begin(a.original,202).after,2102);
});
test('attempt limit survives restart even if all readers crashed',t=>{
  const open=fixture(t,{maxAttempts:2}),g=open(),a=pin('1','a');g.register(a,0);
  g.begin(a.original,0);g.begin(a.original,100);g.close();
  reason(open().begin(a.original,200),'budget-exhausted');
});
test('lease is clamped by retention and result at boundary is stale',t=>{
  const g=fixture(t)(),a=pin('1','a',20);g.register(a,0);
  assert.equal(g.begin(a.original,0).leaseUntil,20);
  reason(g.finish(a.original,1,'observed',20),'stale-read');
  reason(g.begin(a.original,20),'expired');
});
test('clock rollback persists as fail-closed across restart',t=>{
  const open=fixture(t),g=open(),a=pin('1','a');g.register(a,10);
  g.begin(a.original,11);g.close();
  const h=open();reason(h.finish(a.original,1,'observed',10),'clock-regressed');
  assert.equal(h.finish(a.original,1,'observed',11).action,'recorded');
});
test('malformed pin, timing or observation fails closed',t=>{
  const g=fixture(t)(),a=pin('1','a');assert.throws(()=>g.register({...a,original:'not a fixture pin'},0));
  assert.throws(()=>g.register(a,NaN));g.register(a,0);g.begin(a.original,0);
  assert.throws(()=>g.finish(a.original,1,'new-task',1));
  assert.throws(()=>g.finish(a.original,1,'rate-limited',1,{retryMs:-1}));
  assert.equal(g.finish(a.original,1,'observed',1).action,'recorded');
});
test('another connection cannot replenish lifetime budget by changing configuration',t=>{
  const open=fixture(t,{maxAttempts:2}),g=open();
  const db=g.db.location();
  assert.throws(()=>new ReadBudget(db,{leaseMs:100,gapMs:10,maxAttempts:3}),/policy mismatch/);
});
test('8 workers released at the same instant produce one lease',async t=>{
  const open=fixture(t),g=open(),a=pin('1','a'),b=pin('2','a');
  g.register(a,0);g.register(b,0);
  const barrier=new SharedArrayBuffer(4), bit=new Int32Array(barrier);
  const url=new URL('./read-budget.mjs',import.meta.url).href;
  const script=`
    import { parentPort,workerData } from 'node:worker_threads';
    const {ReadBudget}=await import(workerData.url);
    const g=new ReadBudget(workerData.path,{leaseMs:100,gapMs:10});
    const bit=new Int32Array(workerData.barrier);
    parentPort.postMessage('ready');
    Atomics.wait(bit,0,0,4000);
    parentPort.postMessage(g.begin(workerData.original,0));
    g.close();
  `;
  const workers=Array.from({length:8},(_,i)=>new Worker(script,{eval:true,workerData:{
    url,path:g.db.location(),barrier,original:[a,b][i%2].original}}));
  t.after(()=>Promise.all(workers.map(w=>w.terminate())));
  const started=workers.map(w=>new Promise((resolve,reject)=>{
    const onMessage=m=>{if(m==='ready'){w.off('message',onMessage);resolve()}};
    w.on('message',onMessage);w.once('error',reject);
  }));
  const results=workers.map(w=>new Promise((resolve,reject)=>{
    w.on('message',m=>{if(m!=='ready')resolve(m)});w.once('error',reject);
  }));
  await Promise.all(started);
  Atomics.store(bit,0,1);Atomics.notify(bit,0,8);
  const rc=await Promise.all(results);
  assert.equal(rc.filter(m=>m.action==='read-original-fixture').length,1);
  assert.equal(rc.filter(m=>m.reason==='read-in-flight'||m.reason==='scope-gap').length,7);
});
