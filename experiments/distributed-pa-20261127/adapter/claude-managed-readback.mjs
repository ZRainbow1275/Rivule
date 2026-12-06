/** Offline-only projection of Claude Managed Agents beta read APIs. No fetch,
 * credential handling, write method, retry dispatch or artifact downloader. */
const matches=(v,p)=>typeof v==='string'&&p.test(v);
const sess=/^sesn_[a-zA-Z0-9_]{1,80}$/, ws=/^wrkspc_[a-zA-Z0-9_]{1,80}$/;
const thread=/^sthr_[a-zA-Z0-9_]{1,80}$/;
const evt=/^sevt_[a-zA-Z0-9_]{1,80}$/, run=/^wrun_[a-zA-Z0-9_]{1,80}$/;
const status=new Set(['idle','running','rescheduling','terminated']);
const time=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v)?Date.parse(v):NaN;
const sameScope=(a,b)=>['workspace','session','request','authorityEpoch','region'].every(k=>a[k]===b[k]);
const allowed=r=>r?.provider==='claude-managed'&&r?.dedicated===true&&r?.region==='overseas'&&
 matches(r.workspace,ws)&&matches(r.session,sess)&&matches(r.request,evt)&&Number.isSafeInteger(r.authorityEpoch)&&r.authorityEpoch>0;
const pageSafe=v=>typeof v==='string'&&v.length>0&&v.length<=2048&&!/[\u0000-\u001f\u007f]/.test(v);
const out=(state,reason,more={})=>Object.freeze({state,reason,artifact:'unverified',autoDispatch:false,...more});
const headers=scope=>Object.freeze({'anthropic-version':'2026-10-21','anthropic-beta':'managed-agents-2026-04-01','anthropic-workspace-id':scope.workspace});
const payload=event=>{
 // Persist only state information; omit prompts, outputs, input and error message.
 const {id,type,processed_at,workflow_run_id,session_thread_id,stop_reason,result}=event;
 return {id,type,processed_at,workflow_run_id,session_thread_id,stop:stop_reason?.type,end:result?.type};
};
function project(rows,session,s){
 let request=null,latest=null,unknownRun=false;
 const runs=new Map(),ended=[],blocked=new Set();
 for(const e of rows){
  if(e.id===s.request){
   if(!['user.message','user.define_outcome'].includes(e.type))return out('hold','original_event_mismatch');
   request=e;latest=null;continue;
  }
  if(!request){
   if(e.type.startsWith('workflow_run.')||['user.message','user.define_outcome'].includes(e.type))
    return out('hold','non_dedicated_session');
   continue;
  }
  if(['user.message','user.define_outcome'].includes(e.type))return out('hold','different_request_after_original');
  if(e.type==='session.status_terminated'||e.type==='session.deleted')return out('hold','session_ended_or_deleted');
  if(e.type==='user.interrupt')return out('hold','original_request_interrupted');
  if(e.type.startsWith('session.thread_status_')){
   if(!matches(e.session_thread_id,thread))return out('hold','malformed_child_status');
   if(e.type==='session.thread_status_idle'&&e.stop==='requires_action')blocked.add(e.session_thread_id);
   else if(['session.thread_status_idle','session.thread_status_running','session.thread_status_rescheduled','session.thread_status_terminated'].includes(e.type))
    blocked.delete(e.session_thread_id);
  }
  if(e.type.startsWith('workflow_run.')){
   if(!matches(e.workflow_run_id,run)){unknownRun=true;latest=null;continue;}
   const k=e.workflow_run_id;let f=runs.get(k);
   if(e.type==='workflow_run.created'){
    if(f)return out('hold','run_created_twice');
    if(time(e.processed_at)<=time(request.processed_at))return out('hold','ambiguous_request_order');
    runs.set(k,{state:'open',at:time(e.processed_at)});latest=null;
   }else if(!f||f.state==='ended'){
    return out('hold',!f?'missing_run_start':'events_after_run_end');
   }else if(e.type==='workflow_run.status_ended'){
    if(time(e.processed_at)<=f.at)return out('hold','ambiguous_run_order');
    f.state='ended';ended.push({id:k,result:e.end,at:time(e.processed_at)});latest=null;
   }else if(e.type==='workflow_run.error'){
    f.error=true;latest=null;
   }else if(!['workflow_run.status_idle','workflow_run.status_running','workflow_run.phase_started','workflow_run.phase_ended'].includes(e.type)){
    unknownRun=true;latest=null;
   }
  }
  if(e.type==='session.status_running'||e.type==='session.status_rescheduled'||e.type==='session.error')latest=null;
  if(e.type==='session.status_idle'&&!e.session_thread_id)latest=e;
 }
 if(!request)return out('hold','original_event_missing');
 const open=[...runs.values()].filter(r=>r.state==='open').length;
 if(unknownRun)return out('hold','unknown_workflow_evidence',{open});
 if(session==='terminated')return out('hold','session_ended_or_deleted',{open});
 if(session==='running'||session==='rescheduling')return out('observing','provider_'+session,{open,blockedChildren:blocked.size});
 if(blocked.size)return out('waiting','child_requires_review',{open,blockedChildren:blocked.size});
 if(latest?.stop==='requires_action')return out('waiting','requires_action',{open});
 if(latest?.stop==='budget_reached')return out('waiting','budget_reached',{open});
 if(open)return out('observing','workflow_open',{open});
 if(!ended.length)return out('hold','no_workflow_receipt',{open});
 const lastEnd=ended.reduce((m,x)=>Math.max(m,x.at),-Infinity);
 if(latest?.stop!=='end_turn'||time(latest.processed_at)<=lastEnd)return out('hold','missing_later_natural_idle',{open});
 if(ended.some(x=>x.result!=='completed'||runs.get(x.id).error))return out('execution_ended_review','workflow_failure_or_unknown_outcome',{open,ended:ended.length});
 return out('execution_ended_review','verify_thread_work_and_artifact',{open,ended:ended.length});
}
/** requestPage is an injected fixture returning plain HTTP-like objects.
 * Scope is checked at acquisition and after every await by a trusted local stub. */
