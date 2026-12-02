import assert from 'node:assert/strict';
import {makeN8nExecutionReadbackFixture} from '../adapter/n8n-execution-readback-fixture.mjs';
const owner='fixture-owner';
const slots={
 'fixture-east':{task:'fixture-summarize',attempt:'fixture-first',epoch:3,region:'cn-fixture',
  instance:'fixture-n8n-cn',profile:'fixture-status-reader',workflowId:'fixture-workflow-cn',executionId:'188'},
 'fixture-west':{task:'fixture-digest',attempt:'fixture-first',epoch:2,region:'intl-fixture',
  instance:'fixture-n8n-intl',profile:'fixture-status-reader',workflowId:'fixture-workflow-intl',executionId:'188'}
};
const states={cn:'success',intl:'running'};
let wideScopes=false,payloadFault=false;const ledger=[];
const host=makeN8nExecutionReadbackFixture({enabled:true,
 resolveBinding:(o,s,t)=>o===owner&&slots[s]?.task===t?{owner:o,seat:s,...slots[s]}:null,
 verifyCapability:q=>({...q,source:'synthetic_host_scope_check',keyClass:'scoped_api_key',version:'2.14.0',
    scopes:wideScopes&&q.region==='cn-fixture'?['execution:read','execution:retry']:['execution:read'],
    projectRoleRead:true,workflowAllowed:true}),
 invokeSynthetic:async q=>{
  assert.equal(q.request.method,'GET');assert.equal(q.request.query.includeData,false);
  const local=q.region==='cn-fixture';ledger.push([q.region,q.instance,q.request.method]);
  return {statusCode:200,body:{id:'188',workflowId:local?'fixture-workflow-cn':'fixture-workflow-intl',
    status:local?states.cn:states.intl,...(local&&payloadFault?{data:{placeholder:'never projected'}}:{})}};
 }
});
const check=async()=>{
 const [east,west]=await Promise.all(Object.entries(slots).map(([s,v])=>host.inspect(owner,s,v.task)));
 return [east.state,west.state];
};
const timeline=[];
timeline.push({scene:'两席原单编号相同，各在自己的实例',state:await check()});
assert.deepEqual(timeline.at(-1).state,['provider_done_artifact_required','provider_running']);
wideScopes=true;
timeline.push({scene:'中区读密钥混入重试权限，中区不发查询',state:await check()});
assert.deepEqual(timeline.at(-1).state,['scope_not_verified','provider_running']);
wideScopes=false;payloadFault=true;states.intl='waiting';
timeline.push({scene:'中区异常返回明细，外区在等待；不自动续跑',state:await check()});
assert.deepEqual(timeline.at(-1).state,['unexpected_execution_details','provider_waiting_do_not_resume']);
assert.deepEqual(ledger.map(r=>r[0]).sort(),['cn-fixture','cn-fixture','intl-fixture','intl-fixture','intl-fixture']);
console.log(JSON.stringify({synthetic:true,timeline,metadataReads:ledger.length,callsToN8n:0,sends:0,acceptances:0},null,2));
