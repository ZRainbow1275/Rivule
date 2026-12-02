import test from 'node:test';
import A from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createTwoEcosystems} from '../workspace/two-ecosystems-fixture.mjs';
import {projectSquad} from '../adapter/dsh-squad-readback-fixture.mjs';
import {makeAgnoA2aReadbackFixture} from '../adapter/agno-a2a-task-readback-fixture.mjs';
const project='fixture-manual',squad={project,work:'fixture-draft',seat:'fixture-dsh-seat',attempt:'fixture-draft-attempt',epoch:1,provider:'dsh-squad',region:'fixture-cn',providerRef:'fixture-delegation'};
const agno={project,work:'fixture-verify',seat:'fixture-a2a-seat',attempt:'fixture-check-attempt',epoch:1,provider:'agno-a2a',region:'fixture-intl',providerRef:'fixture-task-id'};
const dshBinding={delegation:squad.providerRef,route:'RELAY',sendingNode:'fixture-sender',recipientNode:'fixture-worker',organization:'fixture-org'};
const sd=(delivery,execution=null,result=null,patch={})=>({...dshBinding,source:'fixture-outbound-node',delivery,execution,result,...patch});
const a2aBinding={owner:'fixture-owner',seat:agno.seat,task:agno.work,attempt:agno.attempt,epoch:1,region:'intl-fixture',instanceRef:'fixture-host',endpointRef:'fixture-endpoint',accountRef:'fixture-account',principal:'sa:fixture-review-bot',agent:'fixture-agent',context:'fixture-context',remoteTask:agno.providerRef,
 contract:'a2a-jsonrpc-1.0.1',version:'3.2.1',authorizationEnforced:true,tenantMode:'fixture-single-tenant',scopes:['agents:fixture-agent:read'],grant:'synthetic_original_task_metadata'};
