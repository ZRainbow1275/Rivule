import test from 'node:test';
import assert from 'node:assert/strict';
import {makeProviderReadPreflight as make} from '../storage/provider-read-preflight.mjs';
const w={owner:'operator',seat:'primary',task:'checklist',attempt:'first',epoch:1,region:'intl-fixture',
 provider:'windmill',resource:'f/fixture/read_path',profile:'isolated-review',operation:'original_status_metadata'};
const rel={...w,provider:'relevance',resource:'isolated-project'};
const mk=(f=wind,r=()=>w)=>make({enabled:true,resolveBinding:r,verifyCapability:f});
const inspect=f=>f.inspect(w.owner,w.seat,w.task);
const wind=b=>({...b,source:'synthetic_host_capability_check',scopeClass:'exact_path_job_read',
 instanceVersion:'1.825.0',scopes:['jobs:read:'+w.resource],pathAllowed:true,roleAllowed:true});
const relevance=(b,scopeClass='full_project_key')=>({...b,source:'synthetic_host_capability_check',scopeClass});
test('only scope inspection is exposed; default off never touches a host resolver',async()=>{
 const fail=()=>assert.fail('unexpected access');
 const pre=make({resolveBinding:fail,verifyCapability:fail});
 assert.deepEqual(Object.keys(pre),['inspect']);
 assert.deepEqual(await inspect(pre),{state:'disabled'});
});
test('Windmill requires exactly the per-path read plus permission of the backing identity',async()=>{
 let calls=0;
 const out=await inspect(mk(b=>{calls++;assert(Object.isFrozen(b));assert.equal(b.region,w.region);return wind(b);}));
 assert.deepEqual(out,{state:'scope_matches_rehearsal_only'});
 assert.equal(calls,1);assert(Object.isFrozen(out));
});
test('known broad Windmill or Relevance credentials are not treated as readonly',async()=>{
 assert.deepEqual(await inspect(mk(b=>relevance(b,'unrestricted_user_token'))),{state:'not_available'});
 assert.deepEqual(await inspect(mk(b=>({...wind(b),scopeClass:'unrestricted_user_token'}))),{state:'provider_key_broader_than_read'});
 assert.deepEqual(await inspect(mk(relevance,()=>rel)),{state:'provider_key_broader_than_read'});
 assert.deepEqual(await inspect(mk(b=>relevance(b,'public_embed_key'),()=>rel)),{state:'would_require_public_agent'});
});
test('unknown and older version, wildcard, all-workspace, extra scopes and missing ACL all block',async()=>{
 const bad=[{instanceVersion:'1.824.99'},{instanceVersion:'1.825.0-rc1'},{instanceVersion:'2.0.0'},
  {scopes:['jobs:read:f/fixture/*']},{scopes:['jobs:read']},{scopes:['jobs:read:'+w.resource,'jobs:write']},
  {scopes:['jobs:read:'+w.resource,'jobs:cancel']},{scopes:['jobs:read:f/fixture/other']},
  {pathAllowed:false},{roleAllowed:false}];
 for(const wrong of bad)assert.deepEqual(await inspect(mk(b=>({...wind(b),...wrong}))),{state:'provider_scope_not_verified'});
});
test('another seat, dispatch operation or wildcard route never asks the capability host',async()=>{
 let calls=0;
 for(const delta of [{seat:'other'},{owner:'other'},{operation:'dispatch'},{resource:'f/fixture/*'},
  {provider:'constructor'},{region:'arbitrary-production'}]){
  assert.deepEqual(await inspect(mk(()=>{calls++;},()=>({...w,...delta}))),{state:'not_available'});
 }
 assert.equal(calls,0);
});
test('even an exact-looking read is discarded after rebinding or revocation while verifying',async()=>{
 for(const next of [null,{...w,attempt:'second'},{...w,epoch:2},{...w,profile:'rotated'},{...w,region:'cn-fixture'}]){
  let current=w;
  const pre=mk(async b=>{await Promise.resolve();current=next;return wind(b);},()=>current);
  assert.deepEqual(await inspect(pre),{state:'not_available'});
 }
});
test('non-detached or misleading proof cannot leak identities, raw errors or key values',async()=>{
 for(const wrong of [{credential:'oops'},{profile:'another'},{source:'claimed_by_provider'},
  {epoch:2},{provider:'relevance'}])
  assert.deepEqual(await inspect(mk(b=>({...wind(b),...wrong}))),{state:'not_available'});
 assert.deepEqual(await inspect(mk(()=>{throw Error('oops');})),{state:'not_available'});
});
