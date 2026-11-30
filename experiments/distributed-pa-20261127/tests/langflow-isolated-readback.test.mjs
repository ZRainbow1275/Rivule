import {test} from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeLangflowIsolatedReadback} from '../storage/langflow-isolated-readback.mjs';
import {makeSqlJournal} from "../storage/sql-journal.mjs";

const now=200000,flowId='10000000-0000-0000-0000-000000000001',jobId='20000000-0000-0000-0000-000000000001';
const h=s=>createHash('sha256').update(s).digest('hex');
const baseline={active:true,role:'coordinator',right:'langflow:fixture:inspect-original',publicTextOnly:true,
 subject:'owner',workspace:'trial',task:'draft',attempt:'once',instance:'alpha',principal:'jobreader',epoch:'known'};
const input='The Moon orbits Earth.',text='The Moon is a natural satellite.';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'rivule-isolation-'));
 const file=join(dir,'truth.sqlite');
 const db=new DatabaseSync(file),owner=new DatabaseSync(file);
 t.after(()=>{db.close();owner.close();rmSync(dir,{recursive:true,force:true});});
 db.exec('CREATE TABLE truth(k TEXT PRIMARY KEY,v TEXT NOT NULL)');
 const set=(k,v)=>owner.prepare('INSERT OR REPLACE INTO truth VALUES(?,?)').run(k,JSON.stringify(v));
 const get=k=>{const r=db.prepare('SELECT v FROM truth WHERE k=?').get(k);return r&&JSON.parse(r.v);};
 const d={kind:'offline-langflow-isolation',instance:'alpha',principal:'jobreader',deployment:'a',
  epoch:'known',imageDigest:h('image-a'),graphDigest:h('graph-a'),storage:'a-disk',networkPolicy:'a-no-egress',
  region:'local-a',approvedRegion:'local-a',inputClass:'published-text',runtimeShared:false,storageShared:false,
  credentialShared:false,gatewayDefaultDeny:true,hostEgressDefaultDeny:true,autoLogin:false,tools:0,hostedFallback:false,
  customComponents:false,graphWriteFromExecutionIdentity:false,retentionHours:24,modelRoute:'fixture-loopback-model',
  outputComponent:'final',outputComponents:['final']};
 const checks=['local-model-only','unrelated-runtime-denied','shared-storage-denied','external-egress-denied','public-editor-denied','unrelated-job-denied']
   .map(name=>({name,result:name==='local-model-only'?'allowed':'denied'}));
 const probes={...d,origin:'offline-host-probes',observedAt:now-1000,checks};
 const binding={instance:'alpha',principal:'jobreader',graphDigest:d.graphDigest,inputDigest:h(input),sessionId:'single-session',
  flowId,jobId,component:'final',dispatch:{method:'POST',path:'/api/v2/workflows',httpStatus:200,verifiedOriginal:true,
   request:{flow_id:flowId,session_id:'single-session',input_value:input,mode:'background'},
   receipt:{object:'job',status:'queued',job_id:jobId,flow_id:flowId}}};
 const original={workspace:'trial',task:'draft',attempt:'once',instance:'alpha',principal:'jobreader',deployment:'a',
  imageDigest:d.imageDigest,dataClass:'published-text',singleUseSession:true,binding};
 const observed={status:200,body:{object:'response',status:'completed',has_errors:false,errors:[],warnings:[],globals:{},
  job_id:jobId,flow_id:flowId,session_id:'single-session',output:{reason:'single',text,source:'final'},
  outputs:{final:{type:'message',status:'completed',content:text}}}};
 for(const [k,v] of Object.entries({grant:baseline,deployment:d,probes,original,observed}))set(k,v);
 let reads=0,readHook,clock=now;
 const make=()=>makeLangflowIsolatedReadback({
  enabled:true,readTransaction(fn){db.exec('BEGIN');try{const out=fn();db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}},
  resolveGrant:q=>q==='local-owner'?get('grant'):null,resolveOriginal:()=>get('original'),
  readDeployment:()=>get('deployment'),readProbes:()=>get('probes'),readClock:()=>clock,
  readOriginal:x=>{reads++;A.equal(x.binding.jobId,jobId);readHook?.();return get('observed');}
 });
 return {set,get,make,readCount:()=>reads,setClock:n=>clock=n,onRead:fn=>readHook=fn};
}
const inspect=f=>f.make().inspect('local-owner');

