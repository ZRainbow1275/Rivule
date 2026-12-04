import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openStatusFence} from './status-channel-fence.mjs';
import {openDurableArtifactLedger} from './durable-artifact-readback.mjs';
import {renderReplay} from './board-replay.mjs';

const bytes=Buffer.from('synthetic text for review');
const digest=createHash('sha256').update(bytes).digest('hex');
const root={lane:'fixture-qq',owner:'fixture-owner',work:'fixture-brief',epoch:1,region:'domestic',destRegion:'domestic',label:'research',channel:'qq',room:'fixture-qq-room',scope:'fixture-scope',grant:1,project:'fixture-project'};
const qq=root,dc={...root,lane:'fixture-dc',work:'fixture-peer-note',region:'intl',destRegion:'intl',label:'review',channel:'discord',room:'fixture-dc-room'};
const pin=(s,n)=>({...s,outputRevision:n,session:'fixture-session-'+s.channel,workspace:'fixture-files-'+s.channel,checkpoint:'fixture-save-'+n,digest});
const lineage=p=>({bindings:p,observations:p.map(({session,workspace,project,region})=>({session,workspace,project,region:'fixture-'+region,kind:'root',verified:true}))});
const reviewer=verdict=>({actor:'fixture-human-reviewer',verdict});
export function collectReviewReplay(){
 const db=new DatabaseSync(':memory:'),original=openStatusFence(db),l=openDurableArtifactLedger(db,original);
 let p=[pin(qq,1),pin(dc,1)];const rows=[];
 const read=(i,n)=>A.equal(l.finishRead(p[i],l.beginRead(p[i],n),{state:'bytes',bytes,checkpoint:p[i].checkpoint,checkpointCommitted:true},n),'verified');
 const phase=(s,stage,seen,revision)=>A.equal(original.observe({...s,stage,seen,revision,proof:'own_source_read'},seen),'stored');
 const frame=(label,n)=>rows.push({label,cards:l.view(p,n,lineage(p)).cards});
 const done='provider_done_review_required';
 try{
  for(const [i,s] of [qq,dc].entries()){A.equal(original.register(s),'registered');A.equal(l.pin(p[i],100),'pinned');read(i,100);}
  phase(qq,'running_record_only',100,1);phase(dc,done,100,1);
  const notice=original.claim(dc,100);A.equal(original.take(dc,notice.ticket,100).status,'offline_handoff');
  frame('都有产物，只有一单可验收',100);
  A.equal(l.recordMockReview(p[1],reviewer('changes_requested'),101,lineage(p)),'recorded');
  frame('Discord 退回，通知仍等原回执',101);
  const prev=p[1];p=[p[0],pin(dc,2)];A.equal(l.pin(p[1],102),'pinned');read(1,102);
  A.equal(l.recordMockReview(prev,reviewer('accepted'),102,lineage([p[0],prev])),'output_changed');
  frame('新稿到达，旧稿结论不沿用',102);
  A.equal(l.recordMockReview(p[1],reviewer('accepted'),103,lineage(p)),'recorded');
  phase(qq,done,103,2);
  frame('Discord 新稿通过，QQ 刚进入验收',103);
  const found=l.beginRead(p[1],104);A.equal(l.finishRead(p[1],found,{state:'forbidden'},104),'held');
  frame('Discord 撤下产物与验收结果',104);
  return rows;
 }finally{db.close();}
}
export const renderReviewReplay=()=>renderReplay(collectReviewReplay(),{
 title:'双渠道验收回放',splitReview:true,intro:'同一份产物才沿用同一个验收结果。展开每一步，对照原单、产物、验收与通知。'
});
