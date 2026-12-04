import test from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openStatusFence} from '../workspace/status-channel-fence.mjs';
import {viewBoardWithArtifact as view} from '../workspace/board-artifact-readback.mjs';
import {collectReplay,renderReplay} from '../workspace/board-replay.mjs';
const project='fixture-project';
const qq={lane:'fixture-qq',owner:'fixture-owner',work:'fixture-work',epoch:1,region:'domestic',destRegion:'domestic',label:'research',channel:'qq',room:'fixture-qq-room',scope:'fixture-scope',grant:1,project};
const dc={...qq,lane:'fixture-dc',region:'intl',destRegion:'intl',channel:'discord',room:'fixture-dc-room',label:'review'};
const sibling={...qq,lane:'fixture-other',room:'fixture-other-room'};
const sessions=['fixture-root-qq','fixture-root-dc'],workspaces=['fixture-files-qq','fixture-files-dc'];
const data=Buffer.from('fixture only, no user file');const digest=x=>createHash('sha256').update(x).digest('hex');
const p=(row,i)=>({...row,session:sessions[i],workspace:workspaces[i],checkpoint:'fixture-commit-'+i,outputRevision:2,digest:digest(data)});
const q=p(qq,0),d=p(dc,1);
const read=(pin,seen=100,bytes=data)=>({...pin,digest:digest(bytes),matchedBytes:digest(bytes)===pin.digest,checkpointCommitted:true,state:'verified_bytes',seen});
const ok={bindings:[q,d],observations:[qq,dc].map((v,i)=>({project,region:'fixture-'+v.region,session:sessions[i],workspace:workspaces[i],kind:'root',verified:true})),
 manifests:[q,d],artifactReads:[read(q),read(d)]};
const register=t=>{
 const db=new DatabaseSync(':memory:'); t.after(()=>db.close());const f=openStatusFence(db);
 for(const r of [qq,dc,sibling])A.equal(f.register(r),'registered');
 A.equal(f.observe({...qq,revision:1,stage:'running_record_only',seen:100,proof:'own_source_read'},100),'stored');
 return {db,f};
};
test('bytes verified for a running task; same scope in another room still yields no artifact; one board read',t=>{
 const {db,f}=register(t);let count=0;const q={viewBoard(x,n){count++;return f.viewBoard(x,n);}};
 const old=db.prepare('select total_changes() as n').get().n;
 const batch=view(q,[sibling,qq,dc,qq],100,ok).cards;
 A.equal(count,1);A.equal(db.prepare('select total_changes() as n').get().n,old);
 A.equal(batch[0].artifact,undefined);A.equal(batch[1].stage,'running_record_only');
 A.equal(batch[2].status,'needs_fresh_read');
 A.deepEqual(batch.slice(1).map(c=>c.artifact),Array(3).fill({status:'artifact_verified'}));
 A.doesNotMatch(JSON.stringify(batch),/fixture-|checkpoint|[0-9a-f]{64}/);
});
test('rejects another work, room, region, grant, epoch, generation or checkpoint even for identical bytes',t=>{
 const {f}=register(t);
 const conflict={work:'fixture-work-other',room:'fixture-room-other',region:'intl',grant:2,epoch:2,outputRevision:1,workspace:'fixture-files-dc',session:'fixture-root-dc',checkpoint:'fixture-commit-1'};
 for(const [k,value]of Object.entries(conflict)){
  const proof={...read(q),[k]:value};
  A.deepEqual(view(f,[qq],100,{...ok,artifactReads:[proof]}).cards[0].artifact,{status:'artifact_unconfirmed'},k);
 }
});
test('digest mismatch, uncommitted output, future/stale reads, and duplicates never verify',t=>{
 const {f}=register(t);const proof=read(q);
 for(const faults of [
  [read(q,100,Buffer.from('wrong bytes'))],[{...proof,digest:digest('manual lie')}],[{...proof,checkpointCommitted:false}],
  [{...proof,state:'reported_only'}],[{...proof,seen:101}],[{...proof,seen:-21}],
  [proof,{...proof,digest:digest('second report')}],[]
 ]) A.deepEqual(view(f,[qq],100,{...ok,artifactReads:faults}).cards[0].artifact,{status:'artifact_unconfirmed'});
 A.deepEqual(view(f,[qq],221,ok).cards[0].artifact,{status:'artifact_unconfirmed'});
 A.deepEqual(view(f,[qq],100,{...ok,manifests:[q,{...q,outputRevision:3}]}).cards[0].artifact,{status:'artifact_unconfirmed'});
});
test('missing workspace proof and rotated grants do not reuse old output labels',t=>{
 const {f}=register(t);
 A.equal(view(f,[qq],100,{...ok,observations:[]}).cards[0].artifact,undefined);
 A.equal(f.revoke(qq.lane,qq.owner,1),'revoked');const next={...qq,grant:2,epoch:2};
 A.equal(f.register(next),'registered');
 const [old,current,still]=view(f,[qq,next,dc],100,ok).cards;
 A.deepEqual(old,{status:'not_authorized'});A.equal(current.artifact,undefined);
 A.deepEqual(still.artifact,{status:'artifact_verified'});
});
test('artifact refusal hides only that line, not the verified board stage or independent channel',t=>{
 const {f}=register(t);
 const refused={...read(q),digest:undefined,state:'forbidden'};
 for(const proofs of [[refused,read(d)],[refused,read(q),read(d)]]){
  const [a,b]=view(f,[qq,dc],100,{...ok,artifactReads:proofs}).cards;
  A.equal(a.artifact,undefined); A.equal(a.stage,'running_record_only');
  A.equal(a.workspaceLineage.status,'verified');A.deepEqual(b.artifact,{status:'artifact_verified'});
 }
});
test('actual offline replay separates executed from arrived and keeps receipt after source forbids',()=>{
 const steps=collectReplay().map(r=>r.cards.map(c=>c.artifact?.status??null));
 A.deepEqual(steps,[['artifact_verified','artifact_unconfirmed'],['artifact_verified','artifact_verified'],['artifact_verified',null],['artifact_verified',null]]);
 const [initial,absent,forbidden]=renderReplay().split('<details').slice(1);
 A.match(initial,/执行结束 · 待验收[\s\S]+产物待核对/);
 A.match(absent,/当前未核实[\s\S]+产物已核对[\s\S]+等待原回执/);
 A.match(forbidden,/原单读取需要授权[\s\S]+等待原回执/);
 A.doesNotMatch(forbidden.split('aria-label="Discord"')[1],/产物|工作区来源/);
 A.doesNotMatch(renderReplay(),/fixture-|<script|\shref=|\ssrc=|[0-9a-f]{64}/);
});
