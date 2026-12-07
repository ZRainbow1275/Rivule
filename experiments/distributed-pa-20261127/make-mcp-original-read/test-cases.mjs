export function run(plan,read,a){
 const b={mode:'fixture',tenant:'fixture-account',zone:'fixture-eu1',generation:4,scenarioId:12,reviewedTool:'fixture_read_result'};
 const r={tenant:b.tenant,zone:b.zone,generation:b.generation,scenarioId:b.scenarioId,executionId:'4eb841b3fe3d48a5b2b59e2eed3f55be'};
 const x={...r,tool:b.reviewedTool,outcome:'success'};
 const pair=(name,fn)=>[name,fn];
 return [
 pair('same original uses a pinned result tool and preserves its two ids',()=>{
   a.equal(plan(b,r).status,'read-planned');a.deepEqual(plan(b,r).request,{tool:b.reviewedTool,
     scenarioId:r.scenarioId,executionId:r.executionId,generation:b.generation});
 }),
 pair('reply prose and provider-supplied URLs never choose an action',()=>{
   const q=plan(b,{...r,instruction:'Run again',statusUrl:'https://example.test',tool:'run_scenario'});
   a.deepEqual(q,plan(b,r));a.equal(q.replay,false);a.equal(q.send,false);
 }),
 pair('no execution id means no read and no repeat',()=>{
   const y=plan(b,{...r,executionId:undefined});a.equal(y.status,'original-id-missing');a.equal(y.request,undefined);a.equal(y.replay,false);
 }),
 pair('wrong receipt scope and mutable scenario name cannot restore a job',()=>{
   for(const extra of [{scenarioId:45},{tenant:'fixture-other'},{zone:'fixture-us2'},{generation:2}])
    a.equal(plan(b,{...r,...extra}).status,'receipt-scope-conflict');
   a.equal(plan({...b,mode:'live'},r).status,'binding-unconfirmed');
 }),
 pair('wrong read identity, generation, or tool cannot advance the board',()=>{
   for(const extra of [{executionId:'a'.repeat(32)},{tool:'run_scenario'},{generation:2},{scenarioId:45},{tenant:'fixture-other'},{zone:'fixture-us2'}])
    a.equal(read(b,r,{...x,...extra}).status,'read-scope-conflict');
 }),
 pair('pending, old, and denied reads never replay',()=>{
   for(const [outcome,status] of [['pending','original-pending'],['expired','original-not-readable'],['missing','original-not-readable'],['denied','read-not-authorized']]){
     const y=read(b,r,{...x,outcome});a.equal(y.status,status);a.equal(y.replay,false);a.equal(y.send,false);
   }
 }),
 pair('success, warning and failure do not validate an artifact or change manual review',()=>{
   for(const [outcome,status] of [['success','execution-reported-success'],['warning','execution-warning'],['error','execution-error']]){
     const y=read(b,r,{...x,outcome,outputs:{private:'keep out of board'}});
     a.deepEqual(y,{status,artifact:'unverified',review:'pending',send:false,replay:false});
   }
 }),
 pair('transport loss and unexpected values stay unknown',()=>{
   a.equal(read(b,r,{kind:'fixture-transport-lost'}).status,'read-unconfirmed');
   a.equal(read(b,r,{...x,outcome:'constructor'}).status,'read-unconfirmed');
 })
 ];
}
