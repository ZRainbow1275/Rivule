import assert from "node:assert/strict";
import test from "node:test";
import {projectCard} from "./channel-card.mjs";

const scope={owner:"test-owner",workspace:"test-workspace",epoch:"v2"};
const notice={...scope,source:"test-zot",task:"fixture-A",event:"fixture-2",kind:"task_update",title:"第 3 章换弹"};
const qq={...notice,recipient:"test-qq",channel:"qq",delivery:"qq-A"};
const dc={...notice,recipient:"test-discord",channel:"discord",delivery:"dc-A"};
const row=(d,stage,extra={})=>({...d,stage,revision:1,confirmed:true,...extra});
const fixture={notice,context:scope,identities:[{...notice,name:"Zot"}],policies:[{...notice,mode:"task_updates"}],deliveries:[qq,dc],evidence:[],routes:[{...notice,path:"/tasks/fixture_A"}]};
const run=(extra={})=>projectCard({...fixture,...extra});
test("QQ plain text and Discord display the same source, task and action",()=>{
  const [a,b]=run(); assert.equal(a.taskBody,b.taskBody.title);
  assert.equal(a.taskBody,"Zot｜第 3 章换弹｜有新进展"); assert.deepEqual(a.action,b.action);
  assert.equal(a.action.label,"查看原单"); assert.deepEqual(b.taskBody.allowedMentions,{parse:[]});
});
test("transport, actual receipt and reply verification advance independently",()=>{
  const [a,b]=run({evidence:[row(qq,"transport"),row(qq,"received"),row(dc,"transport")]});
  assert.deepEqual(a.statuses,{"发送回执":"已确认","实收确认":"已确认","回传核对":"待核对"});
  assert.deepEqual(b.statuses,{"发送回执":"已确认","实收确认":"待核对","回传核对":"待核对"});
  const [c]=run({evidence:[row(qq,"returned")]});
  assert.deepEqual(c.statuses,{"发送回执":"待核对","实收确认":"待核对","回传核对":"已确认"});
});
test("other accounts, channels, events and permissions do not borrow evidence",()=>{
  const [a,b]=run({evidence:[row(qq,"received",{recipient:"other"}),row(qq,"returned",{event:"fixture-1"}),
    row(dc,"received",{channel:"qq"}),row(dc,"returned",{epoch:"v1"}),row(dc,"returned",{workspace:"other"})]});
  assert.equal(a.statuses["实收确认"],"待核对"); assert.equal(a.statuses["回传核对"],"待核对");
  assert.equal(b.statuses["实收确认"],"待核对"); assert.equal(b.statuses["回传核对"],"待核对");
});
test("a later revocation defeats late receipts in both orders",()=>{
  const lost=row(qq,"received",{revision:2,confirmed:false}), old=row(qq,"received");
  for(const evidence of [[lost,old],[old,lost]]) assert.equal(run({evidence})[0].statuses["实收确认"],"待核对");
});
test("same-revision ambiguous receipt stays unverified",()=>{
  assert.equal(run({evidence:[row(qq,"received"),row(qq,"received",{confirmed:false})]})[0].statuses["实收确认"],"待核对");
});
test("source modes work before channel rendering",()=>{
  const response={...notice,kind:"response"};
  assert.equal(run({notice:response}).length,0);
  assert.equal(run({notice:response,policies:[{...notice,mode:"all_replies"}]})[0].taskBody.includes("有新回复"),true);
});
test("no card for stale permission or ambiguous source configuration",()=>{
  assert.equal(run({context:{...scope,epoch:"v3"}}).length,0);
  assert.equal(run({identities:[...fixture.identities,{...notice,name:"Other"}]}).length,0);
});
test("malicious visible fragments do not enter mentions, links or multiline",()=>{
  const [a,b]=run({notice:{...notice,title:"@everyone <#fixed>\nhttps://example.com/x | **完成**"},
    routes:[{...notice,path:"//example.com"}]});
  assert.equal(a.action,null); assert.equal(b.action,null);
  assert.equal(/[@<>\r\n]|https?:/u.test(a.taskBody),false);
});
test("private routing or trace metadata cannot leak into task body",()=>{
  const [a,b]=run({evidence:[row(qq,"transport",{token:"some-test-secret"})]});
  assert.equal(JSON.stringify([a.taskBody,b.taskBody]).includes("test-"),false);
  assert.equal(JSON.stringify([a.taskBody,b.taskBody]).includes("some-test-secret"),false);
});
test("same-channel ambiguity never masks the other independent route",()=>{
  const [b]=run({deliveries:[qq,dc,{...qq,recipient:"other"}]});
  assert.equal(b.channel,"discord");
});
