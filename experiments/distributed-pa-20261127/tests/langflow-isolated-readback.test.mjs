import {test} from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeLangflowIsolatedReadback} from '../storage/langflow-isolated-readback.mjs';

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
