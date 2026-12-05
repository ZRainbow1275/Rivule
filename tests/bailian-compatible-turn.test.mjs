import assert from 'node:assert/strict';
import test from 'node:test';
import {BailianCompatibleTurn} from '../adapter/bailian-compatible-turn-lab.mjs';
const b={account:'private',workspace:'ws_local',region:'cn-beijing',agent:'agent_main',session:'sess_origin',turn:'turn_original'};
const d=status=>({object:'agent.session.turn',id:b.turn,session_id:b.session,agent_id:b.agent,subagent_id:null,status});
const read=(a,r,code=200)=>a.receive(a.prepare(b),code,r);
test('builds one regional read only, refuses malformed scope and secret-free output',()=>{
 const a=new BailianCompatibleTurn(b);assert.deepEqual(a.prepare(b),{method:'GET',url:'https://ws_local.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/agents/sessions/sess_origin/turns/turn_original'});
 for(const k of Object.keys(b))assert.throws(()=>a.prepare({...b,[k]:'other'}));
 assert.throws(()=>new BailianCompatibleTurn({...b,workspace:'ws_local/../../'}));
});
test('all persisted root statuses, including waiting as inspect-only',()=>{
 const a=new BailianCompatibleTurn(b);
 for(const stage of ['in_progress','waiting','in_progress','completed'])assert.equal(read(a,d(stage)),'matched');
 assert.deepEqual(a.snapshot(),{lastRootStage:'completed',read:'matched',terminal:'completed',approval:'unchanged',artifact:'unverified',delivery:'unchanged'});
 const c=new BailianCompatibleTurn(b);read(c,d('waiting'));assert.equal(c.snapshot().approval,'inspect-original');
 for(const s of ['failed','cancelled']){const t=new BailianCompatibleTurn(b);assert.equal(read(t,d(s)),'matched');assert.equal(t.snapshot().terminal,s);}
});
test('an idle session, SSE queued or child completion does not complete root',()=>{
 const a=new BailianCompatibleTurn(b);read(a,d('waiting'));
 assert.equal(read(a,{object:'agent.session',status:'idle'}),'unbound-root-response');
 assert.equal(read(a,d('queued')),'status-unconfirmed');
 assert.equal(read(a,{...d('completed'),subagent_id:'subagent_one'}),'unbound-root-response');
 assert.equal(a.snapshot().lastRootStage,'waiting');
});
test('unknown turn, expired auth or wrong hierarchy leave accepted snapshot intact',()=>{
 const a=new BailianCompatibleTurn(b);read(a,d('in_progress'));
 for(const code of [401,403,404,429,500])assert.equal(read(a,d('completed'),code),'read-unconfirmed');
 for(const k of ['id','session_id','agent_id'])assert.equal(read(a,{...d('completed'),[k]:'other'}),'unbound-root-response');
 assert.equal(a.snapshot().lastRootStage,'in_progress');assert.equal(a.snapshot().terminal,null);
});
test('out-of-order polls cannot rewind; differing terminal is surfaced, not overwritten',()=>{
 const a=new BailianCompatibleTurn(b),old=a.prepare(b);read(a,d('completed'));
 assert.equal(a.receive(old,200,d('in_progress')),'stale');
 assert.equal(read(a,d('cancelled')),'conflicting-terminal');
 assert.equal(a.snapshot().terminal,'completed');
});
test('retains no content, reason, errors, IDs or usage counters in normalized board record',()=>{
 const a=new BailianCompatibleTurn(b);
 read(a,{...d('failed'),content:'private',error:{message:'private'},usage:{output_tokens:900}});
 assert.doesNotMatch(JSON.stringify(a.snapshot()),/private|900|turn_original|sess_origin/);
});
