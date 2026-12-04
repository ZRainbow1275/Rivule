import test from 'node:test';
import A from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
import {viewBoardWithWorkspace as view} from '../workspace/board-workspace-readback.mjs';
import {openDurableProviderStageProjection as connect} from '../workspace/provider-stage-readback.mjs';
const qq={lane:'fixture-qq',owner:'fixture-local',work:'fixture-research',epoch:1,
 region:'domestic',destRegion:'domestic',label:'research',channel:'qq',room:'fixture-room-a',scope:'fixture-workspace-read',grant:1,project:'fixture-project'};
const sameScopeRoom={...qq,lane:'fixture-qq-other',room:'fixture-room-b'};
const dc={...qq,lane:'fixture-dc',region:'intl',destRegion:'intl',channel:'discord',room:'fixture-room-c',label:'review'};
const ds={node:'fixture-node',peer:'fixture-peer',delegation:'fixture-original',route:'RELAY',region:'domestic',epoch:1};
const record={transport:200,provenNode:ds.node,body:{found:true,direction:'OUTGOING',peerNodeId:ds.peer,delegationId:ds.delegation,status:'RUNNING',deliveryStatus:'RECEIVED_BY_NODE',revision:1}};
const ctx=(r,branch)=>({project:r.project,region:'fixture-'+r.region,session:'fixture-session-'+branch,workspace:'fixture-files-'+branch,kind:'root',verified:true});
const root=ctx(qq,'root'), child={...ctx(qq,'child'),workspace:root.workspace,kind:'shared',parent:root.session};
const fork={...ctx(dc,'fork'),kind:'fork',parent:'fixture-session-root-intl',checkpoint:'fixture-saved',checkpointWorkspace:'fixture-files-root-intl'};
const world={bindings:[{...qq,session:child.session},{...dc,session:fork.session}], observations:[root,child,ctx(dc,'root-intl'),fork],
 checkpoints:[{project:dc.project,region:'fixture-intl',checkpoint:fork.checkpoint,workspace:fork.checkpointWorkspace,state:'saved'}]};
const register=t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());const f=openStatusFence(db);
 for(const item of [qq,sameScopeRoom,dc])A.equal(f.register(item),'registered');
 return {db,f};
};
test('one board snapshot labels current QQ and Discord separately; same scope in another room gets no lineage',t=>{
 const {db,f}=register(t);
 f.observe({...dc,revision:1,stage:'queued',seen:100,proof:'own_source_read'},100);
 const before=db.prepare('SELECT total_changes() AS n').get().n;
 let calls=0;const facade={viewBoard(rows,now){calls++;return f.viewBoard(rows,now);}};
 const result=view(facade,[dc,qq,sameScopeRoom,qq],100,world);
 A.equal(calls,1);
 A.deepEqual(result.cards.map(x=>x.workspaceLineage?.relation),['from_checkpoint','shared_workspace',undefined,'shared_workspace']);
 A.equal(result.cards[0].stage,'queued');
 A.equal(result.cards[1].status,'needs_fresh_read');
 A.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
 A.doesNotMatch(JSON.stringify(result),/fixture-|\/private|session/);
});
test('gateway refusal hides lineage but leaves the original handed-off notification awaiting its receipt',t=>{
 const {f}=register(t);const x=connect(f,qq,'dsh',ds);
 A.equal(x.accept(x.issue(100),record,100),'stored');
 const c=f.claim(qq,100);A.equal(f.take(qq,c.ticket,100).status,'offline_handoff');
 A.equal(x.accept(x.issue(101),{transport:403},101),'held_without_source');
 const got=view(f,[qq,dc],102,world).cards;
 A.equal(got[0].status,'source_authorization_required');A.equal(got[0].workspaceLineage,undefined);
 A.equal(got[0].receipt,'awaiting_receipt');
 A.equal(got[1].workspaceLineage.relation,'from_checkpoint');
});
test('new grant and epoch require a new exact workspace binding; stale or mismatched requests fail safely',t=>{
 const {f}=register(t);
 A.equal(f.revoke(qq.lane,qq.owner,qq.grant),'revoked');
 const newQQ={...qq,grant:2,epoch:2};
 A.equal(f.register(newQQ),'registered');
 const [old,now,wrong]=view(f,[qq,newQQ,{...dc,room:qq.room}],100,world).cards;
 A.deepEqual(old,{status:'not_authorized'});A.equal(now.workspaceLineage,undefined);
 A.deepEqual(wrong,{status:'not_authorized'});
 A.equal(view(f,[dc],100,{...world,checkpoints:[]}).cards[0].workspaceLineage.status,'lineage_unconfirmed');
});
