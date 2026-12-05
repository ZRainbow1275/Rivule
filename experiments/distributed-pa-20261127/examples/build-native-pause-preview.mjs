import {DatabaseSync} from 'node:sqlite';
import {writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {openNativePauseMatrix} from '../workspace/native-pause-matrix.mjs';
import {pauseCards,channelSummary} from './pause-view.mjs';
const p='fixture-board';
const dsh={project:p,work:'fixture-work-dsh',seat:'fixture-seat-dsh',attempt:'fixture-attempt-dsh',epoch:1,source:'dsh',ref:'fixture-ref-dsh',node:'fixture-sender',peer:'fixture-receiver',region:'fixture-cn',route:'RELAY'};
const a2a={project:p,work:'fixture-work-a2a',seat:'fixture-seat-a2a',attempt:'fixture-attempt-a2a',epoch:1,source:'a2a',ref:'fixture-ref-a2a',region:'fixture-apac'};
const pin={provider:'crewai-amp',region:'fixture-zone',organization:'fixture-org',deployment:'fixture-deploy',board:p,attempt:'fixture-attempt-amp',binding:'fixture-acct',grantEpoch:1,kickoffId:'550e8400-e29b-41d4-a716-446655440000',contract:'amp-state'};
const grant={...pin,active:true,read:true};
const db=new DatabaseSync(':memory:');
const m=openNativePauseMatrix(db,{dsh,a2a,amp:{pin,work:'fixture-work-amp',seat:'fixture-seat-amp'}});
const d=(status,revision,errorCode)=>m.recordDsh(m.startObserver(dsh.work),dsh.node,{found:true,direction:'OUTGOING',delegationId:dsh.ref,peerNodeId:dsh.peer,deliveryStatus:'STORED_BY_RELAY',status,revision,errorCode});
const a=state=>m.recordA2a(m.startObserver(a2a.work),a2a.ref,{state});
const c=(body,http=200)=>m.recordAmp(m.startAmp(grant),grant,{request:pin,method:'GET',path:'/status/'+pin.kickoffId,http,body});
const replay=[];
function snapshot(label,reader=grant){
 const cards=pauseCards(m.view(reader));
 replay.push({label,cards,summary:channelSummary(cards)});
}
d('WAITING_HUMAN',1);a('provider_waits_for_auth');c({state:'PAUSED',flow_id:'fixture-review',callback_url:'fixture-private-url',response_token:'fixture-private-token'});snapshot('原方分别在等什么');
a('provider_done_review_required');c({},404);snapshot('一方查不到，另一方交稿');
snapshot('只撤掉 AMP 读取', {...grant,active:false});
d('FAILED',2,'EXECUTION_INTERRUPTED');c({state:'RUNNING',execution_origin:'hitl-resume'});snapshot('原方各自继续');
c({state:'SUCCESS',result:'fixture-private-output'});snapshot('执行成功，产物另验');
db.close();
const t=readFileSync(new URL('./native-pause-preview.template.html',import.meta.url),'utf8');
const payload=JSON.stringify(replay).replaceAll('<','\\u003c');
if(/fixture-|550e8400|\/status\//u.test(payload))throw Error('private fixture escaped');
if(process.argv[2]){
 mkdirSync(process.argv[2],{recursive:true});
 writeFileSync(process.argv[2]+'/index.html',t.replace('%%PAUSE_REPLAY%%',payload));
}
export {replay};
