import test from 'node:test';
import a from 'node:assert/strict';
import {descriptorDigest} from '../mcp-read-tool-drift/gate.mjs';
import {ReadOnlyBoard} from './board.mjs';
const desc={name:'fixture_read_result',inputSchema:{type:'object',required:['scenarioId','executionId']}};
const scope={binding:'fixture-team',grant:'fixture-grant'};
const pin={...scope,kind:'fixture-manual-review',effect:'read-status',name:desc.name,digest:descriptorDigest(desc),maxAge:10};
const binding={mode:'fixture',tenant:'fixture-account',zone:'fixture-eu1',generation:4,scenarioId:12,reviewedTool:desc.name};
const receipt={tenant:binding.tenant,zone:binding.zone,generation:4,scenarioId:12,executionId:'4eb841b3fe3d48a5b2b59e2eed3f55be'};
const row={...receipt,tool:desc.name,outcome:'success',outputs:{internal:'not shown'}};
const make=(r=receipt,b=binding)=>new ReadOnlyBoard({pin,binding:b,receipt:r});
const list=(b,now,d=desc)=>b.finishList(b.beginList(scope,now),[{after:null,tools:[d]}],now);
const axes=b=>a.deepEqual({...b.board(),lastExecution:null,currentRead:null},{lastExecution:null,currentRead:null,
 artifact:'unverified',manualReview:'pending',externalDelivery:'not-sent',replay:false});

test('validates original by same execution ID exactly once for each observation',()=>{
 const b=make();a.equal(list(b,1),'read-schema-confirmed');const x=b.start(2);
 a.equal(x.request.executionId,receipt.executionId);a.equal(b.start(2).status,'read-in-flight');
 a.equal(b.finish(x.id,row,3),'execution-reported-success');
 a.equal(b.finish(x.id,row,3),'stale-observation');axes(b);
});
test('tool drift invalidates active request without erasing last execution',()=>{
 const b=make();list(b,1);b.finish(b.start(2).id,row,3);const x=b.start(4);
 b.invalidated();a.equal(b.finish(x.id,{...row,outcome:'error'},5),'stale-observation');
 a.equal(b.board().lastExecution,'execution-reported-success');
 a.equal(list(b,6,{...desc,description:'changed'}),'tool-unreviewed');
 a.equal(b.start(6).status,'tool-review-required');
 const x2=b.beginList(scope,7);b.invalidated();
 a.equal(b.finishList(x2,[{after:null,tools:[desc]}],8),'stale-list');axes(b);
});
test('read resumes with identical descriptor but never replays prior call',()=>{
 const b=make();list(b,1);const x=b.start(2);b.invalidated();list(b,4);
 const y=b.start(5);a.notEqual(x.id,y.id);a.deepEqual(x.request,y.request);
 a.equal(b.finish(x.id,{...row,outcome:'error'},6),'stale-observation');
 a.equal(b.board().lastExecution,null);
 a.equal(b.finish(y.id,row,7),'execution-reported-success');axes(b);
});
test('expired tool review and missing execution ID do not create an action',()=>{
 const b=make();list(b,1);const x=b.start(9);
 a.equal(b.finish(x.id,row,11),'stale-observation');a.equal(b.board().lastExecution,null);
 const other=make({...receipt,executionId:null});list(other,1);
 a.deepEqual(other.start(2),{status:'original-id-missing'});axes(other);
});
test('wrong execution cannot update prior good record',()=>{
 const b=make();list(b,1);b.finish(b.start(2).id,row,3);
 a.equal(b.finish(b.start(4).id,{...row,executionId:'0'.repeat(32),outcome:'error'},5),'read-scope-conflict');
 a.equal(b.board().lastExecution,'execution-reported-success');axes(b);
});
test('same execution contradiction holds the board even after tool-list recovery',()=>{
 for(const outcome of ['error','pending']){
  const b=make();list(b,1);b.finish(b.start(2).id,row,3);
  a.equal(b.finish(b.start(4).id,{...row,outcome},5),'conflict-held');
  b.invalidated();list(b,6);a.equal(b.start(7).status,'conflict-held');
  a.equal(b.board().currentRead,'conflict-held');a.equal(b.board().lastExecution,'execution-reported-success');axes(b);
 }
});
test('other reviewed tool cannot be substituted at wiring time',()=>{
 a.throws(()=>make(receipt,{...binding,reviewedTool:'fixture_other'}));
});

test('expiry shown when starting a query with last execution retained',()=>{
 const b=make();list(b,1);b.finish(b.start(2).id,row,3);
 a.equal(b.start(11).status,'tool-review-required');
 a.equal(b.board().currentRead,'check-tool-list');
 a.equal(b.board().lastExecution,'execution-reported-success');axes(b);
});