export async function observeManagedWorkflow(grant,readScope,requestPage,{pageLimit=12}={}){
 if(!allowed(grant)||typeof readScope!=='function'||typeof requestPage!=='function'||
   !Number.isInteger(pageLimit)||pageLimit<1||pageLimit>20)return out('hold','scope_unbound');
 const s=Object.freeze({...grant});let records=0,last=-Infinity;const pages=new Set(),ledger=new Map(),rows=[];
 const scopeValid=()=>{try{const now=readScope();return allowed(now)&&sameScope(s,now);}catch{return false;}};
 async function get(path){
  if(!scopeValid())return {why:'scope_changed'};
  let wire;try{wire=await requestPage(Object.freeze({method:'GET',path,headers:headers(s)}));}catch{return {why:'read_failed'};}
  if(!scopeValid())return {why:'scope_changed'};
  if(wire?.status!==200)return {why:wire?.status===404?'original_not_visible':'read_unavailable'};
  return {body:wire.body};
 }
 const root='/v1/sessions/'+s.session;
 let cursor=null;
 for(let i=0;i<pageLimit;i++){
  const page=await get(root+'/events?order=asc&limit=100'+(cursor?'&page='+encodeURIComponent(cursor):''));
  if(page.why)return out('hold',page.why);
  if(!Array.isArray(page.body?.data)||page.body.data.length>100||!Object.hasOwn(page.body,'next_page'))return out('hold','invalid_page');
  for(const raw of page.body.data){
   if(!matches(raw?.id,evt)||typeof raw.type!=='string'||raw.type.length>120)return out('hold','invalid_event');
   if(raw.processed_at==null&&['user.message','user.interrupt','user.define_outcome'].includes(raw.type))return out('hold','queued_user_event');
   const e=payload(raw),ms=time(e.processed_at);
   if(!Number.isFinite(ms))return out('hold','invalid_timestamp');
   const sign=JSON.stringify(e);
   if(ledger.has(e.id)){if(ledger.get(e.id)!==sign)return out('hold','event_changed');continue;}
   if(ms<last)return out('hold','non_monotonic_history');
   last=ms;ledger.set(e.id,sign);rows.push(e);records++;
  }
  const next=page.body.next_page??null;
  if(next===null){
   const final=await get(root);
   if(final.why)return out('hold',final.why);
   if(final.body?.id!==s.session||final.body?.type!=='session'||!status.has(final.body.status)||
     (final.body.workspace_id!=null&&final.body.workspace_id!==s.workspace))return out('hold','session_mismatch');
   return Object.freeze({...project(rows,final.body.status,s),records});
  }
  if(!pageSafe(next)||pages.has(next))return out('hold','pagination_stalled');
  pages.add(next);cursor=next;
 }
 return out('hold','pagination_budget');
}
