import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyGumloopQueueReadback as classify} from '../adapter/gumloop-queue-readback-fixture.mjs';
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
