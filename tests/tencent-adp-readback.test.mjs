import assert from 'node:assert/strict';
import test from 'node:test';
import {TencentAdpReadback as Adapter} from '../adapter/tencent-adp-readback-lab.mjs';
const b={account:'owned-cn',region:'ap-guangzhou',appId:'00023',workflowId:'wf-original',runId:'wfr-original',domain:1};
function sample(code){
 return {Response:{RequestId:'mock-request',SubWorkflowNodePath:'',NodeRunList:[{Status:3}],
  WorkflowRun:{WorkflowRunMetadata:{Query:'omit prompt'},WorkflowRunOutput:{Output:'omit result'},
   WorkflowRunSummary:{Domain:1,WorkflowRunProfile:{AppId:b.appId,WorkflowId:b.workflowId,WorkflowRunId:b.runId},
    WorkflowRunResult:{Status:code,FailMessage:'omit details'}}}}};
}
const send=(a,body)=>a.receive(a.begin(b),body);
test('only builds a root Describe request for the exact pinned original',()=>{
 const a=new Adapter(b);assert.deepEqual(a.begin(b),{action:'DescribeWorkflowRun',version:'2026-05-20',region:'ap-guangzhou',
 body:{AppId:'00023',WorkflowRunId:'wfr-original',IncludeWorkflowGraph:false}});
 for(const k of Object.keys(b))assert.throws(()=>a.begin({...b,[k]:k==='domain'?2:'other'}),TypeError);
 assert.throws(()=>new Adapter({...b,domain:'1'}),TypeError);
});
test('provider run states do not unlock artifact, review, or delivery',()=>{
 for(const [code,stage] of ['queued','running','succeeded','failed','cancelled'].entries()){
  const a=new Adapter(b);assert.equal(send(a,sample(code+1)),'matched');
  assert.deepEqual(a.snapshot(),{stage,observation:'matched',workflowOutcome:code>=2?stage:null,
  currentExecution:'unverified',artifact:'unverified',review:'unchanged',delivery:'unchanged'});
 }
});
test('a successful node or subworkflow cannot close root',()=>{
 const a=new Adapter(b), q=sample(3);q.Response.SubWorkflowNodePath='nodeA[1]';
 assert.equal(send(a,q),'non-root-response');delete q.Response.WorkflowRun;
 q.Response.SubWorkflowNodePath='';assert.equal(send(a,q),'unbound-response');assert.equal(a.snapshot().stage,null);
});
test('missing, denied, undocumented or string state does not infer failure or success',()=>{
 const a=new Adapter(b);send(a,sample(2));
 for(const q of [null,{}, {Response:{Error:{Code:'AuthFailure'},RequestId:'x'}}])assert.equal(send(a,q),'lookup-unconfirmed');
 for(const code of [undefined,0,6,'3',true])assert.equal(send(a,sample(code)),'status-unconfirmed');
 assert.equal(a.snapshot().stage,'running');
});
test('wrong app, workflow, run, or cloud domain does not update root',()=>{
 const a=new Adapter(b);
 for(const k of ['AppId','WorkflowId','WorkflowRunId','Domain']){
  const q=sample(3),s=q.Response.WorkflowRun.WorkflowRunSummary;
  if(k==='Domain')s.Domain=2;else s.WorkflowRunProfile[k]='other';
  assert.equal(send(a,q),'unbound-response');
 }
 assert.equal(a.snapshot().stage,null);
});
test('delayed reads and duplicate tickets cannot rewind a terminal record',()=>{
 const a=new Adapter(b),old=a.begin(b),newest=a.begin(b);
 assert.equal(a.receive(newest,sample(3)),'matched');assert.equal(a.receive(old,sample(2)),'stale');
 assert.equal(a.receive(newest,sample(4)),'invalid-ticket');
 assert.equal(send(a,sample(4)),'conflicting-status');assert.equal(a.snapshot().workflowOutcome,'succeeded');
});
test('one lab adapter cannot consume another adapter ticket; does not expose prompts or output',()=>{
 const a=new Adapter(b),other=new Adapter(b),q=sample(3),ticket=a.begin(b);
 assert.equal(other.receive(ticket,q),'invalid-ticket');assert.equal(a.receive(ticket,q),'matched');
 assert.doesNotMatch(JSON.stringify(a.snapshot()),/omit|mock-request|owned-cn|wfr-original/);
});
