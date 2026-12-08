import assert from "node:assert/strict";
import test from "node:test";
import {project} from "./picker.mjs";

const scope={owner:"owner-A",workspace:"ws-A"};
const directory=[{id:"zot",name:"Zot"},{id:"muse",name:"Muse",dispatch:true},{id:"cue",name:"Cue"}];
const row=(extra={})=>({...scope,provider:"zot",account:"seat-A",cap:"relay",rev:1,kind:"verified",expires:200,...extra});
const run=(trustedEvidence=[],extra={})=>project({scope,directory,trustedEvidence,now:100,...extra});
test("catalog or old task entries are not active sources",()=>{
  const x=run([row({kind:"history",cap:"dispatch"}),row({owner:"owner-B"})]);
  assert.equal(x.explore.length,3); assert.equal(x.picker.relay.length,0); assert.equal(x.picker.dispatch.length,0);
  assert.equal(x.explore.find(i=>i.id==="muse").status,"待验证");
});
test("verified relay does not grant read or dispatch",()=>{
  const x=run([row()]); assert.equal(x.picker.relay[0].name,"Zot"); assert.equal(x.picker.read.length,0); assert.equal(x.picker.dispatch.length,0);
});
test("separate read verification never opens dispatch",()=>{
  const x=run([row({cap:"read"})],{phase:"dispatch-lab"}); assert.equal(x.picker.read.length,1); assert.equal(x.picker.dispatch.length,0);
});
test("verified dispatch is only listed in explicit experimental phase",()=>{
  const grants=[row({cap:"dispatch"})];
  assert.equal(run(grants).picker.dispatch.length,0);
  assert.equal(run(grants,{phase:"dispatch-lab"}).picker.dispatch.length,1);
});
test("disconnect with late stale verification does not restore source",()=>{
  const revoke=row({kind:"revoked",rev:2});
  for(const stream of [[revoke,row()],[row(),revoke]]) {
    const x=run(stream); assert.equal(x.picker.relay.length,0); assert.equal(x.explore[0].status,"待验证");
  }
});
test("same-revision conflict is closed regardless of event order",()=>{
  const revoke=row({kind:"revoked"});
  assert.equal(run([revoke,row()]).picker.relay.length,0); assert.equal(run([row(),revoke]).picker.relay.length,0);
  assert.equal(run([row({expires:190}),row()]).picker.relay.length,0);
});
test("new verified revision restores only the authenticated account and scope",()=>{
  const x=run([row({rev:2,kind:"revoked"}),row({rev:3}),row({workspace:"ws-B",account:"seat-B",rev:4})]);
  assert.deepEqual(x.picker.relay.map(r=>r.account),["seat-A"]);
});
test("expires exactly at deadline even if first open is after a cold start",()=>{
  assert.equal(run([row()],{now:200}).picker.relay.length,0); assert.equal(run([row()],{now:199}).picker.relay.length,1);
});
test("revocation is isolated by provider, account and capability",()=>{
  const x=run([row(),row({cap:"read"}),row({account:"seat-B"}),row({provider:"muse"}),row({rev:2,kind:"revoked"})]);
  assert.equal(x.picker.read.length,1); assert.deepEqual(x.picker.relay.map(g=>g.account),["seat-B","seat-A"]);
});
test("absent catalog and incomplete trust scope fail safely",()=>{
  assert.equal(run([row({provider:"unknown"})]).picker.relay.length,0);
  assert.throws(()=>run([row()],{scope:{owner:"owner-A"}}),TypeError);
});
