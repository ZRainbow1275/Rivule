/** Tencent Cloud ADP 2026-05-20, root WorkflowRun observation only.
 * Local binding must come from an already recorded accepted original run.
 * No transport, credentials, task creation, continuation, or delivery.
 */
const stages=Object.freeze({1:'queued',2:'running',3:'succeeded',4:'failed',5:'cancelled'});
const terminal=s=>['succeeded','failed','cancelled'].includes(s);
const DIMENSIONS=Object.freeze(['account','region','domain','appId','workflowId','runId']);
const id=v=>typeof v==='string'&&v.length>0&&v.length<=160&&v.trim()===v;
export class TencentAdpReadback {
 #binding; #issued=0; #pending=new WeakMap(); #applied=0; #status=null; #observation='not-read';
 constructor(binding){
  if(!DIMENSIONS.every(k=>k==='domain'?[1,2].includes(binding?.[k]):id(binding?.[k])))throw new TypeError('incomplete original run binding');
  this.#binding=Object.freeze(Object.fromEntries(DIMENSIONS.map(k=>[k,binding[k]])));
 }
 begin(channel){
  if(!DIMENSIONS.every(k=>channel?.[k]===this.#binding[k]))throw new TypeError('wrong account, region or original workflow run');
  const ticket=Object.freeze({action:'DescribeWorkflowRun',version:'2026-05-20',region:this.#binding.region,
   body:Object.freeze({AppId:this.#binding.appId,WorkflowRunId:this.#binding.runId,IncludeWorkflowGraph:false})});
  this.#pending.set(ticket,++this.#issued);return ticket;
 }
 receive(ticket,body){
  const order=this.#pending.get(ticket);
  if(order===undefined)return 'invalid-ticket';
  this.#pending.delete(ticket);
  if(order<=this.#applied)return 'stale';
  this.#applied=order;
  const r=body?.Response;
  const note=name=>(this.#observation=name,name);
  if(!r||r.Error||!id(r.RequestId))return note('lookup-unconfirmed');
  if(typeof r.SubWorkflowNodePath!=='undefined'&&r.SubWorkflowNodePath!=='')return note('non-root-response');
  const summary=r.WorkflowRun?.WorkflowRunSummary,profile=summary?.WorkflowRunProfile;
  if(summary?.Domain!==this.#binding.domain||profile?.AppId!==this.#binding.appId||
    profile?.WorkflowId!==this.#binding.workflowId||profile?.WorkflowRunId!==this.#binding.runId)return note('unbound-response');
  const code=summary.WorkflowRunResult?.Status, stage=Number.isInteger(code)?stages[code]:undefined;
  if(!stage)return note('status-unconfirmed');
  if(this.#status&&(terminal(this.#status)&&stage!==this.#status||this.#status==='running'&&stage==='queued'))return note('conflicting-status');
  this.#status=stage;return note('matched');
 }
 snapshot(){
  return Object.freeze({stage:this.#status,observation:this.#observation,workflowOutcome:this.#status&&terminal(this.#status)?this.#status:null,
   currentExecution:'unverified',artifact:'unverified',review:'unchanged',delivery:'unchanged'});
 }
}
