import A from 'node:assert/strict';import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {labSkillIdentity,labMcpDeclaration} from '../adapter/mcp-skill-fixture.mjs';
import {createHash} from 'node:crypto';
import {packageSnapshot} from '../adapter/skill-bundle-preflight.mjs';
import {makeMcpSkillBoardFixture,makeMcpSkillBundleBoardFixture,localSkillCard,localSkillProfile} from '../storage/mcp-skill-board-fixture.mjs';
import {makeSqlJournal} from '../storage/sql-journal.mjs';
const {scope,task,subject,worker,capability,inputDigest}=localSkillCard;
const {schemaPin,...recipe}=labSkillIdentity;
const req={request:'lab-main',recipe,inputs:{region:'cn'},declaration:labMcpDeclaration};
function fixture(t,inp=inputDigest,both=false,strict=false){
 const dir=mkdtempSync(join(tmpdir(),'rivule-mcp-board-')),dbs=[];
 t.after(()=>{dbs.forEach(db=>db.close());rmSync(dir,{force:true,recursive:true})});
 let approval=null,epoch='policy-v1',abort=false,rights=['skill:fixture:propose','skill:fixture:run','skill:fixture:accept'];
 const bundleScope=()=>({workspace:scope,slot:task,executor:worker,installation:'mock-skill-bundle',epoch});
 const entry=readFileSync(new URL('../skills/lab-provider-summary/SKILL.md',import.meta.url));
 function pack(v){
  const bundle={name:recipe.name,version:'1',files:[{path:'SKILL.md',kind:'regular',bytes:entry},
    {path:'references/count.txt',kind:'regular',bytes:Buffer.from(v)}]};
  const bundleDigest=packageSnapshot(bundle).digest, common={...bundleScope(),active:true,bundleDigest};
  return {bundle,lineage:{workspace:scope,slot:task,currentEpoch:epoch,currentSubject:subject,complete:true,prior:[]},installation:{...common,mode:'offline-fixture'},review:{...common,toolPin:schemaPin}};
 }
 let bundleRow=pack('original');
 const open=()=>{
  const db=new DatabaseSync(join(dir,'lab.sqlite'));dbs.push(db);db.exec('PRAGMA busy_timeout=5000');
  const sql={exec:(q,...a)=>q.startsWith('SELECT')?db.prepare(q).all(...a):(a.length?db.prepare(q).run(...a):db.exec(q),[])};
  const transactionSync=fn=>{db.exec('BEGIN IMMEDIATE');try{const out=fn();if(abort)throw Error('abort');db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}};
  const board=makeSqlJournal({sql,transactionSync});
  const openBoard=strict?makeMcpSkillBundleBoardFixture:makeMcpSkillBoardFixture;
  const bridge=openBoard({enabled:true,sql,transactionSync,resolveBundle:()=>bundleRow,resolve:r=>r==='lab-main'?{
   role:'coordinator',mode:'offline-fixture',active:true,board:scope,subject,job:task,policyEpoch:epoch,rights:new Set(rights),
   executor:worker,installation:bundleScope().installation
  }:null,resolveApproval:()=>approval,clock:()=>13,validatorKey:Buffer.alloc(32,1)});
  const view=()=>board.projectAll(scope),count=()=>db.prepare('SELECT COUNT(*) n FROM lab_mcp_skill_once_v1').get().n;
  const put=(type,fields,at=12,actor=subject,role='coordinator',key=task)=>board.append({
   auth:{scope,subject:actor,role},profile:both&&key==='peer'?{...localSkillProfile,worker:'peer-seat',lane:'peer-proof'}:localSkillProfile,at,expectedVersion:view().asOfVersion,
   command:{type,id:type+'-'+key,task:key,...fields}});
  return {bridge,board,db,view,put,count};
 };
 const h=open();
 for(const [key,requires] of [[task,[]],['peer',[]],['merge',both?[task,'peer']:[task]]])
  h.put('add',{requires,capability,allowedRegions:['cn-mainland'],inputDigest:inp},11,subject,'coordinator',key);
 h.put('claim',{worker,leaseMs:100},12,worker,'worker');
 const approve=(candidate=req)=>{
  const {operation}=h.bridge.propose(candidate);A(operation);
  const approvalId='owner-fixture-one';
  approval={source:'mock-owner-registry',explicit:true,operation,scope:[scope,subject,epoch,task],id:approvalId,issuedAt:12,expiresAt:30};
  if(strict)approval.bundleGrant={...bundleScope(),active:true,grantId:approvalId,toolPin:schemaPin,
   bundleDigest:bundleRow.installation.bundleDigest,operationPin:createHash('sha256').update(operation).digest('hex'),issuedAt:12,expiresAt:30};
  return {...candidate,operation,approvalId};
 };
 return {open,h,approve,replace:v=>{bundleRow=pack(v)},revoke:()=>{bundleRow.review.active=false},epoch:x=>{epoch=x},rights:x=>{rights=x},abort:x=>{abort=x}};
}
const run=(h,candidate,over={})=>h.bridge.run({candidate,expectedVersion:4,at:13,fence:1,...over});
const card=(h,key=task)=>h.view().cards.find(c=>c.task===key);
test('MCP offline board replay uses actual approval and canonical review while schema drift makes no write',t=>{
 const f=fixture(t),h=f.h,frames=[];
 function snap(db,r,label){
  const {schema,scope,asOfVersion,cards}=db.view();
  frames.push({schema,scope,asOfVersion,cards:cards.map(({task,state,worker,taskVersion,dependencies})=>({task,state,worker,taskVersion,
   dependencies:dependencies.map(({task,state})=>({task,state}))})),
   label,skill:{phase:r.phase,...(r.reason?{reason:r.reason}:{}),...(typeof r.output?.count==='number'?{count:r.output.count}:{}),runs:db.count()}});
 }
 const found=h.bridge.inspect(req);A.equal(found.phase,'reviewed_discovery');
 snap(h,found,'发现本地测试工具和已固定版本的 Skill。此时尚未批准执行。');
 const proposed=h.bridge.propose(req);A.equal(proposed.phase,'awaiting_approval');
 A.equal(run(h,req).reason,'approval_required');
 snap(h,proposed,'主 Agent 核对工具、Skill 版本和这次输入；合稿仍等待。');
 const approved=f.approve();
 const changed={...approved,declaration:{...req.declaration,tool:{...req.declaration.tool,
  outputSchema:{...req.declaration.tool.outputSchema,additionalProperties:true}}}};
 const blocked=run(h,changed);A.equal(blocked.reason,'tool_review_required');A.equal(h.count(),0);A.equal(h.view().asOfVersion,4);
 snap(h,blocked,'工具的结果格式变了，旧批准没有被消费。这一次不运行。');
 const cold=f.open(),out=run(cold,approved);A.equal(out.phase,'result_for_review');A.equal(out.version,7);
 A.deepEqual(out.output,{count:2});A.equal(cold.count(),1);
 A.equal(card(cold).state,'reported');A.equal(card(cold,'merge').state,'blocked');
 snap(cold,out,'原审核版本执行一次。示例结果是 2 条，正等主 Agent 验收。');
 A.equal(run(h,approved).reason,'board_changed');
 const bits={fence:1,reportVersion:7,expectedVersion:7};
 const exact=cold.bridge.readArtifact(req.request,bits);A.equal(exact.artifact,out.artifact);
 A.equal(cold.bridge.acceptArtifact(req.request,{...bits,seenArtifact:'0'.repeat(64)}).reason,'artifact_review_changed');
 A.deepEqual(cold.bridge.acceptArtifact(req.request,{...bits,seenArtifact:out.artifact}),{phase:'accepted',version:8,duplicate:false});
 A.equal(card(cold,'merge').state,'ready');
 snap(cold,{phase:'accepted',output:out.output},'主 Agent 验收本次结果，后续合稿解锁。');
 const serialized=JSON.stringify(frames);
 for(const s of [approved.operation,approved.approvalId,out.artifact,'fixture-main','inputDigest','receipt','schemaPin','permit','cursor'])
  A(!serialized.includes(s));
 if(process.env.RIVULE_SKILL_REPLAY==='1')console.log('RIVULE_SKILL_REPLAY:'+serialized);
});
test('revocation, revision conflict, wrong card input and aborted transaction leave approval spend and outbox unchanged',t=>{
 A.throws(()=>makeMcpSkillBoardFixture(),/disabled/);
 const f=fixture(t),h=f.h,approved=f.approve(),cold=f.open();
 A.equal(run(h,approved,{expectedVersion:3}).reason,'board_changed');
 A.equal(run(h,approved,{fence:2}).reason,'board_changed');
 f.epoch('policy-v2');A.equal(run(h,approved).reason,'approval_required');f.epoch('policy-v1');
 f.rights(['skill:fixture:propose']);A.equal(run(h,approved).reason,'approval_required');
 f.rights(['skill:fixture:propose','skill:fixture:run']);
 const outbox=()=>h.board.outboxAfter(scope).length;
 f.abort(true);A.throws(()=>run(h,approved),/abort/);f.abort(false);
 A.equal(h.count(),0);A.equal(outbox(),4);A.equal(card(h).state,'leased');
 const mismatch=fixture(t,'0'.repeat(64));A.throws(()=>run(mismatch.h,mismatch.approve()),/fixture card plan changed/);
 A.equal(mismatch.h.count(),0);A.equal(mismatch.h.board.outboxAfter(scope).length,4);
 A.equal(run(cold,approved).phase,'result_for_review');A.equal(h.count(),1);A.equal(outbox(),7);
 A.equal(run(h,approved,{expectedVersion:7}).reason,'board_changed');
});

