import {test} from 'node:test';
import A from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {bindFixture,planRootRead,projectRootObservation,createReplica} from './adp-readback.mjs';
import {overlay} from './catalog-overlay.mjs';

const binding={product:'cn-tencent-adp',account:'fixture-tx-a',space:'fixture-workspace',region:'ap-guangzhou',app:'2070000000000000001',workflow:'fixture-flow-24',epoch:'fixture-epoch-v1',domain:1};
const created='1784010161430',start='1784010161431',end='1784010170000',run='wfr-fixture-17';
const receipt={fixtureOnly:true,Response:{RequestId:'create-receipt-17',WorkflowRunId:run,CreateTime:created}};
const session=bindFixture(binding,receipt).session;
function result(status=3){
 const ended=status>=3;
 return {Response:{RequestId:'read-receipt-17',SubWorkflowNodePath:'',NodeRunList:[{Status:3,WorkflowRunId:'wfr-unrelated-node'}],
  WorkflowRun:{WorkflowRunSummary:{Domain:1,WorkflowRunProfile:{WorkflowRunId:run,AppId:binding.app,WorkflowId:binding.workflow},
   WorkflowRunResult:{Status:status},WorkflowRunTime:{CreateTime:created,StartTime:status===1?'0':start,EndTime:ended?end:'0'}},
   WorkflowRunMetadata:{Query:'INJECTED-USER-SECRET',WorkflowGraph:'https://example.invalid/secret'},
   WorkflowRunOutput:{Output:'SYNTHETIC-OUTPUT',LatestMessage:{ContentList:[{Text:'PRIVATE-MESSAGE',OptionCardList:[{Value:'approve'}]}]}}}}};
}
const base=planRootRead(session,binding).call;
const check=(response,args={})=>projectRootObservation(session,{requested:base,current:binding,response,fixtureOnly:true,...args});
test('create response is only accepted',()=>{const {view}=bindFixture(binding,receipt);A.equal(view.state,'accepted');A.equal(view.artifact,'unverified');});
test('a RequestId and no WorkflowRunId is not a receipt',()=>A.equal(bindFixture(binding,{fixtureOnly:true,Response:{RequestId:'req-123'}}).reason,'no-exact-create-receipt'));
test('non-fixture cannot bind',()=>A.equal(bindFixture(binding,{Response:receipt.Response}).reason,'fixture-dev-binding-required'));
test('production domain blocked',()=>A.equal(bindFixture({...binding,domain:2},receipt).reason,'fixture-dev-binding-required'));
test('retired Yuanqi cannot borrow ADP via an alias',()=>A.equal(bindFixture({...binding,product:'cn-tencent-yuanqi'},receipt).reason,'fixture-dev-binding-required'));
test('signed/transport-independent local request binds workflow run and minimizes graph data',()=>A.deepEqual(base,{host:'adp.tencentcloudapi.com',version:'2026-05-20',action:'DescribeWorkflowRun',region:'ap-guangzhou',body:{AppId:binding.app,WorkflowRunId:run,IncludeWorkflowGraph:false}}));
test('forged fixture object cannot create a query ticket',()=>{A.equal(planRootRead({...session},binding).ok,false);A.throws(()=>createReplica({...session}));});
for(const k of ['account','space','region','app','workflow','epoch','domain'])
 test('new '+k+' cannot read under the original binding',()=>A.equal(planRootRead(session,{...binding,[k]:'different-value'}).ok,false));
test('older host cannot be substituted',()=>A.equal(check(result(),{requested:{...base,host:'lke.tencentcloudapi.com'}}).ok,false));
test('scope cannot switch to the child via a request field',()=>A.equal(check(result(),{requested:{...base,body:{...base.body,SubWorkflowNodePath:'human-input[1]'}}}).ok,false));
test('unsolicited child result is not root completion',()=>{const r=result();r.Response.SubWorkflowNodePath='root-loop[1]';A.equal(check(r).ok,false);});
test('omitted response path is unknown rather than assumed root',()=>{const r=result();delete r.Response.SubWorkflowNodePath;A.equal(check(r).ok,false);});
test('working root + completed child + current reply remains running',()=>A.deepEqual(check(result(2)),{ok:true,state:'running',hasOutput:false,end:null}));
for(const [n,state] of [[1,'queued'],[3,'finished'],[4,'failed'],[5,'cancelled']])
 test('root status '+n+' maps to '+state,()=>A.equal(check(result(n)).state,state));
