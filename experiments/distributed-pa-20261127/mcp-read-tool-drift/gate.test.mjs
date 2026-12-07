import test from 'node:test';
import a from 'node:assert/strict';
import {descriptorDigest,FixtureDriftGate} from './gate.mjs';
const tool={name:'fixture_status',description:'Read a pinned original',inputSchema:{type:'object',properties:{id:{type:'string'}}},
 outputSchema:{type:'object'},annotations:{readOnlyHint:true},execution:{taskSupport:'forbidden'}};
const scope={binding:'fixture-team',grant:'fixture-grant0'};
const pin={...scope,kind:'fixture-manual-review',effect:'read-status',name:tool.name,digest:descriptorDigest(tool),maxAge:30};
const make=()=>new FixtureDriftGate(pin);
const page=(tools=[tool],nextCursor=null,after=null)=>({tools,nextCursor,after});
const list=(g,ps=[page()],now=1)=>g.finishList(g.beginList(scope,now),ps,now);
test('independently reviewed complete listing permits a single read and use',()=>{
 const g=make();a.equal(list(g),'read-schema-confirmed');const t=g.plan(2);
 a.equal(g.useResponse(t,2),false);a.equal(g.authorizeOnce(t,3),true);a.equal(g.authorizeOnce(t,3),false);
 a.equal(g.useResponse(t,4),true);a.equal(g.useResponse(t,4),false);
});
test('object key order is immaterial; schema changes are not',()=>{
 const g=make();a.equal(list(g,[page([{...tool,inputSchema:{properties:{id:{type:'string'}},type:'object'}}])]),'read-schema-confirmed');
 a.equal(list(g,[page([{...tool,inputSchema:{type:'object'}}])],2),'tool-unreviewed');a.equal(g.plan(2),null);
});
test('same tool name with new description, output, annotation or execution needs review',()=>{
 for(const change of [{description:'Changed'},{outputSchema:{type:'array'}},{annotations:{readOnlyHint:false}},{execution:{taskSupport:'required'}}]){
  const g=make();a.equal(list(g,[page([{...tool,...change}])]),'tool-unreviewed');a.equal(g.plan(1),null);
 }
});
test('complete pagination works and losing the last page cannot silently reuse review',()=>{
 const g=make(),other={name:'fixture_other'};
 a.equal(list(g,[page([other],'p2'),page([tool],null,'p2')]),'read-schema-confirmed');
 a.equal(list(g,[page([tool],'p2')],2),'listing-incomplete');a.equal(g.plan(2),null);
});
test('duplicate tool name, cursor chain error and missing tool are distinct',()=>{
 a.equal(list(make(),[page([tool],'p2'),page([tool],null,'p2')]),'listing-ambiguous');
 a.equal(list(make(),[page([tool],'p2'),page([],null,'p3')]),'listing-incomplete');
 a.equal(list(make(),[page([])]),'tool-missing');
});
test('list-change suspends queued reads and drops late replies',()=>{
 const g=make();list(g);const inFlight=g.plan(2),queued=g.plan(2);
 a.equal(g.authorizeOnce(inFlight,2),true);g.invalidate();
 a.equal(g.authorizeOnce(queued,3),false);a.equal(g.useResponse(inFlight,3),false);a.equal(g.plan(3),null);
 a.equal(list(g,[page()],4),'read-schema-confirmed');
 a.equal(g.useResponse(inFlight,5),false);a.equal(g.authorizeOnce(g.plan(5),5),true);
});
test('late response to old tools/list cannot restore the tool set',()=>{
 const g=make();const t=g.beginList(scope,1);g.invalidate();
 a.equal(g.finishList(t,[page()],2),'stale-list');a.equal(g.plan(2),null);
});
test('credential or lane changes require independent binding',()=>{
 const g=make();list(g);const t=g.plan(2);
 a.equal(g.beginList({...scope,grant:'fixture-grant1'},3),null);a.equal(g.authorizeOnce(t,3),false);
 a.throws(()=>new FixtureDriftGate({...pin,effect:'dispatch'}));
});
test('expiry works even when there is no list-change notification',()=>{
 const g=make();list(g);const t=g.plan(30);a.equal(g.authorizeOnce(t,30),true);
 a.equal(g.useResponse(t,31),false);a.equal(g.plan(31),null);a.throws(()=>g.plan(30));
});
