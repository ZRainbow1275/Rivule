import test from 'node:test';
import A from 'node:assert/strict';
import {BailianCompatibleTurn} from '../adapter/bailian-compatible-turn-lab.mjs';
import {createNativeReadbackLab} from '../experiments/distributed-pa-20261127/adapter/dsh-native-readback-lab.mjs';
import {createCueQuiescenceFixture} from '../experiments/distributed-pa-20261127/adapter/manus-cue-quiescence-fixture.mjs';

const b={account:'synthetic',workspace:'ws_pilot',region:'cn-beijing',agent:'agent_pilot',session:'sess_pilot',turn:'turn_pilot'};
const d={node:'fixture-start',peer:'fixture-runner',delegation:'fixture-pilot',route:'RELAY'};
const c={owner:'fixture-owner',seat:'fixture-seat',task:'fixture-pilot',attempt:'fixture-attempt',region:'fixture-intl',epoch:1,
 agent:'fixture-agent',main:'fixture-main',originMessage:'fixture-original'};
const clock=()=>5_000;
const proof={...c,target:'fixture-child',correlation:'exact-child',observedAt:4_900};
const origin={state:'observed_delivery',messageId:c.originMessage};
const cueBody=(p,status,bg)=>({ok:true,task:{id:p.target,status,task_type:p.correlation==='exact-child'?'agent_subtask':'standard',has_running_background_jobs:bg}});
const turn=(status,fields={})=>({id:b.turn,object:'agent.session.turn',session_id:b.session,agent_id:b.agent,subagent_id:null,status,...fields});
const delegation=(deliveryStatus,status,revision,fields={})=>({found:true,direction:'OUTGOING',peerNodeId:d.peer,delegationId:d.delegation,deliveryStatus,status,revision,...fields});
const cue=()=>createCueQuiescenceFixture({enabled:true,clock,verifyCorrelation:(p,task,original)=>
 p.target===task.id&&original.messageId===c.originMessage&&new Set(['fixture-child','fixture-main']).has(task.id)});
const all=()=>({dsh:createNativeReadbackLab(d),ali:new BailianCompatibleTurn(b),manus:cue()});

test('relay stored / absent original roots / stopped main are not completed candidates',()=>{
 const {dsh,ali,manus}=all();
 A.deepEqual(dsh.observe(1,d.node,delegation('STORED_BY_RELAY','QUEUED',1)),
  {connection:'current',delivery:'STORED_BY_RELAY',execution:'QUEUED',decision:null});
 A.equal(ali.receive(ali.prepare(b),404,null),'read-unconfirmed');
 A.equal(ali.snapshot().terminal,null);
 const main={...proof,target:c.main,correlation:'main-only'};
 A.equal(manus.classify(c,main,origin,cueBody(main,'stopped',false)).state,'main_stopped_attempt_not_closed');
});

test('same observed original can be waiting; human approval stays at provider',()=>{
 const {dsh,ali,manus}=all();
 A.equal(dsh.observe(1,d.node,delegation('RECEIVED_BY_NODE','WAITING_HUMAN',1)).decision,'receiver_decides');
 A.equal(ali.receive(ali.prepare(b),200,turn('waiting')),'matched');
 A.equal(ali.snapshot().approval,'inspect-original');A.equal(ali.snapshot().terminal,null);
 A.equal(manus.classify(c,proof,origin,cueBody(proof,'waiting',true)).state,'provider_waiting_no_action');
});

test('missing read or wrong lineage only leaves last observation, never re-issues',()=>{
 const {dsh,ali,manus}=all();
 dsh.observe(1,d.node,delegation('RECEIVED_BY_NODE','RUNNING',3));
 A.deepEqual(dsh.observe(2,d.node,delegation('RECEIVED_BY_NODE','COMPLETED',4,{peerNodeId:'fixture-stranger'})),
  {connection:'unavailable',delivery:'RECEIVED_BY_NODE',execution:'RUNNING',decision:null});
 A.equal(dsh.observe(1,d.node,delegation('RECEIVED_BY_NODE','COMPLETED',9)).connection,'older_poll');
 const late=ali.prepare(b);
 ali.receive(ali.prepare(b),200,turn('in_progress'));
 A.equal(ali.receive(ali.prepare(b),200,turn('completed',{subagent_id:'sub_other'})),'unbound-root-response');
 A.equal(ali.receive(late,200,turn('completed')),'stale');
 A.equal(ali.snapshot().lastRootStage,'in_progress');A.equal(ali.snapshot().read,'unbound-root-response');
 A.equal(manus.classify(c,{...proof,epoch:2},origin,cueBody(proof,'stopped',false)).state,'not_verified');
 A.equal(manus.classify(c,proof,{...origin,messageId:'fixture-other'},cueBody(proof,'stopped',false)).state,'original_delivery_unverified');
 for(const provider of [dsh,ali,manus])for(const k of ['send','dispatch','resume','approve'])A.equal(typeof provider[k],'undefined');
});

test('native termination routes onward to evidence, not automatic acceptance',()=>{
 const {dsh,ali,manus}=all();
 A.equal(dsh.observe(1,d.node,delegation('RECEIVED_BY_NODE','COMPLETED',4)).decision,'artifact_review_pending');
 ali.receive(ali.prepare(b),200,turn('completed'));
 A.equal(ali.snapshot().terminal,'completed');A.equal(ali.snapshot().artifact,'unverified');
 A.equal(manus.classify(c,proof,origin,cueBody(proof,'stopped',true)).state,'provider_background_work_running');
 A.equal(manus.classify(c,proof,origin,cueBody(proof,'stopped',undefined)).state,'provider_background_state_unverified');
 A.equal(manus.classify(c,proof,origin,cueBody(proof,'stopped',false)).state,'exact_child_stopped_needs_review');
});
