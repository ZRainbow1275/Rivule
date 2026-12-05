import test from 'node:test';
import A from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openNativePauseMatrix} from '../workspace/native-pause-matrix.mjs';
const project='fixture-board';
const pin={provider:'crewai-amp',region:'fixture-region-amp',organization:'fixture-org',deployment:'fixture-deployment',board:project,attempt:'fixture-attempt-amp',binding:'fixture-binding',grantEpoch:3,kickoffId:'550e8400-e29b-41d4-a716-446655440000',contract:'amp-state'};
const grant={...pin,active:true,read:true};
const dsh={project,work:'fixture-dsh',seat:'fixture-dsh-seat',attempt:'fixture-dsh-try',epoch:1,source:'dsh',ref:'fixture-dsh-ref',region:'fixture-region-cn',node:'fixture-node',peer:'fixture-peer',route:'RELAY'};
const a2a={project,work:'fixture-a2a',seat:'fixture-a2a-seat',attempt:'fixture-a2a-try',epoch:1,source:'a2a',ref:'fixture-a2a-ref',region:'fixture-region-intl'};
const amp={work:'fixture-amp',seat:'fixture-amp-seat',pin};
const bindings={dsh,a2a,amp};
const rec=(state,body={},http=200)=>({request:pin,method:'GET',path:'/status/'+pin.kickoffId,http,body:{state,...body}});
const dshReply=(status,revision,extra={})=>({found:true,direction:'OUTGOING',delegationId:dsh.ref,peerNodeId:dsh.peer,deliveryStatus:'STORED_BY_RELAY',status,revision,...extra});
const make=()=>{const db=new DatabaseSync(':memory:');return [db,openNativePauseMatrix(db,bindings)];};
test('three native waits remain distinct from artifacts or approval',()=>{
 const [db,m]=make();
 m.recordDsh(m.startObserver(dsh.work),dsh.node,dshReply('WAITING_HUMAN',1));
 m.recordA2a(m.startObserver(a2a.work),a2a.ref,{state:'provider_waits_for_auth'});
 m.recordAmp(m.startAmp(grant),grant,rec('PAUSED',{flow_id:'fixture-flow'}));
 const [d,a,c]=m.view(grant);
 A.deepEqual([d.delivery,d.next,a.delivery,a.next,c.delivery,c.next],['STORED_BY_RELAY','native_input',null,'native_auth',null,'native_input']);
 A.ok(!Object.keys(m).some(k=>/approve|dispatch|notify|resume/i.test(k)));db.close();
});
test('interrupted DSH keeps its own status while AMP continues and A2A awaits artifact check',()=>{
 const [db,m]=make();
 m.recordDsh(m.startObserver(dsh.work),dsh.node,dshReply('FAILED',2,{errorCode:'EXECUTION_INTERRUPTED'}));
 m.recordA2a(m.startObserver(a2a.work),a2a.ref,{state:'provider_done_review_required'});
 m.recordAmp(m.startAmp(grant),grant,rec('RUNNING',{execution_origin:'hitl-resume'}));
 const [d,a,c]=m.view(grant);
 A.deepEqual([d.executor,a.next,c.execution,c.next],['interrupted','artifact_review','running',null]);db.close();
});
test('resuming observer does not accept an older outstanding request or overwrite the last pause',()=>{
 const [db,a]=make();a.recordAmp(a.startAmp(grant),grant,rec('PAUSED',{flow_id:'fixture-flow'}));
 const slow=a.startAmp(grant),b=openNativePauseMatrix(db,bindings),fresh=b.startAmp(grant);
 A.equal(b.view(grant)[2].connection,'checking');
 A.equal(b.recordAmp(fresh,grant,rec('',{},404)),'unconfirmed');
 A.equal(a.recordAmp(slow,grant,rec('SUCCESS')),'obsolete');
 A.deepEqual([b.view(grant)[2].connection,b.view(grant)[2].execution],['unconfirmed','paused']);db.close();
});
test('revoked or rotated grant hides only the AMP card values',()=>{
 const [db,m]=make({});m.recordDsh(m.startObserver(dsh.work),dsh.node,dshReply('WAITING_HUMAN',1));
 m.recordAmp(m.startAmp(grant),grant,rec('PAUSED',{flow_id:'fixture-flow'}));
 const bad={...grant,grantEpoch:4};
 A.equal(m.startAmp(bad),null);A.equal(m.recordAmp(m.startAmp(grant),bad,rec('SUCCESS')),'withheld');
 const [d,,c]=m.view(bad);A.equal(d.next,'native_input');
 A.deepEqual([c.connection,c.execution,c.next],['withheld',null,null]);db.close();
});
test('successful source result is unverified and removes all private fields',()=>{
 const [db,m]=make();
 A.equal(m.recordAmp(m.startAmp(grant),grant,rec('SUCCESS',{response_token:'fixture-secret',callback_url:'fixture-secret',result:'fixture-private'})),'current');
 const c=m.view(grant)[2];A.equal(c.next,'artifact_review');
 A.doesNotMatch(JSON.stringify(c),/fixture-secret|fixture-private|fixture-deployment|550e8400/);
 const stored=db.prepare('SELECT checkpoint FROM rv_amp_pause_lab').get().checkpoint;
 A.doesNotMatch(stored,/fixture-secret|fixture-private/);db.close();
});
test('AMP results cannot cross card, provider, or exact attempt binding',()=>{
 const [db,m]=make();
 const t=m.startAmp(grant);
 A.equal(m.recordAmp(m.startObserver(a2a.work),grant,rec('SUCCESS')),'obsolete');
 const x=rec('SUCCESS');x.request={...pin,attempt:'fixture-other-try'};
 A.equal(m.recordAmp(t,grant,x),'unconfirmed');
 A.equal(m.view(grant)[2].execution,null);
 A.throws(()=>openNativePauseMatrix(db,{...bindings,amp:{...amp,seat:dsh.seat}}));db.close();
});
test('file-backed cold resume still requires the same live grant and exact request',()=>{
 const p=mkdtempSync(join(tmpdir(),'rivule-pause-'));
 const file=join(p,'board.sqlite');let db;
 try{
  db=new DatabaseSync(file);const before=openNativePauseMatrix(db,bindings);
  before.recordDsh(before.startObserver(dsh.work),dsh.node,dshReply('WAITING_HUMAN',1));
  before.recordAmp(before.startAmp(grant),grant,rec('PAUSED',{flow_id:'fixture-flow'}));
  const waiting=before.startAmp(grant);
  db.close();db=new DatabaseSync(file);const after=openNativePauseMatrix(db,bindings);
  A.equal(after.view(grant)[2].connection,'checking');
  A.equal(after.view({...grant,active:false})[2].execution,null);
  A.equal(after.recordAmp(waiting,grant,rec('RUNNING',{execution_origin:'hitl-resume',flow_id:'fixture-flow'})),'current');
  A.equal(after.view(grant)[0].next,'native_input');
  A.equal(after.view(grant)[2].next,null);
 }finally{db?.close();rmSync(p,{recursive:true,force:true});}
});
