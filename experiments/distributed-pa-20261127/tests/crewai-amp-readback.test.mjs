import assert from 'node:assert/strict';
import test from 'node:test';
import {originalAmpStatusRead,reduceAmpStatus} from '../adapter/crewai-amp-readback.mjs';
const pin={provider:'crewai-amp',region:'approved-zone',organization:'synthetic-org',deployment:'synthetic-deployment',board:'b1',attempt:'a1',binding:'fixed-read-account',grantEpoch:2,kickoffId:'550e8400-e29b-41d4-a716-446655440000',contract:'amp-state'};
const grant={...pin,active:true,read:true};
const query=originalAmpStatusRead(pin,grant);
const fixture=(body,extra={})=>({pin,grant,seq:1,response:{request:pin,...query,http:200,body},...extra});
test('matching grant builds only exact GET, no callback or external URL',()=>{
 assert.deepEqual(query,{method:'GET',path:'/status/'+pin.kickoffId});
 for(const k of ['binding','organization','deployment','region','board','attempt','kickoffId','grantEpoch'])assert.equal(originalAmpStatusRead(pin,{...grant,[k]:'wrong'}),null);
 assert.equal(originalAmpStatusRead(pin,{...grant,active:false}),null);
});
test('PAUSED projects native wait, but never approves or relays response credentials',()=>{
 const r=reduceAmpStatus(fixture({state:'PAUSED',flow_id:'flow-a',callback_url:'SYNTH_PRIVATE',response_token:'SYNTH_TOKEN',triggered_by:{type:'user',id:'SYNTH_ID'}}));
 assert.equal(r.review,'native-flow-paused');assert.equal(r.canMarkHumanAccepted,false);assert.deepEqual(r.actions,[]);
 assert.doesNotMatch(JSON.stringify(r),/SYNTH_PRIVATE|SYNTH_TOKEN|SYNTH_ID/);
 assert.equal(reduceAmpStatus(fixture({state:'PAUSED'})).review,'paused-unclassified');
});
test('original pause can continue but never implies approval or merges progress',()=>{
 const start=reduceAmpStatus(fixture({state:'PAUSED',flow_id:'flow-a',progress:{completed:7}}));
 const f={seq:2,prior:start.checkpoint};
 const resume=reduceAmpStatus(fixture({state:'RUNNING',flow_id:'flow-a',execution_origin:'hitl-resume',progress:{completed:1,total:null}},f));
 assert.equal(resume.phase,'running');assert.equal(resume.continuation,'reported-by-provider');
 assert.equal(resume.canMarkHumanAccepted,false);assert.ok(!('progress' in resume));
 assert.equal(reduceAmpStatus(fixture({state:'RUNNING',flow_id:'flow-b',execution_origin:'hitl-resume'},f)).reason,'review-lineage');
});
test('terminal provider result and human/artifact status are separate',()=>{
 const r=reduceAmpStatus(fixture({state:'SUCCESS',source:'application',result:'SYNTH_OUTPUT',result_json:{raw:1}}));
 assert.equal(r.phase,'succeeded');assert.equal(r.visibility,'stored');assert.equal(r.canVerifyArtifact,false);
 assert.doesNotMatch(JSON.stringify(r),/SYNTH_OUTPUT/);assert.deepEqual(r.actions,[]);
 assert.equal(reduceAmpStatus(fixture({state:'RUNNING'},{seq:2,prior:r.checkpoint})).reason,'terminal-conflict');
});
test('404, auth failure, webhook and late response cannot replace original observation',()=>{
 const {checkpoint}=reduceAmpStatus(fixture({state:'RUNNING'}));
 for(const [http,reason]of [[404,'not-found'],[401,'read-unavailable'],[503,'read-unavailable']]){
  const r=reduceAmpStatus(fixture(null,{seq:2,prior:checkpoint,response:{request:pin,...query,http}}));
  assert.equal(r.reason,reason);assert.deepEqual(r.prior,checkpoint);assert.deepEqual(r.actions,[]);
 }
 assert.equal(reduceAmpStatus(fixture({state:'SUCCESS'},{prior:checkpoint})).reason,'stale-read');
 assert.equal(reduceAmpStatus(fixture(null,{seq:2,prior:checkpoint,response:{method:'POST',body:{event_type:'new_request'}}})).reason,'original-only');
 assert.equal(reduceAmpStatus(fixture({state:'RUNNING'},{seq:2,prior:checkpoint,grant:{...grant,active:false}})).prior,null);
});
test('human-readable status in the current contract never substitutes state',()=>{
 assert.equal(reduceAmpStatus(fixture({status:'completed'})).reason,'unknown-shape');
 const p={...pin,contract:'amp-legacy'},g={...p,active:true,read:true};
 const f=body=>fixture(null,{pin:p,grant:g,response:{request:p,...query,http:200,body}});
 assert.equal(reduceAmpStatus(f({status:'completed'})).phase,'succeeded');
 assert.equal(reduceAmpStatus(f({status:'completed',state:'PAUSED'})).reason,'unknown-shape');
});
test('truthful deployment readback is not ownership or actual process liveness',()=>{
 for(const phase of ['PENDING','STARTED','RUNNING','FAILED','REVOKED']){
  const r=reduceAmpStatus(fixture({state:phase,source:'memory',triggered_by:{type:'unknown'}}));
  assert.equal(r.observation,'observed');assert.equal(r.attribution,'unknown');assert.deepEqual(r.actions,[]);
 }
 assert.equal(reduceAmpStatus(fixture({state:'PENDING'})).phase,'queued');
 const wrong=fixture({state:'SUCCESS',kickoff_id:'unrelated'});
 assert.equal(reduceAmpStatus(wrong).reason,'receipt-mismatch');
});

test('an exact newer failed read advances the journal and invalidates an older in-flight response',()=>{
 const checkpoint=reduceAmpStatus(fixture({state:'RUNNING'})).checkpoint;
 const bad=reduceAmpStatus(fixture(null,{seq:3,prior:checkpoint,response:{request:pin,...query,http:503}}));
 assert.equal(bad.seq,3);assert.equal(bad.prior.seq,1);
 const stale=reduceAmpStatus(fixture({state:'SUCCESS'},{seq:2,prior:bad.prior,cursor:bad.seq}));
 assert.equal(stale.reason,'stale-read');assert.equal(stale.seq,3);
 const ok=reduceAmpStatus(fixture({state:'SUCCESS'},{seq:4,prior:bad.prior,cursor:bad.seq}));
 assert.equal(ok.phase,'succeeded');assert.equal(ok.checkpoint.seq,4);
});
