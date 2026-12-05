import test from 'node:test';
import assert from 'node:assert/strict';
import {openExtensionObserver} from '../adapter/mcp-extension-poll.mjs';
const scope = {route:'cn-workspace',epoch:'epoch-2',taskId:'private-task-opaque',negotiatedVersion:'2026-07-28',
  serverCapabilities:{extensions:{'io.modelcontextprotocol/tasks':{}}}};
const a = {route:scope.route,epoch:scope.epoch,allowRead:true};
const n = Date.parse('2026-12-05T18:18:00Z');
const start = (now=n,checkpoint=null,s=scope) => openExtensionObserver({scope:s,authority:a,now,checkpoint});
const rpc = (r,extra={}) => ({jsonrpc:'2.0',id:r.request.id,result:{
  resultType:'complete',taskId:scope.taskId,status:'working',ttlMs:1,
  createdAt:new Date(n).toISOString(),lastUpdatedAt:new Date(n+1).toISOString(),...extra
}});
test('extended GET only; same task after checkpoint; longer server delay survives restart',()=>{
  const o=start(), r=o.begin(a,n); assert.equal(r.request.method,'tasks/get');
  assert.equal(r.headers['Mcp-Name'],scope.taskId);
  assert.equal(o.begin(a,n+1),null);
  assert(o.settle(a,n+10,r.token,rpc(r,{pollIntervalMs:60_000})));
  const m=start(n+5_000,o.snapshot(a)); assert.equal(m.begin(a,n+60_009),null);
  assert.equal(m.begin(a,n+60_010).request.params.taskId,scope.taskId);
});
test('running after local TTL is still a historical observation, RPC failure is not a terminal state',()=>{
  const o=start(), r=o.begin(a,n); assert(o.settle(a,n+2,r.token,rpc(r)));
  const m=o.begin(a,n+5002);
  assert.equal(o.settle(a,n+5003,m.token,{jsonrpc:'2.0',id:m.request.id,error:{code:-32602,message:'private expired detail'}}),false);
  assert.deepEqual(o.board(a),{status:'working',artifact:'none',read:'unavailable',nextAt:n+10002});
});
test('a late receipt cannot settle a newer request',()=>{
  const o=start(), r=o.begin(a,n), m=o.begin(a,n+15_000);
  assert(m); assert.equal(o.settle(a,n+15_001,r.token,rpc(r,{status:'completed',result:{}})),false);
  assert(o.settle(a,n+15_002,m.token,rpc(m)));
  assert.equal(o.board(a).status,'working');
});
test('revocation hides row and rejects receipt; newer grant cannot load the old checkpoint',()=>{
  const o=start(), r=o.begin(a,n), x={...a,epoch:'epoch-3'};
  assert.equal(o.board(x),null);
  assert.equal(o.settle(x,n+1,r.token,rpc(r)),false);
  assert.equal(openExtensionObserver({scope:{...scope,epoch:x.epoch},authority:x,now:n+2,checkpoint:o.snapshot(a)}),null);
});
test('completion with a tool error exposes no raw content and stops native polling',()=>{
  const o=start(), r=o.begin(a,n);
  assert(o.settle(a,n+2,r.token,rpc(r,{status:'completed',result:{isError:true,content:['private email and output']}})));
  assert.deepEqual(o.board(a),{status:'completed',artifact:'tool-reported-error',read:'observed',nextAt:null});
  assert.equal(o.begin(a,n+100000),null);
});
test('extension is explicit and an input request never becomes a tool call or response',()=>{
  assert.equal(start(n,null,{...scope,negotiatedVersion:'2025-11-25'}),null);
  const o=start(), r=o.begin(a,n);
  assert(o.settle(a,n+2,r.token,rpc(r,{status:'input_required',inputRequests:{k:{method:'elicitation/create',params:{message:'private prompt'}}}})));
  assert.deepEqual(Object.keys(o).sort(),['begin','board','settle','snapshot']);
  assert(!JSON.stringify(o.board(a)).includes('private'));
  assert.equal(o.begin(a,n+5002).request.method,'tasks/get');
});
test('clock rollback fails closed; a conflicting result does not shorten original cooldown',()=>{
  const o=start(), r=o.begin(a,n);
  assert.equal(o.begin(a,n-1),null);
  assert(o.settle(a,n+2,r.token,rpc(r,{pollIntervalMs:10000,lastUpdatedAt:new Date(n+5).toISOString()})));
  assert.equal(start(n+1,o.snapshot(a)),null);
  const m=o.begin(a,n+10002);
  assert.equal(o.settle(a,n+10003,m.token,rpc(m,{pollIntervalMs:0})),false);
  assert.equal(o.begin(a,n+10004),null);
});
test('a failed poll keeps the last server interval; restart has a distinct RPC ID',()=>{
  const o=start(), r=o.begin(a,n);
  assert(o.settle(a,n+2,r.token,rpc(r,{pollIntervalMs:60000})));
  const m=start(n+60002,o.snapshot(a)), q=m.begin(a,n+60002);
  assert.notEqual(q.request.id,r.request.id);
  assert.equal(m.settle(a,n+60003,q.token,{jsonrpc:'2.0',id:q.request.id,error:{code:-32602}}),false);
  assert.equal(m.begin(a,n+65003),null);
  assert(m.begin(a,n+120002));
});
