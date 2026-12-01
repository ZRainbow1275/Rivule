import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
import {makeProviderReadPreflight} from '../storage/provider-read-preflight.mjs';
test('two independent seats: a broad status credential blocks only that lookup and never releases the merge',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'rivule-credential-')),f=join(dir,'coord.sqlite');
 const open=()=>{
  const db=new DatabaseSync(f),l=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
  });l.prepare();return {db,...l};
 };
 let a=open(),b=open();t.after(()=>{a.db.close();b.db.close();rmSync(dir,{recursive:true,force:true});});
 const scope='policy-rehearsal',origin='status-research',peer='public-outline',merge='editor-merge';
 const owner={scope,role:'coordinator',subject:'master'},l={scope,role:'worker',subject:'seat-read'},r={scope,role:'worker',subject:'seat-write'};
 const hash=s=>createHash('sha256').update(s).digest('hex');
 let v=0;
 const write=(led,auth,task,type,routing={},profile)=>{
  const ver=v++,z=led.append({auth,at:100+ver,expectedVersion:ver,command:{id:'replay-'+v,type,task,...routing},profile});assert(z.committed,JSON.stringify(z));
 };
 for(const [task,requires] of [[origin,[]],[peer,[]],[merge,[origin,peer]]])write(a,owner,task,'add',{capability:'read',inputDigest:hash(task),requires,allowedRegions:['us']});
 function begin(led,id,auth){
  const profile={worker:auth.subject,provider:'fixture',lane:auth.subject,ready:true,authorized:true,dataRegions:['us'],capabilities:['read']};
  write(led,auth,id,'claim',{worker:auth.subject,leaseMs:1000},profile);
  write(led,auth,id,'begin',{fence:1},profile);
  write(led,auth,id,'acknowledged',{fence:1,receipt:'fixture-'+id},profile);
 }
 begin(a,origin,l);
 const authState=()=>[a.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),a.outboxAfter(scope)];
 const project=()=>Object.fromEntries(a.projectAll(scope).cards.map(c=>[c.task,c.state]));
 const base={owner:'master',seat:l.subject,task:origin,attempt:'first',epoch:1,region:'intl-fixture',profile:'offline-profile',operation:'original_status_metadata'};
 let bound={...base,provider:'relevance',resource:'relevance-isolated'},proofMode='full',calls=0;
 const pre=makeProviderReadPreflight({enabled:true,resolveBinding:()=>bound,verifyCapability:q=>{
  calls++;
  const env={...q,source:'synthetic_host_capability_check'};
  if(q.provider==='relevance')return {...env,scopeClass:'full_project_key'};
  return {...env,scopeClass:'exact_path_job_read',instanceVersion:'1.825.0',pathAllowed:true,roleAllowed:true,
   scopes:['jobs:read:'+q.resource,...(proofMode==='full'?['jobs:write']:[])]};
 }});
 const frames=[];
 async function capture(phase,expected,peerState){
  const before=authState();
  const refusal=await pre.inspect('master',r.subject,origin);assert.equal(refusal.state,'not_available');
  const result=await pre.inspect('master',l.subject,origin);
  assert.equal(result.state,expected);assert.deepEqual(authState(),before);
  assert.equal(project()[origin],'running');assert.equal(project()[peer],peerState);assert.equal(project()[merge],'blocked');
  const begins=a.outboxAfter(scope).filter(e=>e.task===origin&&e.phase==='begin').length;
  assert.equal(begins,1);frames.push({phase,preflight:result.state,peer:peerState,merge:'blocked',begins});
 }
 await capture('broad_project','provider_key_broader_than_read','ready');assert.equal(calls,1);
 begin(b,peer,r);
 write(b,r,peer,'reported',{fence:1,receipt:'fixture-'+peer,artifact:hash(peer)});
 write(b,owner,peer,'accept',{fence:1,artifact:hash(peer)});
 await capture('independent_peer_done','provider_key_broader_than_read','accepted');
 // Separate future host binding could be reviewed; this deliberately creates no provider job and no permission.
 bound={...base,provider:'windmill',resource:'f/fixture/status_emitter',epoch:2};
 await capture('new_binding_extra_write','provider_scope_not_verified','accepted');
 proofMode='exact';
 const old=authState();a.db.close();a=open();assert.deepEqual(authState(),old);
 await capture('exact_scope_demo','scope_matches_rehearsal_only','accepted');assert.equal(calls,4);
 const publicJson=JSON.stringify(frames);
 for(const token of [scope,origin,peer,merge,r.subject,l.subject,'fixture/status','offline-profile'])assert(!publicJson.includes(token));
 if(process.env.RIVULE_PROVIDER_PREFLIGHT_REPLAY==='1')console.log('RIVULE_PROVIDER_PREFLIGHT_REPLAY:'+publicJson);
});
