import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
import {makeRegionStatusMirror} from '../storage/region-status-mirror.mjs';
const scope='cross-fixture',viewer='desk-viewer',task='source-memo',peer='public-brief',merge='merge-memo';
const pin={scope,viewer,task,attempt:'try-a',bindingEpoch:'grant-a',originZone:'cn-fixture',viewerZone:'international-fixture',statusOnly:true,active:true};
const raw={scope,task,attempt:'try-a',originZone:'cn-fixture',kind:'waiting_owner'};
const state=status=>({status});
const hidden=state('status_not_visible');
const setup=(other={})=>makeRegionStatusMirror({enabled:true,resolveGrant:()=>({...pin}),readOriginStatus:()=>({...raw}),...other});
const read=m=>m.inspect(scope,viewer,task);
test('default off, malformed callers and broad grants never read the origin',async()=>{
 let reads=0,grants=0;
 const opts={resolveGrant:()=>{grants++;return {...pin}},readOriginStatus:()=>{reads++;return raw}};
 const m=makeRegionStatusMirror(opts);
 assert.deepEqual(Object.keys(m),['inspect']);assert.deepEqual(await read(m),state('disabled'));assert.equal(grants,0);
 assert.deepEqual(await setup(opts).inspect(scope,'wrong-viewer',task),hidden);
 assert.deepEqual(await setup(opts).inspect('bad scope',viewer,task),hidden);
 for(const p of [{statusOnly:false},{active:false},{viewerZone:'unknown'},{originZone:'international-fixture'},{attempt:''},{extra:'broad'}])
  assert.deepEqual(await read(setup({...opts,resolveGrant:()=>({...pin,...p})})),hidden);
 assert.equal(reads,0);
});
test('only the three fixed states can cross the synthetic zone; authorization and content stay at source',async()=>{
 const cases=[['waiting_owner','owner_input_at_origin'],['running','original_work_running'],['reported','origin_review_pending']];
 for(const [kind,expected] of cases){
  const result=await read(setup({readOriginStatus:p=>{
   assert(Object.isFrozen(p));
   assert.deepEqual(p,{scope,task,originZone:'cn-fixture',attempt:'try-a'});
   return {...raw,kind};
  }}));
  assert.deepEqual(result,state(expected));assert(Object.isFrozen(result));
 }
 for(const patch of [{kind:'approved'},{kind:'toString'},{kind:'__proto__'},{approvalUrl:'fixture-link'},{body:'sensitive-source-sentinel'},{attempt:'try-b'},{originZone:'international-fixture'},{scope:'nearby-scope'},{task:'neighbor-task'}])
  assert.deepEqual(await read(setup({readOriginStatus:()=>({...raw,...patch})})),hidden);
 let tapped=false;
 const poison={...raw};Object.defineProperty(poison,'kind',{get(){tapped=true;throw new Error('body');}});
 assert.deepEqual(await read(setup({readOriginStatus:()=>poison})),hidden);assert.equal(tapped,false);
});
test('a withdrawn or retargeted grant while the origin status read is pending returns no state',async()=>{
 for(const patch of [{active:false},{bindingEpoch:'grant-b'},{attempt:'try-b'},{viewerZone:'cn-fixture'},{statusOnly:false}]){
  let bound={...pin},release,enter;
  const hold=new Promise(r=>{release=r}),started=new Promise(r=>{enter=r});
  const m=setup({resolveGrant:()=>bound,readOriginStatus:async()=>{enter();return hold;}});
  const result=read(m);await started;bound={...bound,...patch};release(raw);
  assert.deepEqual(await result,hidden);
 }
});
test('region mirror replay: native wait stays at source; foreign monitoring cannot settle or resend',async t=>{
 const temp=mkdtempSync(join(tmpdir(),'rivule-region-')), file=join(temp,'coord.sqlite');
 const open=()=>{
  const db=new DatabaseSync(file);
  const ledger=makeSqlJournal({
   sql:{exec(q,...a){return q.startsWith('SELECT')?db.prepare(q).all(...a):a.length?db.prepare(q).run(...a):db.exec(q);}},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
  });ledger.prepare();return {db,...ledger};
 };
 let a=open();const b=open();t.after(()=>{a.db.close();b.db.close();rmSync(temp,{recursive:true,force:true});});
 const origin={scope,role:'worker',subject:'seat-origin'},ind={scope,role:'worker',subject:'seat-public'};
 const owner={scope,role:'coordinator',subject:'owner-origin'};
 const hash=s=>createHash('sha256').update(s).digest('hex');
 let next=0;
 const write=(ledger,auth,task,type,data={},profile)=>{
  const at=90+next,expectedVersion=next++;
  const r=ledger.append({auth,at,expectedVersion,command:{id:'event-'+next,task,type,...data},profile});assert(r.committed,JSON.stringify(r));
 };
 for(const [id,zone,requires] of [[task,'cn-mainland',[]],[peer,'us',[]],[merge,'cn-mainland',[task,peer]]])
  write(a,owner,id,'add',{capability:'read',inputDigest:hash(id),requires,allowedRegions:[zone]});
 const begin=(ledger,auth,id,zone,receipt)=>{
  const p={worker:auth.subject,provider:'fixture',lane:auth.subject,ready:true,authorized:true,dataRegions:[zone],capabilities:['read']};
  write(ledger,auth,id,'claim',{worker:auth.subject,leaseMs:1000},p);
  write(ledger,auth,id,'begin',{fence:1},p);
  write(ledger,auth,id,'acknowledged',{fence:1,receipt},p);
 };
 begin(a,origin,task,'cn-mainland','native-origin-stub');
 let grant={...pin,statusOnly:false}, nativeKind='waiting_owner',reads=0;
 const mirror=()=>setup({resolveGrant:()=>grant,readOriginStatus:()=>{reads++;return {...raw,kind:nativeKind};}});
 const dbState=()=>[a.db.prepare('SELECT * FROM lab_coord_event ORDER BY v').all(),a.outboxAfter(scope)];
 const frames=[];
 async function take(phase,expected,peerState){
  const before=dbState();const outcome=await read(mirror());assert.deepEqual(outcome,state(expected));assert.deepEqual(dbState(),before);
  const p=Object.fromEntries(a.projectAll(scope).cards.map(c=>[c.task,c.state]));
  assert.equal(p[task],'running');assert.equal(p[peer],peerState);assert.equal(p[merge],'blocked');
  const begins=a.outboxAfter(scope).filter(x=>x.task===task&&x.phase==='begin').length;assert.equal(begins,1);
  frames.push({phase,status:outcome.status,peer:p[peer],merge:p[merge],begins});
 }
 await take('private','status_not_visible','ready');assert.equal(reads,0);
 grant={...pin};await take('origin_wait','owner_input_at_origin','ready');
 begin(b,ind,peer,'us','independent-stub');
 write(b,ind,peer,'reported',{fence:1,receipt:'independent-stub',artifact:hash(peer)});
 write(b,owner,peer,'accept',{fence:1,artifact:hash(peer)});
 await take('peer_accepted','owner_input_at_origin','accepted');
 const before=dbState();a.db.close();a=open();assert.deepEqual(dbState(),before);
 grant={...pin,active:false,bindingEpoch:'grant-b'};await take('revoked','status_not_visible','accepted');assert.equal(reads,2);
 grant={...pin,bindingEpoch:'grant-c'};nativeKind='reported';await take('origin_reported','origin_review_pending','accepted');
 const data=JSON.stringify(frames);for(const privateValue of [scope,viewer,task,peer,merge+'-','native-origin-stub','grant-c','try-a','cn-mainland',hash(peer)])assert(!data.includes(privateValue));
 if(process.env.RIVULE_REGION_REPLAY==='1')console.log('RIVULE_REGION_REPLAY:'+data);
});