test('unknown integer cannot imply pause or finish',()=>A.equal(check(result(6)).ok,false));
test('a successful root without terminal timestamp cannot end the card',()=>{const r=result();delete r.Response.WorkflowRun.WorkflowRunSummary.WorkflowRunTime.EndTime;A.equal(check(r).ok,false);});
test('wrong exact creation clock cannot be merged',()=>{const r=result();r.Response.WorkflowRun.WorkflowRunSummary.WorkflowRunTime.CreateTime='1784000000000';A.equal(check(r).ok,false);});
test('old revoke and rebind do not yield output',()=>{const g=createReplica(session),t=g.issue(binding);const a=g.settle(t.ticket,{binding:{...binding,epoch:'fixture-epoch-v2'},response:result()});A.equal(a.view.probe,'unconfirmed');A.equal(a.view.hasOutput,false);});
test('successful root does not expose body, links or approve anything',()=>{const g=createReplica(session),t=g.issue(binding);const a=g.settle(t.ticket,{binding,response:result()});A.equal(a.view.state,'finished');A.equal(a.view.hasOutput,true);A.equal(a.view.artifact,'unverified');A.equal(a.view.manualReview,'pending');A.equal(a.view.delivery,'not-requested');A.equal(a.view.autoResume,false);A.equal(a.view.autoResubmit,false);A.doesNotMatch(JSON.stringify(a),/SECRET|approve|PRIVATE|wfr-/);});
test('success with only LatestMessage keeps artifact separate and hasOutput false',()=>{const r=result();delete r.Response.WorkflowRun.WorkflowRunOutput.Output;A.equal(check(r).hasOutput,false);});
test('network loss preserves last source-reported label separately from current',()=>{const g=createReplica(session);let t=g.issue(binding);g.settle(t.ticket,{binding,response:result(2)});t=g.issue(binding);const a=g.settle(t.ticket,{binding,failure:true});A.equal(a.view.state,'running');A.equal(a.view.probe,'unconfirmed');A.equal(a.view.autoResubmit,false);});
test('delayed running reply does not overwrite newer successful read',()=>{const g=createReplica(session),a=g.issue(binding),b=g.issue(binding);g.settle(b.ticket,{binding,response:result()});A.equal(g.settle(a.ticket,{binding,response:result(2)}).applied,false);A.equal(g.view().state,'finished');});
test('duplicate settled ticket is rejected',()=>{const g=createReplica(session),t=g.issue(binding);g.settle(t.ticket,{binding,response:result()});A.equal(g.settle(t.ticket,{binding,response:result(4)}).applied,false);});
test('terminal timestamp drift needs investigation, not overwrite',()=>{const g=createReplica(session),t=g.issue(binding);g.settle(t.ticket,{binding,response:result()});const r=result();r.Response.WorkflowRun.WorkflowRunSummary.WorkflowRunTime.EndTime='1784010170001';const a=g.settle(g.issue(binding).ticket,{binding,response:r});A.equal(a.reason,'provider-regression');A.equal(a.view.probe,'unconfirmed');});
test('newer claimed queue cannot reopen completed run',()=>{const g=createReplica(session);g.settle(g.issue(binding).ticket,{binding,response:result()});const a=g.settle(g.issue(binding).ticket,{binding,response:result(1)});A.equal(a.reason,'provider-regression');A.equal(a.view.state,'finished');});
test('catalog overlay changes exactly ADP row and preserves push',()=>{const local=new URL('./catalog-input.json',import.meta.url),old=JSON.parse(readFileSync(existsSync(local)?local:new URL('../catalog/market-merged.json',import.meta.url),'utf8'));const updated=overlay(old);A.equal(old.length,188);A.equal(updated.length,188);A.deepEqual(updated.filter(x=>x.id!=='cn-tencent-adp'),old.filter(x=>x.id!=='cn-tencent-adp'));const row=updated.find(x=>x.id==='cn-tencent-adp');A.equal(row.routes.find(x=>x.mode==='read').stage,'mock-tested');A.deepEqual(row.routes.find(x=>x.mode==='push'),old.find(x=>x.id===row.id).routes.find(x=>x.mode==='push'));A.deepEqual(overlay(updated),updated);});
