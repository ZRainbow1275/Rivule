import test from 'node:test';
import A from 'node:assert/strict';
import {createCueQuiescenceFixture} from '../adapter/manus-cue-quiescence-fixture.mjs';
const b={owner:'fixture-owner',seat:'fixture-east',task:'fixture-brief',attempt:'fixture-run',region:'fixture-intl',
 epoch:1,agent:'fixture-cue',main:'fixture-main',originMessage:'fixture-message'};
const p={...b,target:'fixture-child',correlation:'exact-child',observedAt:1000};
const delivered={state:'observed_delivery',messageId:b.originMessage};
const fixture=(approve=()=>true,t=1010)=>createCueQuiescenceFixture({enabled:true,clock:()=>t,verifyCorrelation:approve});
function get(status='stopped',background=false,props={}){
 return {ok:true,task:{id:p.target,status,task_type:'agent_subtask',has_running_background_jobs:background,...props}};
}
function check(f,s,meta=get(),proof=p,delivery=delivered,binding=b){
 A.deepEqual(f.classify(binding,proof,delivery,meta),{state:s});
}
test('disabled by default and synthetic-only',()=>{
 A.deepEqual(createCueQuiescenceFixture().classify(b,p,delivered,get()),{state:'disabled'});
 A.throws(()=>createCueQuiescenceFixture({enabled:true}),/synthetic/);
});
test('owner review or returned request id never proves the original user message',()=>{
 const f=fixture();
 check(f,'original_delivery_unverified',get(),p,{state:'owner_review',messageId:b.originMessage});
 check(f,'original_delivery_unverified',get(),p,{state:'observed_delivery',messageId:'fixture-neighbor-message'});
});
test('same original thread is persistent; it can be idle while attempt is unbound',()=>{
 const f=fixture(),head={...p,target:b.main,correlation:'main-only'};
 check(f,'main_stopped_attempt_not_closed',get('stopped',false,{id:b.main,task_type:'standard'}),head);
 check(f,'not_verified',get('stopped',false,{id:p.target,task_type:'agent_subtask'}),head);
});
test('stopped with active background jobs is open; old payload without flag stays unknown',()=>{
 const f=fixture();
 check(f,'provider_background_work_running',get('stopped',true));
 const old=get();delete old.task.has_running_background_jobs;
 check(f,'provider_background_state_unverified',old);
 check(f,'provider_background_state_unverified',get('stopped','false'));
});
test('exact child quiescent reaches human review only',()=>{
 const f=fixture();check(f,'exact_child_stopped_needs_review');
 A.equal(f.accept,undefined);A.equal(f.send,undefined);A.equal(f.confirmAction,undefined);
});
test('waiting and running do not resume; errors get exact-child label only',()=>{
 const f=fixture();
 check(f,'provider_running',get('running',true));
 check(f,'provider_waiting_no_action',get('waiting',false));
 check(f,'provider_error_exact_child',get('error'));
 check(f,'not_verified',get('deleted'));
});
test('nearby child and swapped credential lane fail closed',()=>{
 const f=fixture();
 check(f,'not_verified',get('stopped',false,{id:'fixture-different-child'}));
 check(f,'not_verified',get('stopped',false,{task_type:'project'}));
 for(const q of [{seat:'fixture-west'},{attempt:'fixture-later'},{epoch:2},{region:'fixture-cn'},{agent:'fixture-cueos'},{originMessage:'fixture-other'}])
  check(f,'not_verified',get(),{...p,...q});
});
test('current binding still requires task-specific host witness and fresh timestamp',()=>{
 const f=fixture(()=>false);
 check(f,'not_verified');
 check(fixture(()=>{throw Error('off');}),'not_verified');
 check(fixture(()=>true,121001),'not_verified');
 check(fixture(()=>true,999),'not_verified');
});
test('metadata projection ignores names, other account fields and attachments',()=>{
 const f=fixture(),m=get();let n=0;
 for(const k of ['title','owner','artifacts','task_url'])Object.defineProperty(m.task,k,{enumerable:true,get(){n++;return 'never-read';}});
 check(f,'exact_child_stopped_needs_review',m);
 A.equal(n,0);
});
test('getter on a required field never runs; not an authorized host proof',()=>{
 const f=fixture(),m=get();let n=0;
 Object.defineProperty(m.task,'status',{enumerable:true,get(){n++;return 'stopped';}});
 check(f,'not_verified',m);A.equal(n,0);
});
test('trusted host verifies the selected detail snapshot as well as attempt correlation',()=>{
 const f=fixture((w,m,original)=>w.target===m.id&&original.messageId===w.originMessage&&m.background===true);
 check(f,'provider_background_work_running',get('stopped',true));
 check(f,'not_verified',get('stopped',false));
});
