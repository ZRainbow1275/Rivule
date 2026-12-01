import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
import {makeCozeDeploymentLifecycleFixture} from '../adapter/coze-ai-deployment-lifecycle-fixture.mjs';

test('Coze lifecycle board replay distinguishes projection from one optional lookup',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'rv-coze-board-')),path=join(dir,'joint.sqlite');
 const open=()=>{
  const db=new DatabaseSync(path);
  const journal=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
  });journal.prepare();return {db,...journal};
 };
 let a=open(),b=open();t.after(()=>{a.db.close();b.db.close();rmSync(dir,{recursive:true,force:true});});
 const scope='coze-offline-proof',task='fixture-remote',peer='fact-review',merge='edit-synthesis';
 const own={scope,role:'coordinator',subject:'fixture-master'},left={scope,role:'worker',subject:'fixture-reader'},right={scope,role:'worker',subject:'independent'};
 const digest=s=>createHash('sha256').update(s).digest('hex');
 const beginCount=()=>a.outboxAfter(scope).filter(e=>e.task===task&&e.phase==='begin').length;
 const capture=()=>[a.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),a.outboxAfter(scope)];
 const project=()=>Object.fromEntries(a.projectAll(scope).cards.map(c=>[c.task,c.state]));
 let ver=0;
 function append(led,auth,task,type,extra={},profile){
  const z=led.append({auth,at:100+ver,expectedVersion:ver,command:{id:'coze-branch-'+ver,type,task,...extra},profile});
  assert.equal(z.committed,true,JSON.stringify(z));ver++;
 }
 const profile=worker=>({worker,provider:'fixture',lane:worker,ready:true,authorized:true,dataRegions:['cn-mainland'],capabilities:['read']});
 function begin(led,auth,id){
  append(led,auth,id,'claim',{worker:auth.subject,leaseMs:1000},profile(auth.subject));
  append(led,auth,id,'begin',{fence:1},profile(auth.subject));
  append(led,auth,id,'acknowledged',{fence:1,receipt:id+'-opaque-receipt'},profile(auth.subject));
 }
 for(const [id,requires] of [[task,[]],[peer,[]],[merge,[task,peer]]])
  append(a,own,id,'add',{capability:'read',inputDigest:digest(id),requires,allowedRegions:['cn-mainland']});
 begin(a,left,task);a.db.exec('CREATE TABLE single_lookup(k TEXT PRIMARY KEY)');

 const frames=[];
 const pinned={owner:own.subject,seat:left.subject,task,remoteTask:'a'.repeat(32),
  deployment:'fixture-original',generation:1,endpoint:'fixture-unchanged-endpoint',
  credentialRef:'fixture-original-key',deadline:1200,region:'cn-fixture'};
 const intent='explicit_lookup_with_possible_keepalive',nonce='fixture-single-permit';
 const grant={...pinned,nonce,expires:1100,intent};
 const cmd={owner:own.subject,seat:left.subject,task,intent,grant};
 let current=pinned,clock=500,calls=0,started,release;
 const entered=new Promise(r=>started=r);
 const host=()=>makeCozeDeploymentLifecycleFixture({enabled:true,now:()=>clock,resolveBinding:()=>current,
  claimOnce:key=>a.db.prepare('INSERT OR IGNORE INTO single_lookup VALUES(?)').run(key).changes===1,
  probeSynthetic:r=>{calls++;assert.equal(r.method,'GET');assert.equal(r.generation,1);
   assert.equal(r.path,'/task/'+pinned.remoteTask);
   return new Promise(f=>{release=f;started();});
  }});
 let fixture=host();
 function record(phase,state){
  const p=project(),begins=beginCount();
  assert.equal(p[merge],'blocked');assert.equal(p[task],'running');assert.equal(begins,1);
  frames.push({phase,state,peer:p[peer],merge:p[merge],begins,calls});
 }
 const before=capture();
 const auto=await fixture.inspect({...cmd,intent:'board_refresh'});
 assert.equal(auto.state,'blocked_automatic_keepalive');assert.deepEqual(capture(),before);assert.equal(calls,0);
 record('refresh_no_remote_probe',auto.state);
 const flight=fixture.inspect(cmd);await entered;assert.deepEqual(capture(),before);
 begin(b,right,peer);append(b,right,peer,'reported',{fence:1,receipt:peer+'-opaque-receipt',artifact:digest(peer)});
 append(b,own,peer,'accept',{fence:1,artifact:digest(peer)});
 const accepted=capture();assert.equal(project()[peer],'accepted');assert.equal(calls,1);
 const duplicate=await fixture.inspect(cmd);assert.equal(duplicate.state,'lookup_grant_already_used');
 record('one_query_peer_accepted',duplicate.state);
 current={...pinned,deployment:'fixture-replacement',generation:2};
 release({status:'completed',result:'synthetic and not accepted'});
 const late=await flight;assert.equal(late.state,'old_deployment_not_verified');assert.deepEqual(capture(),accepted);
 record('same_address_old_response_discarded',late.state);
 a.db.close();a=open();fixture=host();current=pinned;
 const reopened=await fixture.inspect(cmd);assert.equal(reopened.state,'lookup_grant_already_used');
 clock=1200;const expired=await fixture.inspect(cmd);
 assert.equal(expired.state,'local_deadline_elapsed_unverified');assert.deepEqual(capture(),accepted);assert.equal(calls,1);
 record('cold_reload_deadline_unknown',expired.state);
 if(process.env.RIVULE_COZE_DEPLOYMENT_REPLAY==='1') console.log('RIVULE_COZE_DEPLOYMENT_REPLAY:'+JSON.stringify(frames));
});
