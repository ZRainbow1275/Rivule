import test from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeSqlJournal} from '../storage/sql-journal.mjs';

const h=s=>createHash('sha256').update(s).digest('hex');
const scope='windmill-lab',task='original',peer='independent',merge='merge',worker='windmill-seat',lane='pinned-flow';
const subject=(role,subject)=>({role,scope,subject});
const owner=subject('coordinator','editor'),agent=subject('worker',worker),other=subject('worker','parallel-seat');
const profile={provider:'windmill-pinned-flow',worker,lane,ready:true,authorized:true,capabilities:['review'],dataRegions:['us']};
const independent={...profile,provider:'paper',worker:other.subject,lane:'parallel-flow'};
const version='817',attempt='first_attempt',workspace='fixture_board',path='f/lab/public',input='Three fictional public notices',result='Fictional sources reviewed';
const id='aaaabbbb-1112-4444-8c61-001122334455',instance='demo_instance';
function inputs(){return {
 binding:{instance,workspace,flowPath:path,versionId:version,attemptTag:attempt,inputDigest:h(input),jobId:id,
  dispatch:{source:'original_async_receipt',verified:true,httpStatus:201,method:'POST',jobId:id,route:'/api/w/'+workspace+'/jobs/run/fv/'+version}},
 read:{httpStatus:404,audit:{fixtureVerified:true,currentPolicy:true,privateInstance:true,embeddedAgentPinned:true,managedMemoryOff:true,
  onlyApprovedModelEgress:true,readVisibilityVerified:true,retentionWindowVerified:true,instance,workspace,
  approvedFlowPath:path,approvedVersionId:version,runGrantTag:'send',readGrantTag:'read',method:'GET',
  route:'/api/w/'+workspace+'/jobs_u/get/'+id,noLogs:true,noCode:true,runScopes:['jobs:run:flows:'+path],readScopes:['jobs:read:'+path]},
 body:{type:'CompletedJob',id,workspace_id:workspace,script_path:path,job_kind:'flow',is_flow_step:false,
  parent_job:null,success:true,canceled:false,duration_ms:24,
  args:{rivule_version:version,rivule_attempt:attempt,rivule_text:input},result:{rivule_result:result}}}
};}
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'windmill-rivule-')),conns=new Set(),file=join(dir,'board.sqlite');
 t.after(()=>{for(const d of conns)d.close();rmSync(dir,{recursive:true,force:true})});
 const f={data:inputs(),epoch:'g1',denied:false,calls:0,flip:false};
 f.open=(enabled=true)=>{
  const db=new DatabaseSync(file);conns.add(db);db.exec('PRAGMA busy_timeout=5000');
  const b=makeSqlJournal({sql:{exec(q,...a){if(q.startsWith('SELECT'))return db.prepare(q).all(...a);return a.length?db.prepare(q).run(...a):db.exec(q)}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const x=fn();db.exec('COMMIT');return x}catch(e){db.exec('ROLLBACK');throw e}},
   windmillFixture:{enabled,resolve(request,target){
    f.calls++;
    if(request!=='fixture_owner_session'||f.denied||target.scope!==scope||target.task!==task||target.fence!==1)return null;
    return {...target,auth:owner,epoch:f.flip&&f.calls%2===0?'g2':f.epoch,worker,lane,mayReadTask:true,...f.data};
   }}});
  b.prepare();return {...b,db,close(){if(conns.delete(db))db.close()}};
 };
 return f;
}
function write(b,auth,v,t,type,fields,route){return b.append({auth,at:v+20,expectedVersion:v,command:{type,task:t,id:'ev-'+(v+1),...fields},profile:route});}
function prep(b,receipt=id){
 for(const [v,t,requires] of [[0,task,[]],[1,peer,[]],[2,merge,[task,peer]]])
  A(write(b,owner,v,t,'add',{capability:'review',inputDigest:h(t===task?input:t),requires,allowedRegions:['us']}).committed);
 A(write(b,agent,3,task,'claim',{worker,leaseMs:500},profile).committed);
 A.equal(write(b,agent,4,task,'begin',{fence:1},profile).permit.provider,profile.provider);
 A(write(b,agent,5,task,'acknowledged',{fence:1,receipt}).committed);
}
const inspect=(b,v=6,extra={})=>b.inspectWindmillFixture('fixture_owner_session',{scope,task,fence:1,expectedVersion:v,...extra});
const rows=b=>JSON.stringify([b.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),b.outboxAfter(scope)]);
const starts=b=>b.outboxAfter(scope).filter(e=>e.task===task&&e.phase==='begin').length;
test('Windmill read visibility replay: 403/404 do not re-dispatch, other work advances, exact read only previews',t=>{
 const f=fixture(t),a=f.open(),view=b=>Object.fromEntries(b.projectAll(scope).cards.map(c=>[c.task,c.state])),frames=[];
 prep(a);
 const take=(b,phase,v)=>{const old=rows(b),decision=inspect(b,v).state;A.equal(rows(b),old);const s=view(b);
  frames.push({phase,decision,peer:s[peer],merge:s[merge],begins:starts(b)});A.equal(s[task],'running');};
 f.data.read.httpStatus=403;take(a,'denied',6);
 f.data.read.httpStatus=404;take(a,'missing',6);
 a.close();const b=f.open();A.deepEqual(inspect(b),{state:'original_job_unavailable'});
 A(write(b,other,6,peer,'claim',{worker:other.subject,leaseMs:500},independent).committed);
 A(write(b,other,7,peer,'begin',{fence:1},independent).committed);
 A(write(b,other,8,peer,'acknowledged',{fence:1,receipt:'parallel-receipt'}).committed);
 A(write(b,other,9,peer,'reported',{fence:1,receipt:'parallel-receipt',artifact:h(peer)}).committed);
 A(write(b,owner,10,peer,'accept',{fence:1,artifact:h(peer)}).committed);
 take(b,'peer_ready',11);
 f.data.read.httpStatus=200;take(b,'review_only',11);
 A.deepEqual(frames,[
  {phase:'denied',decision:'read_not_authorized',peer:'ready',merge:'blocked',begins:1},
  {phase:'missing',decision:'original_job_unavailable',peer:'ready',merge:'blocked',begins:1},
  {phase:'peer_ready',decision:'original_job_unavailable',peer:'accepted',merge:'blocked',begins:1},
  {phase:'review_only',decision:'awaiting_coordinator_review',peer:'accepted',merge:'blocked',begins:1}
 ]);
 A.throws(()=>write(b,owner,11,task,'accept',{fence:1,artifact:h(result)}),/artifact_mismatch/);
 A.throws(()=>write(b,agent,11,task,'begin',{fence:1},profile),/lease/);
 A.equal(starts(b),1);
 for(const s of [id,input,result,h(result),instance,attempt,path,workspace])A(!JSON.stringify(frames).includes(s));
 if(process.env.RIVULE_WINDMILL_BOARD_REPLAY==='1')console.log('RIVULE_WINDMILL_BOARD_REPLAY:'+JSON.stringify(frames));
});
test('Windmill preview fails closed on stale authority, different receipt/input, and unrelated response',t=>{
 const f=fixture(t),a=f.open();prep(a);const before=rows(a);
 A.throws(()=>inspect(f.open(false)),/windmill_fixture_disabled/);
 A.throws(()=>inspect(a,6,{fence:2}),/windmill_fixture_not_authorized/);
 A.throws(()=>inspect(a,6,{task:peer}),/windmill_fixture_not_authorized/);
 A.deepEqual(inspect(a,5),{state:'stale_or_closed'});
 f.denied=true;A.throws(()=>inspect(a),/windmill_fixture_not_authorized/);f.denied=false;
 f.calls=0;f.flip=true;A.throws(()=>inspect(a),/windmill_fixture_grant_changed/);f.flip=false;
 f.data.binding.inputDigest=h('not original');A.deepEqual(inspect(a),{state:'original_binding_unproven'});
 f.data=inputs();f.data.binding.jobId='different';A.deepEqual(inspect(a),{state:'original_binding_unproven'});
 f.data=inputs();f.data.read.httpStatus=200;f.data.read.body.parent_job=id;A.deepEqual(inspect(a),{state:'original_job_unproven'});
 A.equal(rows(a),before);
});
