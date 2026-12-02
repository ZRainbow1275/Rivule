import {strict as A} from 'node:assert';
import {test} from 'node:test';
import {bindMcpRead,describeMcpRead,projectMcpRead,reconcileMcpRead} from '../adapter/mcp-readback-projection.mjs';
const cap = {'io.modelcontextprotocol/tasks':{}};
const mk = (mode,over={})=>bindMcpRead({mode,route:'local-grant-1',taskId:'fixture-handle',negotiatedVersion:mode==='legacy'?'2025-11-25':'2026-07-28',serverCapabilities:mode==='legacy'?{tasks:{}}:{extensions:cap},...over});
const legacy=mk('legacy'), ext=mk('extension');
const base={taskId:'fixture-handle',status:'working',createdAt:'2026-11-25T10:00:00Z',lastUpdatedAt:'2026-11-25T10:00:01Z'};
function packet(flavor,over={},props={}){
 return {jsonrpc:'2.0',id:'r1',result:{...base,...(flavor==='legacy'?{ttl:60000}:{ttlMs:60000,resultType:'complete'}),...over},...props};
}
const ctx={route:'local-grant-1',reference:'r1'};
test('mere MCP tools, crossed advertisements and unknown profiles do not establish task support',()=>{
 A.equal(mk('legacy',{serverCapabilities:{tools:{},extensions:cap}}),null);
 A.equal(mk('extension',{serverCapabilities:{tasks:{}}}),null);
 A.equal(mk('extension',{negotiatedVersion:'2025-11-25'}),null);
 A.equal(mk('extension',{negotiatedVersion:'unreviewed'}),null);
});
test('the local descriptor targets only tasks/get; extension binds headers to the exact task',()=>{
 for(const b of [ext,legacy])A.deepEqual(describeMcpRead(b,'r1').request,{jsonrpc:'2.0',id:'r1',method:'tasks/get',params:{taskId:'fixture-handle'}});
 A.deepEqual(describeMcpRead(ext,'r1').headers,{'Mcp-Method':'tasks/get','Mcp-Name':'fixture-handle'});
 A.deepEqual(describeMcpRead(legacy,'r1').headers,{});
});
test('per-grant route, RPC correlation and task are all checked',()=>{
 A.equal(projectMcpRead(ext,packet('ext'),{...ctx,route:'local-grant-2'}).kind,'wrong-route');
 A.equal(projectMcpRead(ext,packet('ext',{}, {id:'late-previous'}),ctx).kind,'invalid-receipt');
 A.equal(projectMcpRead(ext,packet('ext',{taskId:'other-task'}),ctx).kind,'wrong-task-or-shape');
});
test('legacy completion carries no result; extension validates its distinct shape',()=>{
 const p=projectMcpRead(legacy,packet('legacy',{status:'completed'}),ctx);
 A.equal(projectMcpRead(ext,packet('ext',{resultType:'task'}),ctx).kind,'wrong-dialect');
 A.equal(p.row.artifact,'separate-read-unverified');
 A.equal(projectMcpRead(ext,packet('legacy'),ctx).kind,'wrong-dialect');
 A.equal(projectMcpRead(legacy,packet('ext'),ctx).kind,'wrong-dialect');
 A.equal(projectMcpRead(ext,packet('ext',{status:'completed'}),ctx).kind,'wrong-task-or-shape');
});
test('input and result content never leak to board state; embedded tool error is not a deliverable',()=>{
 const raw={secret:'DO-NOT-PRINT',url:'https://example.test/private'};
 for(const [wire,artifact] of [
   [{status:'completed',result:raw},'present-not-reviewed'],
   [{status:'completed',result:{...raw,isError:true}},'tool-reported-error'],
   [{status:'input_required',inputRequests:raw},'none'],
   [{status:'failed',error:raw},'none'],
 ]){
   const e=projectMcpRead(ext,packet('ext',{...wire,statusMessage:raw.secret,_meta:raw}),ctx);
   A.equal(e.row.artifact,artifact);
   const json=JSON.stringify(e);
   for(const marker of [raw.secret,raw.url,ext.taskId,ctx.route])A.ok(!json.includes(marker));
 }
});
test('a successfully read working record, and not-found or access failure, never prove liveness or failure',()=>{
 const old=projectMcpRead(ext,packet('ext'),ctx).row;
 for(const code of [-32601,-32602,-32001]){
  const e=projectMcpRead(ext,{jsonrpc:'2.0',id:'r1',error:{code,message:'untrusted'}},ctx);
  A.deepEqual(reconcileMcpRead(old,e),{row:old,read:'unavailable'});
 }
 A.deepEqual(Object.keys(old).sort(),['artifact','creation','status','update']);
});
test('drops late packets and conflicting terminal responses; identical terminal remains idempotent',()=>{
 const first=projectMcpRead(ext,packet('ext'),ctx);
 const finish=projectMcpRead(ext,packet('ext',{status:'completed',result:{},lastUpdatedAt:'2026-11-25T10:00:02Z'}),ctx);
 const later=projectMcpRead(ext,packet('ext',{status:'working',lastUpdatedAt:'2026-11-25T10:00:03Z'}),ctx);
 A.equal(reconcileMcpRead(first.row,finish).read,'observed');
 A.equal(reconcileMcpRead(finish.row,first).read,'conflicting-snapshot');
 A.equal(reconcileMcpRead(finish.row,later).read,'conflicting-snapshot');
 A.equal(reconcileMcpRead(finish.row,finish).read,'observed');
});
test('accepts an input round trip with new timestamps; rejects reused handles or contradictory equal-time packets',()=>{
 const waiting=projectMcpRead(ext,packet('ext',{status:'input_required',inputRequests:{}}),ctx);
 const same=projectMcpRead(ext,packet('ext'),ctx);
 const newer=projectMcpRead(ext,packet('ext',{lastUpdatedAt:'2026-11-25T10:00:02Z'}),ctx);
 const reused=projectMcpRead(ext,packet('ext',{createdAt:'2026-11-25T10:00:01Z',lastUpdatedAt:'2026-11-25T10:00:02Z'}),ctx);
 A.equal(reconcileMcpRead(waiting.row,same).read,'conflicting-snapshot');
 A.equal(reconcileMcpRead(waiting.row,newer).read,'observed');
 A.equal(reconcileMcpRead(waiting.row,reused).read,'conflicting-snapshot');
});