test('fresh separate host evidence gives only the original short artifact fingerprint and no approval',t=>{
 const f=fixture(t),old=f.get('original');
 A.deepEqual(makeLangflowIsolatedReadback().inspect(),{state:'disabled'});
 A.deepEqual(inspect(f),{state:'awaiting_coordinator_review',artifactDigest:h(text)});
 A.equal(f.readCount(),1);A.deepEqual(f.get('original'),old);
 A.deepEqual(f.make().inspect({role:'coordinator',audit:{verified:true}}),{state:'read_not_authorized'});
 A.equal(f.readCount(),1);
});
test('shared runtime or storage, out of region, public editor probe and graph/policy changes hold before observation',t=>{
 const f=fixture(t),d=f.get('deployment'),p=f.get('probes');
 for(const overrides of [
  {runtimeShared:true},{storageShared:true},{credentialShared:true},{region:'local-b'},
  {autoLogin:true},{hostedFallback:true},{graphWriteFromExecutionIdentity:true},
  {retentionHours:168},{outputComponents:['final','also-an-image']}
 ]){
  f.set('deployment',{...d,...overrides});A.equal(inspect(f).state,'isolation_preflight_held');
 }
 f.set('deployment',d);
 f.set('probes',{...p,checks:p.checks.map(x=>x.name==='public-editor-denied'?{...x,result:'allowed'}:x)});
 A.equal(inspect(f).reason,'host_probe_missing_or_stale');
 f.set('probes',{...p,networkPolicy:'old-policy'});A.equal(inspect(f).reason,'host_probe_missing_or_stale');
 f.set('probes',p);f.setClock(now+120001);A.equal(inspect(f).reason,'host_probe_missing_or_stale');
 f.setClock(p.observedAt-1);A.equal(inspect(f).reason,'host_probe_missing_or_stale');A.equal(f.readCount(),0);
});
test('other task, altered original receipt or shared session cannot select a read',t=>{
 const f=fixture(t),o=f.get('original');
 f.set('original',{...o,attempt:'other'});A.equal(inspect(f).state,'awaiting_original_background_receipt');
 f.set('original',{...o,binding:{...o.binding,dispatch:{...o.binding.dispatch,verifiedOriginal:false}}});
 A.equal(inspect(f).state,'awaiting_original_background_receipt');
 f.set('original',{...o,singleUseSession:false});A.equal(inspect(f).reason,'original_session_unproven');
 f.set('original',{...o,imageDigest:h('other-image')});A.equal(inspect(f).reason,'original_deployment_changed');
 A.equal(f.readCount(),0);
});
test('scope withdrawn or host boundary changed during an observation discards the original result',t=>{
 const f=fixture(t),g=f.get('grant'),d=f.get('deployment');
 f.onRead(()=>f.set('grant',{...g,active:false}));
 A.deepEqual(inspect(f),{state:'read_not_authorized'});
 f.set('grant',g);f.onRead(()=>f.set('deployment',{...d,networkPolicy:'new-policy'}));
 A.deepEqual(inspect(f),{state:'isolation_preflight_held',reason:'boundary_changed_during_read'});
 f.set('deployment',d);f.onRead(()=>f.set('original',{...f.get('original'),attempt:'other'}));
 A.deepEqual(inspect(f),{state:'awaiting_original_background_receipt'});
 A.equal(f.readCount(),3);
});
test('post-preflight provider statuses and mismatched artifacts stay distinct and non-accepted',t=>{
 const f=fixture(t),o=f.get('observed');
 for(const [status,want] of [[403,'read_not_authorized'],[404,'original_job_unavailable'],[500,'original_job_unproven']]){
  f.set('observed',{status,body:null,audit:{verified:true}});A.deepEqual(inspect(f),{state:want});
 }
 f.set('observed',{...o,body:{...o.body,status:'suspended'}});
 A.deepEqual(inspect(f),{state:'waiting_for_human_input'});
 f.set('observed',{...o,body:{...o.body,outputs:{...o.body.outputs,stray:{content:'extra'}}}});
 A.deepEqual(inspect(f),{state:'awaiting_expected_artifact'});
 f.set('observed',{...o,body:{...o.body,job_id:'other'}});
 A.deepEqual(inspect(f),{state:'original_job_unproven'});
});

