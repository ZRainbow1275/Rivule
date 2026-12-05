import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDirectLineReadback} from '../adapter/direct-line-readback-lab.mjs';
const scope={tenant:'tenant-synthetic',region:'europe',workspace:'test-room',conversationId:'preview/eu/abc',agentId:'bot-1',taskId:'rv-1',originalActivityId:'sent-x'};
const activity=(id,more={})=>({id,conversation:{id:scope.conversationId},channelId:'directline',from:{id:scope.agentId},type:'message',text:'fixture-message-not-retained',...more});
const ok=(activities=[],watermark)=>({status:200,body:{activities,watermark}});
function ctx(fn){
 const dir=mkdtempSync(join(tmpdir(),'rivule-directline-')),path=join(dir,'relay.sqlite'),opened=[];
 const open=changes=>{const r=openDirectLineReadback({path,scope:{...scope,...changes}});opened.push(r);return r;};
 try{fn(open,path);}finally{for(const r of opened)r.close();rmSync(dir,{recursive:true,force:true});}
}
test('persistent cursor, no resend and no retained conversation content',()=>ctx((open,p)=>{
 const first=open();assert.equal(first.plan().watermark,null);
 const s=first.apply(first.plan(),ok([activity('one',{replyToId:'sent-x'})],'wm /+?='));
 assert.deepEqual(s,{status:'observed',inserted:1,more:true});
 const resumed=open();assert.equal(resumed.plan().path,'/v3/directline/conversations/preview%2Feu%2Fabc/activities?watermark=wm+%2F%2B%3F%3D');
 assert.deepEqual(resumed.view().counts,{'原消息收到回复':1});
 assert(!readFileSync(p).includes(Buffer.from('fixture-message-not-retained')));
 assert.deepEqual(Object.keys(resumed).sort(),['apply','close','plan','view']);
}));
test('null bookmark and empty reads preserve resume point and never imply completion',()=>ctx(open=>{
 const r=open();r.apply(r.plan(),ok([activity('n')],'z9'));
 for(const w of [null,undefined])assert.deepEqual(r.apply(r.plan(),ok([],w)),{status:'observed',inserted:0,more:false});
 assert.equal(r.plan().watermark,'z9');assert.equal(r.view().execution,'未从会话核验任务执行');
}));
test('duplicate pages and competing reads cannot move an opaque watermark backwards',()=>ctx(open=>{
 const a=open(),b=open(),r1=a.plan(),r2=b.plan();
 a.apply(r1,ok([activity('a')],'z9'));assert.equal(b.apply(r2,ok([activity('b')],'zz')).status,'old-page');
 assert.equal(b.apply(b.plan(),ok([activity('a'),activity('b')],'a1')).inserted,1);
 assert.equal(a.plan().watermark,'a1');assert.deepEqual(a.view().counts,{'会话有新消息':2});
}));
test('a foreign conversation or conflicting duplicate rejects the entire page and cursor',()=>ctx(open=>{
 const r=open();r.apply(r.plan(),ok([activity('a')],'cur'));
 const bad=activity('outside',{conversation:{id:'private-other-room'}});
 for(const second of [bad,activity('a',{replyToId:'sent-x'})]){
  assert.equal(r.apply(r.plan(),ok([activity('b'),second],'future')).status,'invalid-page');
  assert.equal(r.plan().watermark,'cur');assert.deepEqual(r.view().counts,{'会话有新消息':1});
 }
}));
test('scope pins tenant/region/workspace/agent/task/original activity independently',()=>ctx(open=>{
 const a=open();a.apply(a.plan(),ok([activity('a')],'mark'));
 for(const tweaks of [{tenant:'other'},{region:'global'},{workspace:'other'},{agentId:'other'},{taskId:'rv-2'},{originalActivityId:'sent-y'}]){
  const b=open(tweaks);assert.equal(b.plan().watermark,null);
  assert.equal(b.apply(a.plan(),ok()).status,'refused-scope');assert.deepEqual(b.view().counts,{});
 }
}));
test('recipient display-name collisions and typing do not establish a reply or execution',()=>ctx(open=>{
 const r=open();
 const list=[activity('copy',{from:{id:'other-id',name:'bot-1'}}),activity(null,{type:'typing'}),activity('unbound'),activity('end',{type:'endOfConversation',code:'completedSuccessfully'}),activity('handoff',{type:'event',name:'handoff.initiate'})];
 assert.equal(r.apply(r.plan(),ok(list,'1')).inserted,3);
 assert.deepEqual(r.view().counts,{'会话事件':1,'会话有新消息':1,'会话结束信号':1});
 assert.equal(r.view().execution,'未从会话核验任务执行');
 assert.equal(r.view().artifact,'未核验产物');assert.equal(r.view().notification,'未外发');
}));
test('revocation, lost conversation, throttle or ambiguous transport never advance or recreate',()=>ctx(open=>{
 const r=open();r.apply(r.plan(),ok([activity('one')],'mark'));
 const check=r.plan();
 for(const [response,out]of [[{status:401},'authorization-unavailable'],[{status:403},'authorization-unavailable'],[{status:404},'conversation-unavailable'],[{status:429},'read-limited'],[undefined,'read-unconfirmed'],[{status:503},'read-unconfirmed']]){
  assert.deepEqual(r.apply(r.plan(),response),{status:out});assert.deepEqual(r.plan(),check);
 }
}));
test('refuses mixed path and region even when caller retains the correct opaque cursor',()=>ctx(open=>{
 const r=open(),p=r.plan();
 assert.equal(r.apply({...p,region:'global'},ok()).status,'refused-scope');
 assert.equal(r.apply({...p,path:'/v3/directline/conversations/other/activities'},ok()).status,'refused-scope');
 assert.deepEqual(r.plan(),p);
}));
