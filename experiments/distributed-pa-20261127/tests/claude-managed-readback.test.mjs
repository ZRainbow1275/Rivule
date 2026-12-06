import test from 'node:test';
import A from 'node:assert/strict';
import {observeManagedWorkflow as observe} from '../adapter/claude-managed-readback.mjs';
const scope={provider:'claude-managed',region:'overseas',workspace:'wrkspc_01LocalFake',session:'sesn_01LocalFake',request:'sevt_01',authorityEpoch:4,dedicated:true};
const event=(i,type,fields={})=>({id:'sevt_'+String(i).padStart(2,'0'),type,processed_at:new Date(Date.UTC(2026,11,6,9,0,i)).toISOString(),...fields});
const begin=(i=1)=>event(i,'user.message',{content:[{type:'text',text:'discard fixture text'}]});
const wf=(i,type,key='a',fields={})=>event(i,'workflow_run.'+type,{workflow_run_id:'wrun_'+key,...fields});
const done=(i,key='a',type='completed')=>wf(i,'status_ended',key,{result:{type,error:{message:'discard error text'}}});
const idle=(i,type='end_turn',fields={})=>event(i,'session.status_idle',{stop_reason:{type},...fields});
const start=[begin(),wf(2,'created')],finished=[...start,done(3),idle(4)];
const page=(data,next_page=null)=>({status:200,body:{data,next_page}});
const session=(status='idle',fields={})=>({status:200,body:{id:scope.session,type:'session',status,...fields}});
function fixture(responses,{current=()=>scope,grant=scope,settings}={}){
 const calls=[];
 const job=observe(grant,current,async r=>{calls.push(r);const candidate=responses[calls.length-1];if(typeof candidate==='function')return candidate(r);A(candidate);return candidate;},settings);
 return {calls,job};
}
async function verify(rows,state,reason,sessionStatus='idle'){
 const {job,calls}=fixture([page(rows),session(sessionStatus)]);
 const x=await job;A.equal(x.state,state);A.equal(x.reason,reason);A.equal(x.artifact,'unverified');A.equal(x.autoDispatch,false);
 for(const r of calls){A.equal(r.method,'GET');A.equal(r.headers['anthropic-workspace-id'],scope.workspace);A(!('authorization' in r.headers));}
 A(!JSON.stringify(x).includes('discard'));return x;
}
test('original workflow receipt plus later natural idle waits for independent acceptance',async()=>{
 const x=await verify(finished,'execution_ended_review','verify_thread_work_and_artifact');A.equal(x.ended,1);
});
test('cold observer rebuilds from the same ID, paginates, and deduplicates one overlap',async()=>{
 const suite=[page(start,'opaque+/='),page([start[1],done(3),idle(4)]),session()];
 const x=fixture(suite),y=fixture(suite);A.deepEqual(await x.job,await y.job);
 A.equal((await y.job).records,4);A.equal(y.calls[1].path,'/v1/sessions/'+scope.session+'/events?order=asc&limit=100&page=opaque%2B%2F%3D');
});
test('latest idle while a paused workflow remains open',async()=>{await verify([...start,wf(3,'status_idle'),idle(4)],'observing','workflow_open');});
test('requires_action stays waiting even when a run is open',async()=>{await verify([...start,idle(3,'requires_action')],'waiting','requires_action');});
test('budget stop is not natural completion',async()=>{await verify([...start,done(3),idle(4,'budget_reached')],'waiting','budget_reached');});
test('child idle does not close the parent',async()=>{await verify([...start,done(3),event(4,'session.thread_status_idle',{session_thread_id:'sthr_example',stop_reason:{type:'end_turn'}})],'hold','missing_later_natural_idle');});
test('end_turn caused by interrupt is held for manual reconciliation',async()=>{await verify([...start,done(3),event(4,'user.interrupt'),idle(5)],'hold','original_request_interrupted');});
test('the next user message is not silently attributed to the previous task',async()=>{await verify([...start,event(3,'user.interrupt'),begin(4),done(5),idle(6)],'hold','original_request_interrupted');});
test('a second independent request in a reused session needs manual reconciliation',async()=>{await verify([...finished,begin(5)],'hold','different_request_after_original');});
test('a run opening after the first idle clears stale completion',async()=>{await verify([...finished,wf(5,'created','b')],'observing','workflow_open');});
test('all linked workflow runs need end receipts, even on different pages',async()=>{
 const combo=[...start,wf(3,'created','b'),done(4),done(5,'b'),idle(6)];
 const x=await verify(combo,'execution_ended_review','verify_thread_work_and_artifact');A.equal(x.ended,2);
});
for(const type of ['stopped','error','future-result']){
 test(type+' ends execution, but needs explicit failure review',async()=>{await verify([...start,done(3,'a',type),idle(4)],'execution_ended_review','workflow_failure_or_unknown_outcome');});
}
test('workflow source error without a run ID never disappears into success',async()=>{await verify([...start,event(3,'workflow_run.error',{workflow_run_id:null}),done(4),idle(5)],'hold','unknown_workflow_evidence');});
test('missing create or original input is distinct from no observed receipt',async()=>{
 await verify([begin(),done(3),idle(4)],'hold','missing_run_start');
 await verify([idle(4)],'hold','original_event_missing');
 await verify([begin(),idle(4)],'hold','no_workflow_receipt');
});
test('same timestamp cannot substitute for causality',async()=>{await verify([...start,done(3),idle(4,'end_turn',{processed_at:done(3).processed_at})],'hold','missing_later_natural_idle');});
test('session running after the page wins over earlier idle',async()=>{await verify(finished,'observing','provider_running','running');});
test('rescheduling is readback progress only, not a replay request',async()=>{await verify(finished,'observing','provider_rescheduling','rescheduling');});
test('404 never dispatches or changes the original session',async()=>{
 const x=fixture([{status:404}]);const y=await x.job;A.equal(y.reason,'original_not_visible');A.equal(y.autoDispatch,false);A.equal(x.calls.length,1);
});
test('workspace and region authority replacement after response cannot advance board',async()=>{
 for(const wait of [{workspace:'wrkspc_02'},{region:'mainland'},{authorityEpoch:5}]){
  let active=scope;const x=fixture([()=>{active={...scope,...wait};return page(finished);}],{current:()=>active});
  A.equal((await x.job).reason,'scope_changed');A.equal(x.calls.length,1);
 }
});
test('unbound/non-dedicated calls never touch the transport',async()=>{
 for(const grant of [{...scope,dedicated:false},{...scope,session:'..%2f'},{...scope,region:'mainland'}]){
  const x=fixture([],{grant});A.equal((await x.job).reason,'scope_unbound');A.equal(x.calls.length,0);
 }
});
test('repeated cursor and changed same-ID events hold',async()=>{
 const x=fixture([page(start,'same'),page([],'same')]);A.equal((await x.job).reason,'pagination_stalled');
 const y=fixture([page(start,'cursor'),page([{...start[1],workflow_run_id:'wrun_other'}])]);A.equal((await y.job).reason,'event_changed');
});
test('page bound and malformed terminal response do not masquerade as complete',async()=>{
 const x=fixture([page(start,'p')],{settings:{pageLimit:1}});A.equal((await x.job).reason,'pagination_budget');
 const y=fixture([{status:200,body:{data:finished}}]);A.equal((await y.job).reason,'invalid_page');
});
test('known session and workspace are checked again at the final read',async()=>{
 for(const fields of [{id:'sesn_wrong'},{workspace_id:'wrkspc_wrong'}]){
  const x=fixture([page(finished),session('idle',fields)]);A.equal((await x.job).reason,'session_mismatch');
 }
});
test('queued user interruption has no processed time and blocks stale completion',async()=>{
 await verify([...finished,event(5,'user.interrupt',{processed_at:null})],'hold','queued_user_event');
});
test('termination after natural idle stops recovery',async()=>{
 await verify([...finished,event(5,'session.status_terminated')],'hold','session_ended_or_deleted','terminated');
});
test('an old run before the pinned acceptance event would make task binding ambiguous',async()=>{
 const current={...scope,request:'sevt_05'};
 const x=fixture([page([...start,done(3),idle(4),begin(5),wf(6,'created','b'),done(7,'b'),idle(8)]),session()],{grant:current,current:()=>current});
 A.equal((await x.job).reason,'non_dedicated_session');
});
test('a child pause can be visible while another workflow still runs',async()=>{
 const child=event(3,'session.thread_status_idle',{session_thread_id:'sthr_local',stop_reason:{type:'requires_action'}});
 const x=await verify([...start,child],'observing','provider_running','running');A.equal(x.blockedChildren,1);
 const y=await verify([...start,child,done(4),idle(5)],'waiting','child_requires_review');A.equal(y.blockedChildren,1);
});
test('child resumption clears the blocker without synthesizing an approval event',async()=>{
 const child=event(3,'session.thread_status_idle',{session_thread_id:'sthr_local',stop_reason:{type:'requires_action'}});
 const resumed=event(4,'session.thread_status_running',{session_thread_id:'sthr_local'});
 await verify([...start,child,resumed,done(5),idle(6)],'execution_ended_review','verify_thread_work_and_artifact');
});