test('Langflow deployment changed replay: discard already read evidence while an independent task advances',t=>{
 const f=fixture(t),dir=mkdtempSync(join(tmpdir(),'rivule-langflow-board-'));
 const file=join(dir,'board.sqlite'),scope='deployment-replay',task=f.get('original').task,peer='brief',merge='combine';
 const makeBoard=()=>{
  const db=new DatabaseSync(file);
  const journal=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
  });
  journal.prepare();return {db,...journal};
 };
 const left=makeBoard(),right=makeBoard();
 t.after(()=>{left.db.close();right.db.close();rmSync(dir,{recursive:true,force:true});});
 const owner={scope,role:'coordinator',subject:'owner'};
 const seat={scope,role:'worker',subject:'flow-seat'},parallel={scope,role:'worker',subject:'brief-seat'};
 const route=(worker,provider)=>({provider,lane:provider,worker:worker.subject,ready:true,authorized:true,capabilities:['verify'],dataRegions:['us']});
 const write=(b,v,auth,name,type,fields={},profile)=>b.append({auth,at:v+20,expectedVersion:v,
  command:{id:'ev-'+(v+1),task:name,type,...fields},profile});
 for(const [v,name,requires] of [[0,task,[]],[1,peer,[]],[2,merge,[task,peer]]])
  A(write(left,v,owner,name,'add',{capability:'verify',inputDigest:h(name===task?input:name),requires,allowedRegions:['us']}).committed);
 const run=(b,v,worker,name,provider,receipt)=>{
  const profile=route(worker,provider);
  A(write(b,v,worker,name,'claim',{worker:worker.subject,leaseMs:500},profile).committed);
  A(write(b,v+1,worker,name,'begin',{fence:1},profile).committed);
  A(write(b,v+2,worker,name,'acknowledged',{fence:1,receipt}).committed);
 };
 run(left,3,seat,task,'langflow-fixture',jobId);
 const frames=[];
 const history=()=>JSON.stringify([left.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),left.outboxAfter(scope)]);
 const take=(phase,want)=>{
  const before=history(),obs=inspect(f);A.equal(history(),before);A.deepEqual(obs,want);
  const cards=Object.fromEntries(left.projectAll(scope).cards.map(x=>[x.task,x.state]));
  A.equal(cards[task],'running');A.equal(cards[merge],'blocked');
  frames.push({phase,decision:obs.state,peer:cards[peer],merge:cards[merge],
   begins:left.outboxAfter(scope).filter(x=>x.task===task&&x.phase==='begin').length});
 };
 take('preview',{state:'awaiting_coordinator_review',artifactDigest:h(text)});
 const d=f.get('deployment'),p=f.get('probes');
 const replacement={deployment:'b',imageDigest:h('image-b'),graphDigest:h('graph-b')};
 f.onRead(()=>{f.set('deployment',{...d,...replacement});f.set('probes',{...p,...replacement});});
 take('discarded',{state:'isolation_preflight_held',reason:'boundary_changed_during_read'});f.onRead(undefined);
 run(right,6,parallel,peer,'other-fixture','peer-receipt');
 A(write(right,9,parallel,peer,'reported',{fence:1,receipt:'peer-receipt',artifact:h(peer)}).committed);
 A(write(right,10,owner,peer,'accept',{fence:1,artifact:h(peer)}).committed);
 take('peer_ready',{state:'isolation_preflight_held',reason:'original_deployment_changed'});
 f.set('probes',{...p,...replacement,observedAt:now});
 take('fresh_other',{state:'isolation_preflight_held',reason:'original_deployment_changed'});
 A.equal(f.readCount(),2);
 A.deepEqual(frames.map(x=>[x.peer,x.merge,x.begins]),[
  ['ready','blocked',1],['ready','blocked',1],['accepted','blocked',1],['accepted','blocked',1]
 ]);
 const replay=JSON.stringify(frames);
 for(const privateValue of [text,input,jobId,flowId,h(text),d.storage,h('image-b')])A(!replay.includes(privateValue));
 if(process.env.RIVULE_LANGFLOW_BOARD_REPLAY==='1')console.log('RIVULE_LANGFLOW_BOARD_REPLAY:'+replay);
});
