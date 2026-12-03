import test from 'node:test';
import A from 'node:assert/strict';
import {openRetainedTaskFixture as open} from '../adapter/openclaw-retained-task-fixture.mjs';
const binding={instance:'fixture-one',peer:'fixture-owner',task:'fixture-task',context:'fixture-thread',region:'fixture-cn',epoch:1};
const at='2026-12-02T12:00:00.000Z',later='2026-12-02T12:01:00.000Z';
const result=(x,state='TASK_STATE_WORKING',stamp=at)=>({id:x.task,contextId:x.context,status:{state,timestamp:stamp}});
const act=(o,state,stamp,x=binding)=>{const t=o.issue();return o.accept(t,x,{jsonrpc:'2.0',id:t.requestId,result:result(x,state,stamp)});};
const err=(o,code)=>{const t=o.issue();return o.accept(t,binding,{jsonrpc:'2.0',id:t.requestId,error:{code}});};

test('WORKING is a provider record, not liveness or proof of approval',()=>{
 const o=open(binding);A.deepEqual(act(o),{connection:'original_task_read',lastProviderState:'running_record_only',lastRecordAt:at,verifyDeliverable:false,canResend:false,canCancel:false});
});
test('terminal completion with or without artifact still waits for independent delivery proof',()=>{
 const o=open(binding);const raw=result(binding,'TASK_STATE_COMPLETED');
 Object.defineProperty(raw,'artifacts',{get(){throw Error('artifact body read');}});
 Object.defineProperty(raw,'history',{get(){throw Error('history read');}});
 Object.defineProperty(raw.status,'message',{get(){throw Error('message read');}});
 const t=o.issue();const state=o.accept(t,binding,{jsonrpc:'2.0',id:t.requestId,result:raw});
 A.equal(state.verifyDeliverable,true);A.equal(state.lastProviderState,'provider_done_review_required');A.equal(state.canResend,false);
 A.deepEqual(act(open(binding),'TASK_STATE_COMPLETED'),state);
});
test('task unavailable after retention keeps historical completion, never dispatches again',()=>{
 const o=open(binding);act(o,'TASK_STATE_COMPLETED');
 const state=err(o,-32001);
 A.equal(state.connection,'original_task_unavailable');A.equal(state.lastProviderState,'provider_done_review_required');A.equal(state.canResend,false);
 A.equal(err(open(binding),-32001).lastProviderState,null);
});
test('JSON-RPC busy with HTTP 200 only changes the affected read',()=>{
 const o=open(binding),other=open({...binding,task:'fixture-independent'});
 act(o);A.equal(err(o,-32000).connection,'provider_busy_or_unavailable');
 A.equal(o.view().lastProviderState,'running_record_only');A.equal(other.view().connection,'not_checked');
});
test('same task ID with different peer, context or epoch cannot overwrite another lane',()=>{
 for(const change of [{peer:'fixture-foreign'},{context:'fixture-other'},{epoch:2},{instance:'fixture-host-2'}]){
  const o=open(binding),t=o.issue();const raw={jsonrpc:'2.0',id:t.requestId,result:result({...binding,...change},'TASK_STATE_COMPLETED')};
  A.equal(o.accept(t,{...binding,...change},raw).connection,'checking');
  A.equal(o.view().lastProviderState,null);
 }
 const o=open(binding),t=o.issue();A.equal(o.accept(t,binding,{jsonrpc:'2.0',id:t.requestId,result:result({...binding,context:'fixture-different'})}).connection,'unverified');
});
test('read ticket and protocol reply ID must match; SendMessage shape is not a read receipt',()=>{
 const o=open(binding),a=o.issue(),b=o.issue();
 A.equal(o.accept(a,binding,{jsonrpc:'2.0',id:a.requestId,result:result(binding)}).connection,'checking');
 A.equal(o.accept(b,binding,{jsonrpc:'2.0',id:a.requestId,result:result(binding)}).connection,'unverified');
 const t=o.issue();A.equal(o.accept(t,binding,{jsonrpc:'2.0',id:t.requestId,result:{task:result(binding)}}).connection,'unverified');
});
test('stale and contradictory replies cannot revive a completed original task',()=>{
 const o=open(binding);act(o,'TASK_STATE_COMPLETED',later);
 A.equal(act(o,'TASK_STATE_WORKING').connection,'conflicting_or_stale_record');
 A.equal(act(o,'TASK_STATE_FAILED',later).lastProviderState,'provider_done_review_required');
 A.equal(act(o,'TASK_STATE_WORKING','2026-12-02T13:00:00.000Z').lastProviderState,'provider_done_review_required');
});
test('revocation or 403 invalidates the projection, and old callback cannot restore it',()=>{
 const o=open(binding);act(o);const a=o.issue();
 A.equal(o.accept(a,binding,null,403).lastProviderState,null);
 const b=o.issue();A.equal(o.revoke().connection,'authorization_required');
 A.equal(o.accept(b,binding,{jsonrpc:'2.0',id:b.requestId,result:result(binding)}).lastProviderState,null);
});
test('explicitly closed, false dates and accessors do not become state',()=>{
 const o=open(binding);
 A.equal(act(o,'TASK_STATE_WORKING','2026-02-30T12:00:00.000Z').connection,'unverified');
 const t=o.issue(),raw=result(binding);
 Object.defineProperty(raw.status,'state',{get(){throw Error('accessor invoked');}});
 A.equal(o.accept(t,binding,{jsonrpc:'2.0',id:t.requestId,result:raw}).connection,'unverified');
 A.equal(act(o,'TASK_STATE_REJECTED').lastProviderState,'provider_rejected');
 A.equal(o.view().canCancel,false);
});
