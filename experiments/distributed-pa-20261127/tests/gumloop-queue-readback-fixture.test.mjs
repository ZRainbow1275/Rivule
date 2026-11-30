import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyGumloopQueueReadback as classify} from '../adapter/gumloop-queue-readback-fixture.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
const text='把公开资料里的三种交付日期按顺序排列。';
const o='https://api.gumloop.com', path='/api/v1/sessions/sess_local';
function fixture(){
 const common={fixtureVerified:true,currentPrivateAccess:true,singleUseSession:true,publicTextOnly:true,noExternalTools:true,origin:o,method:'GET',
   sessionId:'sess_local',teamId:'team_local',senderId:'user_local',httpStatus:200};
 return {enabled:true,binding:{agentId:'agent_local',sessionId:'sess_local',teamId:'team_local',senderId:'user_local',
  inputDigest:createHash('sha256').update(text).digest('hex'),
  receipt:{source:'recorded_original_queued_post',origin:o,method:'POST',path:path+'/messages',teamId:'team_local',senderId:'user_local',
   delivery:'queued',httpStatus:202,body:{status:'accepted',message_id:'msg_original'},originalInput:text,idempotencyKey:'local-original',
   attachmentCount:0,stream:false}},
  queue:{...common,path:path+'/queue',body:{queue:[]}},
  transcript:{...common,path,body:{session:{id:'sess_local',agent_id:'agent_local',agent_team_id:'team_local', creator:{id:'user_local'},agent_tools:[],
   state:'completed',messages:[]}}}};
}
const job=(id='msg_original',input=text)=>({id,input,state:'queued',position:1});
const user=(id='msg_original')=>({id,role:'user',creator_id:'user_local',content:text,parts:null});
const expect=(f,s)=>assert.deepEqual(classify(f),{state:s});
test('defaults off, requires original stored POST, never resumes after cancellation',()=>{
 expect({},'disabled');
 let f=fixture(); delete f.binding.receipt; expect(f,'awaiting_original_storage_receipt');
 for (const edit of [x=>x.delivery='immediate',x=>x.httpStatus=200,x=>x.body.message_id='../../elsewhere',x=>x.stream=true,x=>x.originalInput='changed']){
  f=fixture();edit(f.binding.receipt);expect(f,'awaiting_original_storage_receipt');
 }
 f=fixture();f.binding.canceled=true;expect(f,'canceled_locally_do_not_retry');
});
test('same wording in a different queue entry does not adopt another receipt ID',()=>{
 const f=fixture();f.queue.body.queue=[job('qmsg_other')];expect(f,'original_message_location_unknown');
 f.queue.body.queue=[job()];expect(f,'original_message_waiting_in_queue');
 f.queue.body.queue=[job('msg_original','different')];expect(f,'original_input_unproven');
 f.queue.body.queue=[job(),job()];expect(f,'queue_snapshot_unproven');
});
test('leaving queue is inconclusive; transcript proves appearance, not completion',()=>{
 const f=fixture();expect(f,'original_message_location_unknown');
 f.transcript.body.session.messages=[user('msg_other')];expect(f,'original_message_location_unknown');
 f.transcript.body.session.messages=[user(),{id:'msg_answer',role:'assistant',creator_id:null,content:'看起来已回答。'}];
 expect(f,'original_message_recorded_execution_unproven');
 f.transcript.body.session.state='approval_required';expect(f,'original_message_recorded_human_step_pending');
 f.queue.body.queue=[job()];expect(f,'observations_overlap_recheck_original');
});
test('refuses cross-team, wrong creator, false scopes and privilege payloads',()=>{
 for (const edit of [f=>f.transcript.body.session.agent_team_id='team_other',f=>f.transcript.body.session.creator.id='user_other',
 f=>f.transcript.body.session.agent_tools=[{}],f=>f.transcript.body.session.incognito=true]){
  const f=fixture();edit(f);expect(f,'transcript_snapshot_unproven');
 }
 const f=fixture();f.queue.currentPrivateAccess=false;f.queue.body.verified=true;expect(f,'queue_scope_unproven');
 const g=fixture();g.transcript.path=path+'/queue';expect(g,'transcript_scope_unproven');
});
test('authorization, disappeared record, and transient failures remain distinct',()=>{
 for(const [httpStatus,s] of [[401,'read_not_authorized'],[403,'read_not_authorized'],[404,'original_session_unavailable'],
 [410,'original_session_unavailable'],[429,'read_not_conclusive'],[500,'read_not_conclusive']]){
  for(const lane of ['queue','transcript']){const f=fixture();f[lane].httpStatus=httpStatus;expect(f,s);}
 }
});
test('shape bounds and wrong owner prevent transcript content from becoming a receipt',()=>{
 const f=fixture();f.transcript.body.session.messages=[{...user(),creator_id:'user_other'}];expect(f,'original_input_unproven');
 f.transcript.body.session.messages=[{...user(),parts:[{type:'file'}]}];expect(f,'original_input_unproven');
 f.transcript.body.session.messages=Array.from({length:17},(_,n)=>user('msg_'+n));expect(f,'transcript_snapshot_unproven');
});

