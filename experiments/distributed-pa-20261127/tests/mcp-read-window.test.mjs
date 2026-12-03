import test from 'node:test';
import assert from 'node:assert/strict';
import {createMcpReadWindow as window} from '../adapter/mcp-read-window.mjs';
const legacy = {mode:'legacy',route:'demo-route',taskId:'demo-task',negotiatedVersion:'2025-11-25',serverCapabilities:{tasks:{}}};
const ext = {...legacy,mode:'extension',negotiatedVersion:'2026-07-28',serverCapabilities:{extensions:{'io.modelcontextprotocol/tasks':{}}}};
function ok(i,{mode='legacy', status='working',update='2026-12-02T00:01:00Z'}={}) {
  const ttl = mode==='legacy'?{ttl:null}:{ttlMs:null,resultType:'complete'};
  return {httpStatus:200,receipt:{jsonrpc:'2.0',id:i.request.id,result:{
    taskId:'demo-task',status,createdAt:'2026-12-02T00:00:00Z',lastUpdatedAt:update,...ttl,
    ...(mode==='extension' && status==='completed'?{result:{content:[{type:'text',text:'private synthetic body'}]}}:{})
  }}};
}
const read = (w,opts) => { const p=w.open(); w.receive(p.ticket,ok(p,opts)); return p; };
test('legacy session-bound 404 freezes historical row and requires explicit reconnect',()=>{
  const w=window(legacy,{sessionBound:true}); read(w);
  const p=w.open(); assert.equal(w.open(),null);
  w.receive(p.ticket,{httpStatus:404}); assert.equal(w.open(),null);
  assert.deepEqual([w.snapshot().phase,w.snapshot().read,w.snapshot().row.status],['needs-reconnect','unavailable','working']);
  for (const invalid of [ext,{...legacy,taskId:'new'},{...legacy,route:'another'},{...legacy,serverCapabilities:{}}])
    assert.equal(w.reconnect(invalid),false);
  assert.equal(w.reconnect(legacy),true);
  assert.equal(w.snapshot().read,'unavailable');
  read(w,{status:'completed',update:'2026-12-02T00:02:00Z'});
  assert.equal(w.snapshot().row.artifact,'separate-read-unverified');
});
test('late body ignored after reconnect, even when its claimed timestamp is newer',()=>{
  const w=window(legacy); const old=w.open(); w.disconnect(); assert.ok(w.reconnect(legacy));
  const fresh=w.open(); w.receive(fresh.ticket,ok(fresh));
  assert.equal(w.receive(old.ticket,ok(fresh,{status:'completed',update:'2026-12-02T00:02:00Z'})),'ignored');
  assert.equal(w.snapshot().row.status,'working');
});
test('same JSON-RPC id does not merge independent windows',()=>{
  const one=window(legacy), two=window(legacy);
  const a=one.open(), b=two.open(); assert.equal(a.request.id,b.request.id);
  assert.equal(two.receive(a.ticket,ok(a)),'ignored');
  assert.equal(two.receive(b.ticket,ok(b)),'handled');
});
test('403 or local revoke removes projection and discards in-flight results',()=>{
  for(const action of ['401','403','local']){
    const w=window(legacy);read(w);const p=w.open();
    if(action==='local')w.revoke(); else w.receive(p.ticket,{httpStatus:Number(action)});
    assert.deepEqual(w.snapshot(),{phase:'revoked',read:'access-ended',row:null});
    assert.equal(w.receive(p.ticket,ok(p)),'ignored');assert.equal(w.reconnect(legacy),false);assert.equal(w.open(),null);
  }
});
test('stateless 404 for both eras does not imply a legacy session reset',()=>{
  for(const config of [legacy,ext]){
    const w=window(config);read(w,{mode:config.mode});const p=w.open();
    w.receive(p.ticket,{httpStatus:404});
    assert.equal(w.snapshot().row.status,'working');assert.equal(w.snapshot().read,'unavailable');
    assert.ok(w.open());
  }
  assert.equal(window(ext,{sessionBound:true}),null);
});
test('extension completion does not leak response body or request identifiers',()=>{
  const w=window(ext);
  read(w,{mode:'extension',status:'completed'});
  const v=w.snapshot(); assert.equal(v.row.artifact,'present-not-reviewed');
  v.row.status='working';
  assert.equal(w.snapshot().row.status,'completed');
  assert.doesNotMatch(JSON.stringify(w.snapshot()),/demo-route|demo-task|private synthetic body|request|headers/);
});
test('an older terminal event after reconnect is still rejected',()=>{
  const w=window(legacy);read(w,{update:'2026-12-02T00:03:00Z'});
  w.disconnect();assert.ok(w.reconnect(legacy));
  read(w,{status:'completed',update:'2026-12-02T00:02:00Z'});
  assert.equal(w.snapshot().read,'conflicting-snapshot');
  assert.equal(w.snapshot().row.status,'working');
});