function open(t,fn){
 const dir=mkdtempSync(join(tmpdir(),'rivule-eco-'));let db,app;
 const restart=()=>{db?.close();db=new DatabaseSync(join(dir,'journal.db'));app=createTwoEcosystems(db,{enabled:true});};
 restart();t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 return {restart,get app(){return app;},openSecond:()=>{const d=new DatabaseSync(join(dir,'journal.db'));t.after(()=>d.close());return createTwoEcosystems(d,{enabled:true});}};
}
test('one coordinator and two independent ecosystems: DSH disconnect, A2A delivers, original DSH resumes',async t=>{
 const lab=open(t),traffic=[],trace=[];
 const snapshot=label=>trace.push({label,cards:lab.app.board(project)});
 function syntheticAdmit(b){const ticket=lab.app.reserve(b);if(ticket.state==='synthetic_send_once')traffic.push(['SYNTHETIC_POST',b.provider,b.providerRef]);return ticket.state;}
 const dshRead=(seq,raw)=>{traffic.push(['SYNTHETIC_DSH_NODE_READ',squad.providerRef]);return lab.app.observe(squad,seq,projectSquad(dshBinding,raw).state).state;};
 const a2a=makeAgnoA2aReadbackFixture({enabled:true,resolveBinding:async()=>a2aBinding,invokeSynthetic:async call=>{
  A.equal(call.accountRef,'fixture-account');A.equal(call.request.method,'GetTask');A.deepEqual(call.request.params,{id:agno.providerRef,historyLength:0});
  traffic.push(['SYNTHETIC_A2A_GET_TASK',call.request.params.id]);
  return {jsonrpc:'2.0',id:call.request.id,result:{id:agno.providerRef,contextId:'fixture-context',status:{state:'TASK_STATE_COMPLETED',get message(){throw Error('must not fetch message');}}}};
 }});
 for(const b of [squad,agno]){A.equal(lab.app.stage(b).state,'planned');A.equal(syntheticAdmit(b),'synthetic_send_once');}
 snapshot('两单已登记，等待回执');
 A.equal(dshRead(1,sd('STORED_BY_RELAY')),'relay_has_envelope');snapshot('DSH 中继存单，节点未收');
 A.equal(dshRead(2,undefined),'readback_unavailable');lab.restart();
 A.equal(syntheticAdmit(squad),'original_read_only');
 const done=await a2a.inspect(a2aBinding.owner,agno.seat,agno.work);
 A.equal(lab.app.observe(agno,1,done.state).state,'provider_done_review_required');
 A.equal(lab.app.attachArtifact(agno,1,{digestVerified:true}).state,'artifact_waits_for_owner_review');
 snapshot('DSH 待读回，A2A 成果待验');
 A.equal(dshRead(3,sd('RECEIVED_BY_NODE','WAITING_HUMAN')),'provider_waits_for_input');snapshot('DSH 回到原单，等待成员决定');
 A.equal(dshRead(4,sd('RECEIVED_BY_NODE','COMPLETED','verified_result_metadata')),'provider_done_review_required');snapshot('DSH 已完成，但还没验收文件');
 A.equal(lab.app.attachArtifact(squad,4,{digestVerified:true}).state,'artifact_waits_for_owner_review');snapshot('两份成果分别待验');
 for(const b of [squad,agno])A.equal(traffic.filter(v=>v[0]==='SYNTHETIC_POST'&&v[1]===b.provider).length,1);
 A.equal(lab.app.board(project).length,2);A.equal(lab.app.accept,undefined);A.equal(lab.app.handoff,undefined);
 if(process.env.RIVULE_TRACE==='1')process.stdout.write('TRACE '+JSON.stringify({trace,traffic})+'\n');
});
test('lost submission result and two concurrent coordinators do not issue new writes',t=>{
 const lab=open(t);const second=lab.openSecond();lab.app.stage(squad);
 A.equal(second.reserve(squad).state,'synthetic_send_once');A.equal(lab.app.reserve(squad).state,'original_read_only');
 A.equal(lab.app.reserve({...squad,providerRef:'fixture-new-id',attempt:'fixture-new-attempt'}).state,'not_visible');
 A.equal(lab.app.board(project)[0].state,'submission_unknown');
 lab.restart();A.equal(lab.app.reserve(squad).state,'original_read_only');
});
test('DSH data requires exact node, organization and original delegation; relay and receipt are separate',()=>{
 for(const [k,v] of Object.entries({delegation:'fixture-different',recipientNode:'fixture-different',organization:'fixture-different',source:'fixture-relay-observer'}))
  A.equal(projectSquad(dshBinding,sd('RECEIVED_BY_NODE','RUNNING',null,{[k]:v})).state,'readback_unavailable',k);
 A.equal(projectSquad(dshBinding,sd('STORED_BY_RELAY','COMPLETED','verified_result_metadata')).state,'readback_unavailable');
 A.equal(projectSquad(dshBinding,sd('RECEIVED_BY_NODE','COMPLETED')).state,'peer_has_envelope');
 A.equal(projectSquad(dshBinding,sd('RECEIVED_BY_NODE')).state,'peer_has_envelope');
 const direct={...dshBinding,route:'DIRECT'};
 A.equal(projectSquad(direct,sd('STORED_BY_RELAY',null,null,{route:'DIRECT'})).state,'readback_unavailable');
 A.equal(projectSquad(direct,sd('RECEIVED_BY_NODE',null,null,{route:'DIRECT'})).state,'peer_has_envelope');
});
test('delayed or conflicting provider events and wrong scope cannot infect the other row',t=>{
 const lab=open(t);for(const b of [squad,agno]){lab.app.stage(b);lab.app.reserve(b);}
 A.equal(lab.app.observe({...squad,seat:agno.seat},2,'provider_done_review_required').state,'not_visible');
 A.equal(lab.app.observe({...squad,epoch:2},2,'running').state,'not_visible');
 A.equal(lab.app.observe(agno,1,'relay_has_envelope').state,'not_visible');
 A.equal(lab.app.observe(squad,1,'running').state,'running');
 A.equal(lab.app.observe(squad,2,'relay_has_envelope').state,'older_provider_stage');
 A.equal(lab.app.observe(squad,2,'delivery_expired').state,'conflicting_delivery');
 A.equal(lab.app.observe(squad,3,'provider_done_review_required').state,'provider_done_review_required');
 A.equal(lab.app.observe(squad,4,'provider_failed').state,'terminal_conflict');
 A.equal(lab.app.observe(squad,2,'readback_unavailable').state,'not_visible');
 A.equal(lab.app.board(project)[1].state,'submission_unknown');
});
test('a provider success or another row’s evidence cannot assert artifact acceptance',t=>{
 const lab=open(t);lab.app.stage(squad);lab.app.reserve(squad);
 A.equal(lab.app.attachArtifact(squad,0,{digestVerified:true}).state,'not_visible');
 lab.app.observe(squad,1,'provider_done_review_required');
 A.equal(lab.app.attachArtifact({...squad,region:'fixture-intl'},1,{digestVerified:true}).state,'not_visible');
 A.equal(lab.app.attachArtifact(squad,1,{digestVerified:false}).state,'not_visible');
 lab.app.observe(squad,2,'readback_unavailable');
 A.equal(lab.app.attachArtifact(squad,1,{digestVerified:true}).state,'not_visible');
 A.deepEqual(lab.app.board('fixture-unrelated'),[]);
});