test('Gumloop queue-to-transcript replay: only the independent task can be accepted',t=>{
 const input=fixture(),original='queued-material',peer='independent-brief',merge='merge-originals',scope='gumloop-demo';
 const dir=mkdtempSync(join(tmpdir(),'rivule-gumloop-'));
 const file=join(dir,'board.sqlite');
 const h=s=>createHash('sha256').update(s).digest('hex');
 const make=()=>{
  const db=new DatabaseSync(file);
  const j=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
  });j.prepare();return {db,...j};
 };
 let left=make();const right=make();t.after(()=>{left.db.close();right.db.close();rmSync(dir,{recursive:true,force:true});});
 const owner={scope,role:'coordinator',subject:'owner'},a={scope,role:'worker',subject:'gumloop-seat'},b={scope,role:'worker',subject:'brief-seat'};
 const write=(j,v,auth,task,type,fields={},profile)=>j.append({auth,at:v+20,expectedVersion:v,command:{id:'event-'+(v+1),task,type,...fields},profile});
 for(const [v,task,requires] of [[0,original,[]],[1,peer,[]],[2,merge,[original,peer]]])
  assert(write(left,v,owner,task,'add',{capability:'verify',inputDigest:task===original?input.binding.inputDigest:h(task),requires,allowedRegions:['us']}).committed);
 const route=(j,v,auth,task,provider,receipt)=>{
  const profile={worker:auth.subject,provider,lane:provider,ready:true,authorized:true,capabilities:['verify'],dataRegions:['us']};
  assert(write(j,v,auth,task,'claim',{worker:auth.subject,leaseMs:500},profile).committed);
  assert(write(j,v+1,auth,task,'begin',{fence:1},profile).committed);
  assert(write(j,v+2,auth,task,'acknowledged',{fence:1,receipt}).committed);
 };
 route(left,3,a,original,'gumloop-fixture',input.binding.receipt.body.message_id);
 const readLedger=()=>[left.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),left.outboxAfter(scope)];
 const frames=[];
 const take=(phase,decision)=>{
  const before=readLedger();
  const result=classify(input);
  assert.deepEqual(result,{state:decision});
  assert.deepEqual(readLedger(),before);
  const cards=Object.fromEntries(left.projectAll(scope).cards.map(x=>[x.task,x]));
  assert.equal(cards[original].state,'running');
  assert.equal(cards[merge].state,'blocked');
  const began=left.outboxAfter(scope).filter(x=>x.task===original&&x.phase==='begin');
  assert.equal(began.length,1);
  frames.push({phase,decision:result.state,peer:cards[peer].state,merge:cards[merge].state,begins:began.length});
 };
 input.queue.body.queue=[job()];take('queued','original_message_waiting_in_queue');
 input.queue.body.queue=[job('qmsg_other')];
 const before=readLedger();left.db.close();left=make();assert.deepEqual(readLedger(),before);
 take('missing','original_message_location_unknown');
 route(right,6,b,peer,'other-fixture','brief-receipt');
 assert(write(right,9,b,peer,'reported',{fence:1,receipt:'brief-receipt',artifact:h(peer)}).committed);
 assert(write(right,10,owner,peer,'accept',{fence:1,artifact:h(peer)}).committed);
 const versionUnboundReply='本地样本：这是一句没有原执行版本的回复。';
 input.transcript.body.session.messages=[user(),{id:'msg_answer',role:'assistant',creator_id:null,content:versionUnboundReply}];
 take('recorded','original_message_recorded_execution_unproven');
 input.queue.body.queue=[job()];take('overlap','observations_overlap_recheck_original');
 assert.deepEqual(frames.map(x=>x.peer),['ready','ready','accepted','accepted']);
 const replay=JSON.stringify(frames);
 for(const secret of [text,versionUnboundReply,input.binding.inputDigest,input.binding.sessionId,input.binding.receipt.idempotencyKey,input.binding.receipt.body.message_id])assert(!replay.includes(secret));
 if(process.env.RIVULE_GUMLOOP_REPLAY==='1')console.log('RIVULE_GUMLOOP_REPLAY:'+replay);
});
