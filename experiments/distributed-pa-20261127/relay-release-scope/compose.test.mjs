import assert from "node:assert/strict";
import test from "node:test";
import {compose} from "./compose.mjs";
const context={owner:"fixture",workspace:"lab",epoch:"e2"};
const n={...context,provider:"zot",source:"z1",account:"private-seat-A",task:"t1",event:"e1",kind:"task_update",title:"第三章换弹"};
const card={notice:n,identities:[{...n,name:"Zot"}],policies:[{...n,mode:"task_updates"}],
  deliveries:["qq","discord"].map(channel=>({...n,channel,recipient:"private-test",delivery:channel+"-tmp"})),
  evidence:[],routes:[{...n,path:"/tasks/test_01"}]};
const g=(cap,extra={})=>({...n,cap,rev:1,kind:"verified",expires:150,...extra});
const fixture={context,directory:[{id:"zot",name:"Zot"},{id:"cue",name:"Cue"}],
  trustedEvidence:[g("relay"),g("read")],registrations:[n],history:[{...n,historyAllowed:true,body:"private-history"}],
  cards:[card],now:100};
const run=(extra={})=>compose({...fixture,...extra});
test("QQ and Discord join the same verified source and original",()=>{
  const x=run();assert.equal(x.cards.length,2);assert.equal(x.cards[0].taskBody,x.cards[1].taskBody.title);
  assert.deepEqual(x.cards[0].action,x.cards[1].action);assert.equal(x.picker.dispatch.length,0);
  assert.deepEqual(x.explore.map(i=>i.status),["已连接","待验证"]);
});
test("relay-only still shows the card, independently revoked read removes the action",()=>{
  const x=run({trustedEvidence:[g("relay"),g("read"),g("read",{rev:2,kind:"revoked"})]});
  assert.equal(x.cards.length,2);assert.equal(x.cards[0].action,null);
});
test("revoking relay removes live cards, historical source index survives with no old body",()=>{
  const x=run({trustedEvidence:[g("relay",{rev:2,kind:"revoked"}),g("relay")]});
  assert.equal(x.cards.length,0);assert.equal(x.picker.relay.length,0);
  assert.deepEqual(x.historical,[{name:"Zot",availability:"历史"}]);
  assert.equal(JSON.stringify(x).includes("private-history"),false);
});
test("higher revision from a previous epoch cannot resurrect a connection",()=>{
  const x=run({trustedEvidence:[g("relay",{epoch:"e1",rev:99})]});
  assert.equal(x.cards.length,0);assert.equal(x.picker.relay.length,0);
});
test("a grant to a different account on same provider does not authorize the card",()=>{
  const x=run({trustedEvidence:[g("relay",{account:"different-seat"})]});
  assert.equal(x.cards.length,0);assert.equal(x.picker.relay.length,1);
  assert.equal(x.historical[0].availability,"历史");
});
test("ambiguous or missing binding, and a catalog label alone, are not recognized sources",()=>{
  const x=run({registrations:[n,{...n,account:"other"}]});
  assert.equal(x.cards.length,0); assert.equal(run({registrations:[]}).cards.length,0);
});
test("history is owner/workspace scoped and explicit",()=>{
  const x=run({history:[{...n,historyAllowed:false},{...n,workspace:"other",historyAllowed:true}]});
  assert.equal(x.historical.length,0);assert.equal(x.cards.length,2);
  assert.equal(JSON.stringify(x).includes("private-seat-A"),false);
});
test("late notice or deadline rejects the stale live card",()=>{
  assert.equal(run({now:150}).cards.length,0);
  assert.equal(run({cards:[{...card,notice:{...n,epoch:"e1"}}]}).cards.length,0);
});
