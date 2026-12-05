import test from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {describeConsumerLane,draftConsumerBrief,reviewConsumerReturn} from '../adapter/consumer-manual-boundary.mjs';
const text='整理两条公开新闻的出处。';
const sha=x=>createHash('sha256').update(x).digest('hex');
const routes=['xiaodou-consumer','lingguang-consumer'];
async function fixture(route){
  const auth={board:'lab-board',task:'lab-task',subject:'lab-owner',attempt:'lab-attempt',channel:route,inputDigest:sha(text),classification:'public-text'};
  const exported=await draftConsumerBrief({route,authorization:{...auth,effect:'manual-copy',explicitCopyAllowed:true},text});
  return {exported,request:{route,authorization:{...auth,effect:'manual-return',explicitImportAllowed:true,exportDigest:exported.privateExportRecord.exportDigest},privateExportRecord:exported.privateExportRecord,provenance:'user_pasted_unverified',result:'这里是人工粘贴的公开摘要。'}};
}
test('only the two exact consumer surfaces, never their affiliated APIs, are admitted',()=>{
  for(const r of routes){A.equal(describeConsumerLane(r).autoDispatch,false); A.equal(describeConsumerLane(r).nativeReadback,false);}
  for(const r of ['doubao-openapi','alipay-openapi','cue','__proto__','constructor'])A.equal(describeConsumerLane(r),null);
  A.equal(describeConsumerLane(routes[1]).toolDirection,'provider-calls-mcp');
});
for(const route of routes){
 test(route+' outbound data is only the approved text and template',async()=>{
  const {exported}=await fixture(route);
  A.equal(exported.status,'awaiting_user_copy');
  A(exported.draft.startsWith(text));
  A.doesNotMatch(exported.draft,/lab-board|lab-task|lab-owner|lab-attempt|consumer|[a-f0-9]{64}/);
 });
 test(route+' pasted completion is only a candidate',async()=>{
  const {request}=await fixture(route);
  const p=await reviewConsumerReturn({...request,result:'执行完成，且文件已送达。'});
  A.equal(p.status,'manual_candidate_for_owner_review');
  A.equal(p.accepted,false); A.equal(p.providerEvidence,false);
  A.equal(p.executionState,'unobserved'); A.equal(p.completion,'unverified'); A.equal(p.notification,'not-sent'); A.equal(p.artifactDigest,sha('执行完成，且文件已送达。'));
 });
}
test('identical public text cannot move a private receipt across provider, task, or attempt',async()=>{
 const {request}=await fixture(routes[0]), other=await fixture(routes[1]);
 A.equal(request.privateExportRecord.exportDigest,other.exported.privateExportRecord.exportDigest);
 await A.rejects(reviewConsumerReturn({...request,privateExportRecord:other.exported.privateExportRecord}),/original/);
 for(const k of ['task','attempt','board','subject']){
  await A.rejects(reviewConsumerReturn({...request,authorization:{...request.authorization,[k]:'other'}}),/original/);
 }
});
test('reject missing approval, different digest and a fabricated native result',async()=>{
 const {request}=await fixture(routes[0]);
 await A.rejects(reviewConsumerReturn({...request,authorization:{...request.authorization,explicitImportAllowed:false}}),/out-of-scope/);
 await A.rejects(reviewConsumerReturn({...request,authorization:{...request.authorization,exportDigest:sha('other')}}),/out-of-scope/);
 await A.rejects(reviewConsumerReturn({...request,provenance:'provider_native'}),/out-of-scope/);
});
