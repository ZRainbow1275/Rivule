import {createHash} from 'node:crypto';

const issued=new WeakSet();
const PROD='cn-tencent-adp';
const states=new Map([[1,'queued'],[2,'running'],[3,'finished'],[4,'failed'],[5,'cancelled']]);
const labels={accepted:'原单已接收',queued:'原单排队中',running:'原端记录执行中',finished:'原单执行结束，待验收',failed:'原端记录失败',cancelled:'原端记录已取消',unknown:'当前状态未确认'};
const terminal=s=>['finished','failed','cancelled'].includes(s);
const opaque=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{1,90}$/i.test(s);
const millis=s=>typeof s==='string'&&/^[1-9][0-9]{12}$/.test(s);
const fingerprint=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,24);
const bindingKeys=['product','account','space','region','app','workflow','epoch','domain'];
const bind=b=>b&&b.product===PROD&&bindingKeys.slice(1,-1).every(k=>opaque(b[k]))&&b.domain===1;
const pack=b=>Object.fromEntries(bindingKeys.map(k=>[k,b[k]]));
function createView(state,probe,hasOutput=false){
 return Object.freeze({state,probe,label:labels[state],hasOutput,artifact:'unverified',manualReview:'pending',delivery:'not-requested',autoResubmit:false,autoResume:false});
}
const err=(reason,scope)=>({reason,view:createView(scope?'accepted':'unknown','not-checked')});

/** A request ID or catalog row is not a run receipt. This accepts offline fixtures only. */
export function bindFixture(binding,receipt){
 if(!bind(binding)||receipt?.fixtureOnly!==true)return err('fixture-dev-binding-required',false);
 const o=receipt.Response;
 if(!opaque(o?.WorkflowRunId)||!millis(o?.CreateTime)||!opaque(o?.RequestId)||o.Error)
  return err('no-exact-create-receipt',false);
 const local=Object.freeze(pack(binding));
 const key=fingerprint([local,o.WorkflowRunId,o.CreateTime]);
 const session=Object.freeze({local,run:o.WorkflowRunId,created:o.CreateTime,key});issued.add(session);
 return {session,view:createView('accepted','not-checked')};
}

/** Plans the single root query for an injected fixture, not a real HTTP transport. */
export function planRootRead(session,current){
 if(!issued.has(session)||!bind(current)||!bindingKeys.every(k=>session.local[k]===current[k]))
  return {ok:false,reason:'binding-changed'};
 return {ok:true,call:Object.freeze({
  host:'adp.tencentcloudapi.com',version:'2026-05-20',action:'DescribeWorkflowRun',region:current.region,
  body:Object.freeze({AppId:current.app,WorkflowRunId:session.run,IncludeWorkflowGraph:false})
 })};
}

function clocks(time,created,status){
 const start=time?.StartTime,end=time?.EndTime;
 const valid=s=>s===undefined||s===null||s===''||s==='0'||millis(s);
 if(time?.CreateTime!==created||!valid(start)||!valid(end))return false;
 const hasStart=millis(start),hasEnd=millis(end);
 if(hasStart&&start<created||hasEnd&&(end<created||hasStart&&end<start))return false;
 if((status===1||status===2)&&hasEnd)return false;
 if(status===3&&(!hasStart||!hasEnd))return false;
 if((status===4||status===5)&&!hasEnd)return false;
 return true;
}

export function projectRootObservation(session,args){
 const {requested,current,response,fixtureOnly}=args;
 const plan=planRootRead(session,current);
 if(!plan.ok||fixtureOnly!==true||!requested?.body)return {ok:false,reason:'binding-changed'};
 const pl=plan.call;
 if(requested.host!==pl.host||requested.version!==pl.version||requested.action!==pl.action||
    requested.region!==pl.region||requested.body.AppId!==pl.body.AppId||
    requested.body.WorkflowRunId!==pl.body.WorkflowRunId||
    requested.body.IncludeWorkflowGraph!==false||Object.keys(requested.body).length!==3)
  return {ok:false,reason:'not-the-pinned-root-request'};
 const r=response?.Response;
 if(r?.Error||!opaque(r?.RequestId)||!Object.hasOwn(r,'SubWorkflowNodePath')||r.SubWorkflowNodePath!=='')
  return {ok:false,reason:'root-response-unproven'};
 const wf=r.WorkflowRun,s=wf?.WorkflowRunSummary,p=s?.WorkflowRunProfile,state=s?.WorkflowRunResult?.Status;
 if(p?.AppId!==session.local.app||p?.WorkflowRunId!==session.run||p?.WorkflowId!==session.local.workflow||
    s?.Domain!==session.local.domain||!states.has(state)||
    !clocks(s.WorkflowRunTime,session.created,state))return {ok:false,reason:'run-or-clock-mismatch'};
 // Only read existence of a declared output. No links fetched, prompts rendered,
 // artifacts opened, or human-input answers inferred from a conversational card.
 const w=wf.WorkflowRunOutput;
 const hasOutput=state===3&&typeof w?.Output==='string'&&w.Output.trim().length>0;
 return {ok:true,state:states.get(state),hasOutput,end:millis(s.WorkflowRunTime.EndTime)?s.WorkflowRunTime.EndTime:null};
}

/** Single-card lab state. Use issue tickets so delayed reads never overwrite newer reads. */
export function createReplica(session){
 if(!issued.has(session))throw new TypeError('fixture session required');
 let top=0,seen=0,last='accepted',sealedEnd=null,output=false,current=createView('accepted','not-checked');
 const tickets=new WeakMap();
 function issue(binding){
  const plan=planRootRead(session,binding);
  if(!plan.ok)return plan;
  const ticket=Object.freeze({ordinal:++top,request:plan.call});
  tickets.set(ticket,top);
  return {ok:true,ticket,request:plan.call};
 }
 function settle(ticket,{binding,response,failure}){
  const n=tickets.get(ticket);
  if(!n||n!==top||n<=seen)return {applied:false,reason:'stale-local-read',view:current};
  tickets.delete(ticket);seen=n;
  let observed=failure?{ok:false,reason:'read-failed'}:
   projectRootObservation(session,{requested:ticket.request,current:binding,response,fixtureOnly:true});
  if(observed.ok&&(terminal(last)&&(observed.state!==last||observed.end!==sealedEnd)||last==='running'&&observed.state==='queued'))
   observed={ok:false,reason:'provider-regression'};
  if(!observed.ok){
   current=createView(last,'unconfirmed',output);
   return {applied:true,reason:observed.reason,view:current};
  }
  last=observed.state;sealedEnd=observed.end;
  // An observation can withdraw a previously reported output hint unless
  // there's separate artifact evidence. That evidence is outside this module.
  output=observed.hasOutput;
  current=createView(last,'source-reported',output);
  return {applied:true,view:current};
 }
 return {issue,settle,view:()=>current};
}