test('after cold open, replacement bytes and an unrelated invocation do not authorize merge',t=>{
 const f=fixture(t),h=f.h,out=run(h,f.approve());
 const read=f.open(),sel={fence:1,reportVersion:7,expectedVersion:7,seenArtifact:out.artifact};
 const patch=read.db.prepare('UPDATE lab_mcp_artifact_v1 SET bytes=?');
 patch.run(Buffer.from('{"count":3}'));
 for(const meth of ['readArtifact','acceptArtifact'])
  A.equal(read.bridge[meth](req.request,sel).reason,'artifact_unverified');
 A.equal(card(read,'merge').state,'blocked');
 patch.run(Buffer.from('{"count":2}'));
 const original=read.db.prepare('SELECT invocation FROM lab_mcp_artifact_v1').get().invocation;
 const patchInvocation=read.db.prepare('UPDATE lab_mcp_artifact_v1 SET invocation=?');
 const forged='other-synthetic-invocation';
 read.db.prepare('INSERT INTO lab_mcp_skill_once_v1 (approvalKey,invocation,receipt) VALUES (?,?,?)').run('separate-fixture-key',forged,'unrelated-receipt');
 patchInvocation.run(forged);
 A.equal(read.bridge.acceptArtifact(req.request,sel).reason,'artifact_unverified');
 patchInvocation.run(original);
 A.equal(read.bridge.readArtifact(req.request,{...sel,reportVersion:6}).reason,'artifact_unverified');
 A.equal(read.bridge.readArtifact('other-request',sel).reason,'review_binding_required');
 f.epoch('policy-replaced');
 A.equal(read.bridge.acceptArtifact(req.request,sel).reason,'artifact_unverified');
 f.epoch('policy-v1');
 f.rights(['skill:fixture:run','skill:fixture:propose']);
 A.equal(read.bridge.acceptArtifact(req.request,sel).reason,'review_binding_required');
 f.rights(['skill:fixture:accept']); // review does not re-enable execution
 A.equal(read.bridge.readArtifact(req.request,sel).phase,'artifact_ready_for_review');
 A.equal(read.bridge.acceptArtifact(req.request,sel).phase,'accepted');
 A.equal(card(read,'merge').state,'ready');
});
test('acceptance is fenced by the latest board revision and only retries its original commit',t=>{
 const f=fixture(t),h=f.h,out=run(h,f.approve()),read=f.open();
 const sel={fence:1,reportVersion:7,expectedVersion:7,seenArtifact:out.artifact};
 A.equal(read.bridge.readArtifact(req.request,sel).version,7);
 read.put('add',{requires:[],capability,allowedRegions:['cn-mainland'],inputDigest},13,subject,'coordinator','another-peer');
 A.equal(h.bridge.acceptArtifact(req.request,sel).reason,'board_changed');
 const updated={...sel,expectedVersion:8};
 f.abort(true);A.throws(()=>read.bridge.acceptArtifact(req.request,updated),/abort/);f.abort(false);
 A.equal(card(h,'merge').state,'blocked');
 const n=()=>h.board.outboxAfter(scope).filter(e=>e.phase==='accept').length;
 A.equal(n(),0);
 A.deepEqual(read.bridge.acceptArtifact(req.request,updated),{phase:'accepted',version:9,duplicate:false});
 A.deepEqual(f.open().bridge.acceptArtifact(req.request,updated),{phase:'accepted',version:9,duplicate:true});
 A.equal(n(),1);A.equal(h.count(),1);
 A.equal(card(h,'merge').state,'ready');
});
test('without artifact row, hash-only old report stays unverified after upgrade',t=>{
 const f=fixture(t),h=f.h,out=run(h,f.approve());
 h.db.exec('DELETE FROM lab_mcp_artifact_v1');
 A.equal(f.open().bridge.readArtifact(req.request,{fence:1,reportVersion:7}).reason,'artifact_unverified');
 A.equal(card(h,'merge').state,'blocked');
});
test('post-run declaration changes cannot re-run or change the original result',t=>{
 const f=fixture(t),out=run(f.h,f.approve()),c=f.open();
 const adapted={...req,declaration:{...req.declaration,tool:{...req.declaration.tool,
  outputSchema:{...req.declaration.tool.outputSchema,additionalProperties:true}}}};
 A.equal(c.bridge.inspect(adapted).phase,'discovery_only');
 A.equal(c.bridge.propose(adapted).reason,'tool_review_required');
 const target={fence:1,reportVersion:7,expectedVersion:7};
 A.deepEqual(c.bridge.readArtifact(req.request,target).output,{count:2});
 A.equal(c.bridge.acceptArtifact(req.request,{...target,seenArtifact:out.artifact}).phase,'accepted');
 A.equal(c.count(),1);
});
test('MCP post-run artifact board replay separates declaration changes, byte replacement and acceptance',t=>{
 const f=fixture(t), h=f.h, approved=f.approve(), frames=[];
 function frame(db,phase){
  const {schema,scope,asOfVersion,cards}=db.view();
  frames.push({schema,scope,asOfVersion,cards:cards.map(({task,state,worker,taskVersion,dependencies})=>({task,state,worker,taskVersion,
   dependencies:dependencies.map(({task,state})=>({task,state}))})),postRun:{phase,runs:db.count()}});
  A.equal(db.count(),1);
  A.equal(card(db,'merge').state,phase==='accepted'?'ready':'blocked');
 }
 const out=run(h,approved);A.equal(out.phase,'result_for_review');frame(h,'submitted');
 const cold=f.open(), target={fence:1,reportVersion:7,expectedVersion:7,seenArtifact:out.artifact};
 const changed={...approved,declaration:{...req.declaration,tool:{...req.declaration.tool,
  outputSchema:{...req.declaration.tool.outputSchema,additionalProperties:true}}}};
 A.equal(cold.bridge.inspect(changed).phase,'discovery_only');
 A.equal(cold.bridge.propose(changed).reason,'tool_review_required');
 A.equal(run(cold,changed,{expectedVersion:7}).reason,'tool_review_required');
 frame(cold,'declaration_changed');
 const patch=cold.db.prepare('UPDATE lab_mcp_artifact_v1 SET bytes=?');
 const original=cold.db.prepare('SELECT bytes FROM lab_mcp_artifact_v1').get().bytes;
 // Test-only corruption injection. No UI or production operation replaces bytes.
 patch.run(Buffer.from('{"count":3}'));
 A.equal(cold.bridge.readArtifact(req.request,target).reason,'artifact_unverified');
 A.equal(cold.bridge.acceptArtifact(req.request,target).reason,'artifact_unverified');
 frame(cold,'replacement_rejected');
 patch.run(original);
 f.rights(['skill:fixture:accept']);
 const fresh=f.open(), artifact=fresh.bridge.readArtifact(req.request,target);
 A.equal(artifact.phase,'artifact_ready_for_review');A.equal(artifact.artifact,out.artifact);
 frame(fresh,'original_verified');
 A.deepEqual(fresh.bridge.acceptArtifact(req.request,target),{phase:'accepted',version:8,duplicate:false});
 A.deepEqual(cold.bridge.acceptArtifact(req.request,target),{phase:'accepted',version:8,duplicate:true});
 frame(fresh,'accepted');
 A.deepEqual(frames.map(x=>x.asOfVersion),[7,7,7,7,8]);
 A.equal(fresh.board.outboxAfter(scope).filter(x=>x.phase==='accept').length,1);
 const serialized=JSON.stringify(frames);
 A.doesNotMatch(serialized,/[a-f0-9]{64}|inputDigest|schemaPin|fixture-main|(?:bytes|receipt|approvalId|operation|count|reportVersion|fence)"/i);
 if(process.env.RIVULE_MCP_POSTRUN_REPLAY==='1')console.log('RIVULE_MCP_POSTRUN_REPLAY:'+serialized);
});
test('failure to store exact bytes rolls back original spend, board events and outbox',t=>{
 const f=fixture(t),h=f.h,approval=f.approve();
 h.db.exec("CREATE TRIGGER fail_artifact BEFORE INSERT ON lab_mcp_artifact_v1 BEGIN SELECT RAISE(ABORT, 'fixture artifact failure'); END;");
 A.throws(()=>run(h,approval),/fixture artifact failure/);
 A.equal(h.count(),0);A.equal(h.view().asOfVersion,4);
 A.equal(h.board.outboxAfter(scope).length,4);
 A.equal(h.db.prepare('SELECT COUNT(*) n FROM lab_mcp_artifact_v1').get().n,0);
 h.db.exec('DROP TRIGGER fail_artifact');
 const c=f.open(),out=run(c,approval);
 A.equal(out.phase,'result_for_review');A.equal(h.count(),1);
 A.equal(c.bridge.readArtifact(req.request,{fence:1,reportVersion:7}).artifact,out.artifact);
});

test('ordinary journal writes cannot advance reserved MCP execution states after cold open',t=>{
 const f=fixture(t),cold=f.open(),v=cold.view(),out=cold.board.outboxAfter(scope);
 for(const type of ['begin','acknowledged','reported','reconcile','accept','dify_checkpoint']){
  const asOwner=['reconcile','accept','dify_checkpoint'].includes(type);
  A.throws(()=>cold.put(type,{fence:1},13,asOwner?subject:worker,asOwner?'coordinator':'worker'),
   e=>['mcp_skill_host_commit_required','dify_host_readback_required'].includes(e.code));
 }
 A.deepEqual(cold.view(),v);A.deepEqual(cold.board.outboxAfter(scope),out);A.equal(cold.count(),0);
 const r=run(cold,f.approve());A(r.artifact);A.equal(cold.count(),1);A.equal(card(cold).state,'reported');
 const hidden=Object.keys(cold.board);A(!hidden.some(k=>/commit|enlist/i.test(k)));
});

test('MCP reserved acceptance replay keeps the original locked until dedicated review; peer remains independent',t=>{
 const f=fixture(t,inputDigest,true),h=f.h,r=run(h,f.approve()),cold=f.open(),frames=[];
 function snapshot(phase){
  const {scope,schema,asOfVersion,cards}=cold.view();
  frames.push({scope,schema,asOfVersion,cards:cards.map(({task,state,worker,taskVersion,dependencies})=>({
   task,state,worker,taskVersion,dependencies:dependencies.map(({task,state})=>({task,state}))
  })),reviewFence:{phase,runs:cold.count()}});
 }
 const sel={fence:1,reportVersion:r.version,expectedVersion:r.version,seenArtifact:r.artifact};
 const assertUnchanged=()=>{
  const before=cold.view(),outbox=cold.board.outboxAfter(scope);
  A.throws(()=>cold.put('accept',{fence:1,artifact:r.artifact},13),{code:'mcp_skill_host_commit_required'});
  A.deepEqual(cold.view(),before);A.deepEqual(cold.board.outboxAfter(scope),outbox);
 };
 A.equal(r.version,7);assertUnchanged();snapshot('generic_held');
 const peerReceipt='local-independent-receipt',peerArtifact='1'.repeat(64);
 cold.put('claim',{worker:'peer-seat',leaseMs:100},13,'peer-seat','worker','peer');
 cold.put('begin',{fence:1},13,'peer-seat','worker','peer');
 cold.put('acknowledged',{fence:1,receipt:peerReceipt},13,'peer-seat','worker','peer');
 cold.put('reported',{fence:1,receipt:peerReceipt,artifact:peerArtifact},13,'peer-seat','worker','peer');
 cold.put('accept',{fence:1,artifact:peerArtifact},13,subject,'coordinator','peer');
 A.equal(card(cold,'peer').state,'accepted');A.equal(card(cold,'merge').state,'blocked');assertUnchanged();snapshot('peer_accepted');
 const reboot=f.open(),preview=reboot.bridge.readArtifact(req.request,sel);
 A.equal(preview.phase,'artifact_ready_for_review');A.equal(preview.version,12);
 A.equal(reboot.bridge.acceptArtifact(req.request,sel).reason,'board_changed');
 A.equal(card(reboot,'merge').state,'blocked');snapshot('original_preview');
 const fresh={...sel,expectedVersion:preview.version};
 A.deepEqual(reboot.bridge.acceptArtifact(req.request,fresh),{phase:'accepted',version:13,duplicate:false});
 A.deepEqual(f.open().bridge.acceptArtifact(req.request,fresh),{phase:'accepted',version:13,duplicate:true});
 A.equal(card(reboot,'merge').state,'ready');A.equal(reboot.count(),1);
 A.equal(reboot.board.outboxAfter(scope).filter(x=>x.phase==='accept'&&x.task===task).length,1);
 snapshot('original_accepted');
 const serial=JSON.stringify(frames);
 A.doesNotMatch(serial,/[a-f0-9]{64}|inputDigest|schemaPin|fixture-main|"(?:bytes|receipt|approvalId|operation|reportVersion|fence)":/i);
 if(process.env.RIVULE_MCP_FENCE_REPLAY==='1')console.log('RIVULE_MCP_FENCE_REPLAY:'+serial);
});

test('strict bundle board: edited files require fresh approval; authenticated artifact survives a cold read',t=>{
 const f=fixture(t,inputDigest,false,true),h=f.h,old=f.approve();
 f.replace('edited');
 const cold=f.open();
 A.equal(run(cold,old).reason,'approval_required');A.equal(cold.count(),0);A.equal(cold.view().asOfVersion,4);
 A.equal(card(cold,'merge').state,'blocked');
 const out=run(cold,f.approve());A.equal(out.phase,'result_for_review');
 A.equal(cold.count(),1);A.equal(card(cold).state,'reported');
 const key={fence:1,reportVersion:7,expectedVersion:7,seenArtifact:out.artifact};
 f.replace('changed-after-original-report');
 const reopen=f.open();A.equal(reopen.bridge.readArtifact(req.request,key).artifact,out.artifact);
 A.equal(reopen.bridge.acceptArtifact(req.request,key).phase,'accepted');
 A.equal(card(reopen,'merge').state,'ready');A.equal(reopen.count(),1);
});
test('strict bundle board: revocation or interrupted commit does not report, accept, or write an outbox event',t=>{
 const f=fixture(t,inputDigest,false,true),h=f.h,old=f.approve();
 f.revoke();A.equal(run(h,old).reason,'bundle_review_required');A.equal(h.count(),0);
 f.replace('retry-after-review');const fresh=f.approve();
 f.abort(true);A.throws(()=>run(h,fresh),/abort/);f.abort(false);
 const next=f.open();A.equal(next.count(),0);A.equal(card(next).state,'leased');
 A.equal(card(next,'merge').state,'blocked');A.equal(next.board.outboxAfter(scope).length,4);
 A.equal(next.db.prepare('SELECT COUNT(*) n FROM lab_mcp_artifact_v1').get().n,0);
});

test('strict board abort rolls back the durable business claim as well as report and approval',t=>{
 const f=fixture(t,inputDigest,false,true),h=f.h,approved=f.approve();
 const count=()=>h.db.prepare('SELECT COUNT(*) n FROM lab_mcp_skill_business_v2').get().n;
 f.abort(true);A.throws(()=>run(h,approved),/abort/);f.abort(false);
 A.equal(count(),0);A.equal(card(h).state,'leased');
 const out=run(f.open(),approved);A.equal(out.phase,'result_for_review');A.equal(count(),1);
 const row=h.db.prepare('SELECT invocation FROM lab_mcp_skill_business_v2').get();
 const provenance=h.db.prepare('SELECT invocation FROM lab_mcp_artifact_v1').get();
 A.equal(row.invocation,provenance.invocation);
});
