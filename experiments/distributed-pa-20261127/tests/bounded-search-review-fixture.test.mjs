import test from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewBoundedZeroFixture as review,scanFixtureSources} from '../adapter/bounded-search-review-fixture.mjs';
import {createJournal,decide,projectBoard} from '../src/sdk/coordination-board.mjs';
const sum=x=>createHash('sha256').update(x).digest('hex'),buffer=x=>Buffer.from(JSON.stringify(x));
function fixture(){
 const attempt='original-1',topic='agent-workflow',cutoff=300;
 const sources=[
  ['catalog-a',[{topic:'other',published:100}]], ['catalog-b',[]],
  ['catalog-c',[{topic,published:301}]]
 ];
 const coverage=sources.map(([id,data])=>({id,attempt,cutoff,status:'complete',bytes:buffer(data)}));
 const plan={attempt,topic,cutoff,sources:coverage.map(({id,bytes})=>({id,sha256:sum(bytes)}))};
 const report={format:'rivule.fixture.bounded-zero.v1',attempt,topic,cutoff,findings:sources.map(([source])=>({source,matches:0})),count:0};
 return {enabled:true,plan,coverage,originalArtifact:buffer(report),report};
}
test('bounded absence requires expected original report bytes, scope, date, and all three authentic snapshots',()=>{
 const f=fixture();
 A.deepEqual(review(f),{state:'awaiting_coordinator_review',artifactDigest:sum(f.originalArtifact),coverageCount:3,matchCount:0});
 A.deepEqual(review({...f,enabled:false}),{state:'disabled'});
 for(const bytes of [undefined,Buffer.alloc(0),''])A.deepEqual(review({...f,originalArtifact:bytes}),{state:'artifact_unavailable'});
 for(const report of [{...f.report,attempt:'other-run'},{...f.report,cutoff:299},{...f.report,findings:f.report.findings.slice(0,2)},[]]){
  A.deepEqual(review({...f,originalArtifact:buffer(report)}),{state:'scope_unproven'});
 }
 for(const k of ['interrupted','truncated','partial']){
  const incomplete=[...f.coverage];incomplete[1]={...incomplete[1],status:k};
  A.deepEqual(review({...f,coverage:incomplete}),{state:'search_incomplete'});
 }
 A.deepEqual(review({...f,coverage:f.coverage.slice(0,2)}),{state:'search_incomplete'});
 for(const change of [{bytes:buffer([])},{attempt:'previous-run'},{cutoff:301},{id:'catalog-a'}]){
  const c=[...f.coverage];c[2]={...c[2],...change};
  A.deepEqual(review({...f,coverage:c}),{state:'scope_unproven'});
 }
 const {plan,coverage}=fixture();
 coverage[2].bytes=buffer([{topic:plan.topic,published:plan.cutoff}]);plan.sources[2].sha256=sum(coverage[2].bytes);
 A.equal(scanFixtureSources(plan,coverage).findings[2].matches,1);
 A.deepEqual(review({...f,plan,coverage}),{state:'not_zero'});
});
test('only explicit main-agent acceptance of bounded zero releases its dependent, retaining unrelated delivery unknown',()=>{
 const f=fixture(),scope='search-fixture',sel=['search','independent','brief','merge'];
 let j=createJournal(scope),seq=0;
 const owner={scope,subject:'lead',role:'coordinator'};
 const profile=(worker)=>({worker,provider:'paper',lane:'local-'+worker,dataRegions:['cn-mainland'],capabilities:['search'],ready:true,authorized:true});
 const next=(agent,c)=>{
  const auth=agent==='lead'?owner:{scope,subject:agent,role:'worker'};
  const result=decide(j,{auth,profile:profile(agent),at:++seq,expectedVersion:j.events.length,command:{...c,id:'e'+seq}});
  if(result.event)j={...j,events:[...j.events,result.event]};
  return result;
 };
 const must=(agent,c)=>A(next(agent,c).event);
 for(const [task,requires] of [['search',[]],['independent',[]],['brief',['search']],['merge',['search','independent']]])
  must('lead',{type:'add',task,capability:'search',allowedRegions:['cn-mainland'],inputDigest:task==='search'?sum(buffer(f.plan)):sum(task),requires});
 for(const [task,worker] of [['search','a'],['independent','b']]){
  must(worker,{type:'claim',task,worker,leaseMs:100});
  must(worker,{type:'begin',task,fence:1});
 }
 must('b',{type:'uncertain',task:'independent',fence:1});
 must('a',{type:'acknowledged',task:'search',fence:1,receipt:'origin-ack'});
 const look=()=>Object.fromEntries(projectBoard(j,{scope,selected:sel,readable:sel}).cards.map(c=>[c.task,c.state]));
 const frames=[],snap=(caseKey,state,coverageCount=null,matchCount=null)=>{
  const s=look();
  frames.push({case:caseKey,state,coverageCount,matchCount,brief:s.brief,merge:s.merge});A.equal(s.independent,'needs_review');
 };
 const n=j.events.length;
 const missing=review({...f,originalArtifact:null});
 const truncated=review({...f,coverage:f.coverage.map((x,i)=>i?x:{...x,status:'truncated'})});
 A.equal(missing.state,'artifact_unavailable');snap('missing',missing.state);
 A.equal(truncated.state,'search_incomplete');snap('truncated',truncated.state);
 A.equal(j.events.length,n);
 const x=review(f);A.equal(x.state,'awaiting_coordinator_review');
 must('a',{type:'reported',task:'search',fence:1,receipt:'origin-ack',artifact:x.artifactDigest});
 snap('reported',x.state,x.coverageCount,x.matchCount);
 A.throws(()=>next('lead',{type:'accept',task:'search',fence:1,artifact:sum('another document')}),{code:'artifact_mismatch'});
 A.throws(()=>next('a',{type:'accept',task:'search',fence:1,artifact:x.artifactDigest}));
 must('lead',{type:'accept',task:'search',fence:1,artifact:x.artifactDigest});
 snap('accepted','accepted_bounded_zero',x.coverageCount,x.matchCount);
 A.deepEqual(frames,[
  {case:'missing',state:'artifact_unavailable',coverageCount:null,matchCount:null,brief:'blocked',merge:'blocked'},
  {case:'truncated',state:'search_incomplete',coverageCount:null,matchCount:null,brief:'blocked',merge:'blocked'},
  {case:'reported',state:'awaiting_coordinator_review',coverageCount:3,matchCount:0,brief:'blocked',merge:'blocked'},
  {case:'accepted',state:'accepted_bounded_zero',coverageCount:3,matchCount:0,brief:'ready',merge:'blocked'},
 ]);
 if(process.env.RIVULE_BOUNDED_ZERO_REPLAY==='1')console.log('RIVULE_BOUNDED_ZERO_REPLAY:'+JSON.stringify(frames));
});
