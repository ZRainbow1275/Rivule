import test from 'node:test';
import assert from 'node:assert/strict';
import {openExtensionObserver} from '../adapter/mcp-extension-poll.mjs';
import {prepareTaskHttpRead} from '../adapter/mcp-extension-http.mjs';

const key = 'io.modelcontextprotocol/tasks';
const taskId = '786512e2-9e0d-44bd-8f29-789f320fe840';
const version = '2026-07-28';
const time = Date.parse('2026-10-11T12:00:00Z');
const scope = {route:'offline-test',epoch:'1',taskId,negotiatedVersion:version,serverCapabilities:{extensions:{[key]:{}}}};
const authority = {route:scope.route,epoch:scope.epoch,allowRead:true};
const client = {name:'Rivule offline verifier', version:'1.0.0'};
const newObserver = () => openExtensionObserver({scope,authority,now:time});
const descriptor = () => newObserver().begin(authority,time);

// Contract fixture from Everything Server 2.4.1's task tests, not upstream runtime.
function referenceReply(wire, elapsed = 0) {
  const body = JSON.parse(wire.body);
  const {headers} = wire;
  if (headers['MCP-Protocol-Version'] !== version || headers['MCP-Protocol-Version'] !== body.params._meta?.['io.modelcontextprotocol/protocolVersion'] ||
      headers['Mcp-Name'] !== body.params.taskId || headers['Mcp-Method'] !== body.method) throw Error('routing');
  const observed = {jsonrpc:'2.0', id:body.id};
  if (!Object.hasOwn(body.params._meta?.['io.modelcontextprotocol/clientCapabilities']?.extensions ?? {},key))
    return {...observed,error:{code:-32021}};
  if (elapsed >= 300000) return {...observed,error:{code:-32602}};
  const done = elapsed >= 4000;
  return {...observed,result:{resultType:'complete',taskId,status:done?'completed':'working',
    createdAt:new Date(time).toISOString(),lastUpdatedAt:new Date(time+Math.min(elapsed,4000)).toISOString(),
    ttlMs:300000,pollIntervalMs:1000,...(done?{result:{content:[{type:'text',text:'fixture only'}]}}:{})}};
}

test('modern envelope matches body, routing headers and task extension', () => {
  const desc = descriptor();
  const wire = prepareTaskHttpRead(desc,client);
  const request = JSON.parse(wire.body);
  assert.deepEqual(Object.keys(request.params).sort(),['_meta','taskId']);
  assert.equal(request.id,desc.request.id);
  assert.equal(wire.method,'POST');
  assert.equal(request.params.taskId,taskId);
  assert.equal(request.params._meta['io.modelcontextprotocol/protocolVersion'],version);
  assert.deepEqual(request.params._meta['io.modelcontextprotocol/clientInfo'],client);
  assert.deepEqual(request.params._meta['io.modelcontextprotocol/clientCapabilities'],{extensions:{[key]:{}}});
  assert.equal(wire.headers.Accept,'application/json, text/event-stream');
  assert.equal(referenceReply(wire).result.status,'working');
});

test('old partial descriptor is not a modern HTTP request', () => {
  const desc = descriptor();
  assert.throws(()=>referenceReply({headers:desc.headers,body:JSON.stringify(desc.request)}),/routing/);
  const wire = prepareTaskHttpRead(desc,client);
  const body = JSON.parse(wire.body);
  delete body.params._meta['io.modelcontextprotocol/clientCapabilities'];
  assert.equal(referenceReply({...wire,body:JSON.stringify(body)}).error.code,-32021);
});

test('preserves original readback through completion or reference expiry', () => {
  for (const [elapsed, expected, artifact] of [[4000,'completed','present-not-reviewed'],[300000,'working','none']]) {
    const ob = newObserver();
    const first = ob.begin(authority,time);
    assert.equal(ob.settle(authority,time,first.token,referenceReply(prepareTaskHttpRead(first,client))),true);
    assert.equal(ob.begin(authority,time+999),null);
    const next = ob.begin(authority,time+elapsed);
    assert.notEqual(next.request.id,first.request.id);
    const reply = referenceReply(prepareTaskHttpRead(next,client),elapsed);
    assert.equal(ob.settle(authority,time+elapsed,next.token,reply),elapsed===4000);
    assert.equal(ob.board(authority).status,expected);
    assert.equal(ob.board(authority).artifact,artifact);
    if (elapsed===300000) assert.equal(ob.board(authority).read,'unavailable');
    else assert.equal(ob.begin(authority,time+300000),null);
  }
});

test('fails closed on old dialect, rewritten handles, or task mutation', () => {
  const desc = descriptor();
  for (const method of ['tasks/update','tasks/cancel','tools/call']) {
    assert.equal(prepareTaskHttpRead({...desc,headers:{...desc.headers,'Mcp-Method':method},request:{...desc.request,method}},client),null);
  }
  assert.equal(prepareTaskHttpRead({...desc,headers:{}},client),null);
  assert.equal(prepareTaskHttpRead({...desc,headers:{...desc.headers,'MCP-Protocol-Version':'2025-11-25'}},client),null);
  assert.equal(prepareTaskHttpRead({...desc,headers:{...desc.headers,'Mcp-Name':'other'}},client),null);
  for (const bad of [' bad','bad ','x\r\ny','x,y','中文']) {
    assert.equal(prepareTaskHttpRead({...desc,headers:{...desc.headers,'Mcp-Name':bad},
      request:{...desc.request,params:{taskId:bad}}},client),null);
  }
  assert.equal(prepareTaskHttpRead(desc,{name:'demo'}),null);
});

test('rebuilds whitelisted headers and metadata only', () => {
  const desc = descriptor();
  desc.headers.Authorization = 'fixture-secret';
  desc.request.params.inputResponses = {answer:'fixture-secret'};
  desc.request.params._meta = {'io.modelcontextprotocol/logLevel':'debug',custom:'fixture-secret'};
  const wire = prepareTaskHttpRead(desc,{...client,extra:'fixture-secret'});
  assert.doesNotMatch(JSON.stringify(wire),/fixture-secret|logLevel|inputResponses|Authorization/);
});
