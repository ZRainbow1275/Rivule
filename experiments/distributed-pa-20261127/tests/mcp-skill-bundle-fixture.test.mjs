import A from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {labSkillIdentity,labMcpDeclaration,makeMcpSkillFixture,makeMcpSkillBundleFixture} from '../adapter/mcp-skill-fixture.mjs';
import {packageSnapshot} from '../adapter/skill-bundle-preflight.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const {schemaPin,...recipe}=labSkillIdentity;
const args={request:'coordinator',job:'fixture-task',recipe,inputs:{region:'cn'},declaration:labMcpDeclaration};
const scope={workspace:'fixture-board',slot:args.job,executor:'fixed-local',installation:'install-one',epoch:'v1'};
const authority=x=>({board:x.workspace,subject:'fixture-main',policyEpoch:x.epoch,job:x.slot,executor:x.executor,installation:x.installation,
 mode:'offline-fixture',active:true,role:'coordinator',rights:new Set(['skill:fixture:propose','skill:fixture:run'])});
const file=(path,bytes)=>({path,kind:'regular',bytes:Buffer.from(bytes)});
const entry=readFileSync(new URL('../skills/lab-provider-summary/SKILL.md',import.meta.url));
function snapshot(s=scope,b='one'){
 const bundle={name:recipe.name,version:'1',files:[file('SKILL.md',entry),file('assets/banner.txt',b)]};
 const bundleDigest=packageSnapshot(bundle).digest;
 return {bundle,lineage:{workspace:s.workspace,slot:s.slot,currentEpoch:s.epoch,currentSubject:'fixture-main',complete:true,prior:[]},installation:{...s,bundleDigest,mode:'offline-fixture',active:true},review:{...s,bundleDigest,toolPin:schemaPin,active:true}};
}
function harness(t){
 const dir=mkdtempSync(join(tmpdir(),'rivule-bundle-bind-')),path=join(dir,'lab.sqlite'),handles=[];
 let row=snapshot(),auth=authority(scope),approval=null,now=12,inTx=false,onRead=null,onApproval=null,abort=false;
 t.after(()=>{for(const db of handles)db.close();rmSync(dir,{recursive:true,force:true})});
 return {set row(x){row=x},get row(){return row},set auth(x){auth=x},set approval(x){approval=x},set now(x){now=x},
  set readHook(f){onRead=f},set approvalHook(f){onApproval=f},set abort(x){abort=x},
  open(strict=true){
   const db=new DatabaseSync(path);handles.push(db);
   const make=strict?makeMcpSkillBundleFixture:makeMcpSkillFixture;
   const lab=make({enabled:true,
    sql:{exec:(q,...a)=>q.startsWith('SELECT')?db.prepare(q).all(...a):(a.length?db.prepare(q).run(...a):db.exec(q),[])},
    transactionSync(fn){db.exec('BEGIN IMMEDIATE');inTx=true;try{const result=fn();if(abort)throw Error('rollback');
      db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}finally{inTx=false;}},
    resolve:req=>req==='coordinator'?auth:null,resolveApproval:()=>{A(inTx);onApproval?.();return approval},clock:()=>now,
    resolveBundle:v=>{A(Object.isFrozen(v));A.equal(v.installation,auth.installation);onRead?.(inTx);return row;},validatorKey:Buffer.alloc(32,9)});
   return {lab,db,state:()=>db.prepare('SELECT * FROM lab_mcp_skill_once_v1').all(),business:()=>db.prepare('SELECT * FROM lab_mcp_skill_business_v2').all()};
  }
 };
}
function approve(h,lab,proposal=args,id='owner-one',v=scope){
 const p=lab.propose(proposal);A.equal(p.phase,'awaiting_approval');
 const bundleGrant={...v,bundleDigest:h.row.installation.bundleDigest,toolPin:schemaPin,operationPin:hash(p.operation),grantId:id,
  issuedAt:10,expiresAt:20,active:true};
 const approval={id,source:'mock-owner-registry',explicit:true,operation:p.operation,
   scope:[v.workspace,h.row.lineage.currentSubject,v.epoch,v.slot],issuedAt:10,expiresAt:20,bundleGrant};
 h.approval=approval;return {request:{...proposal,operation:p.operation,approvalId:id},approval};
}
test('strict mode requires an explicit host-side bundle resolver',()=>A.throws(()=>makeMcpSkillBundleFixture({}),/bundle registry required/));
test('a valid reviewed pack resolves outside proposal and twice inside the spend transaction',t=>{
 const h=harness(t),{lab,state}=h.open(),seen=[];h.readHook=x=>seen.push(x);
 const {request}=approve(h,lab);
 A.equal(lab.run(request).phase,'result_for_review');A.equal(state().length,1);
 A.deepEqual(seen,[false,true,true]);A(!JSON.stringify(state()).includes('banner.txt'));
});
test('asset edit causes a review hold without spending old approval; review alone does not approve the new action',t=>{
 const h=harness(t),{lab,state}=h.open();
 const {request}=approve(h,lab);h.row.bundle.files[1].bytes[0]=88;
 A.equal(lab.run(request).reason,'bundle_review_required');
 h.row=snapshot(scope,'Xne');A.equal(lab.run(request).reason,'approval_required');A.equal(state().length,0);
 A.equal(lab.run(approve(h,lab,args,'owner-new').request).phase,'result_for_review');
});
test('a different SKILL.md is not the fixed count recipe, even if its bundle was reviewed',t=>{
 const h=harness(t),{lab,state}=h.open();
 const row=snapshot();row.bundle.files[0]=file('SKILL.md','other recipe');
 row.installation.bundleDigest=row.review.bundleDigest=packageSnapshot(row.bundle).digest;h.row=row;
 A.equal(lab.propose(args).reason,'recipe_review_required');A.equal(state().length,0);
});
test('missing install, late review revocation and new executor scope fail closed',t=>{
 const h=harness(t),{lab,state}=h.open();const {request}=approve(h,lab);
 h.row.review.active=false;A.equal(lab.run(request).reason,'bundle_review_required');
 h.row=snapshot();h.row.installation.active=false;A.equal(lab.run(request).reason,'bundle_binding_required');
 h.row=snapshot();h.auth=authority({...scope,executor:'other-local'});
 A.equal(lab.run(request).reason,'bundle_binding_required');A.equal(state().length,0);
});
test('late authority replacement during approval resolution is rejected inside commit',t=>{
 const h=harness(t),{lab,state}=h.open();const {request}=approve(h,lab);
 h.approvalHook=()=>{h.row=snapshot();h.row.review.active=false};
 A.equal(lab.run(request).reason,'bundle_changed_before_commit');A.equal(state().length,0);
 h.approvalHook=null;h.row=snapshot();
 A.equal(lab.run(request).phase,'result_for_review');
});
test('base approval cannot stand in for bundle grant, mismatched grant ID, operation or lifetime',t=>{
 const h=harness(t),{lab,state}=h.open();const {request,approval}=approve(h,lab);
 for(const bundleGrant of [undefined,{...approval.bundleGrant,grantId:'another'},
  {...approval.bundleGrant,operationPin:'0'.repeat(64)},{...approval.bundleGrant,expiresAt:19}]){
  h.approval={...approval,bundleGrant};A.equal(lab.run(request).reason,'bundle_action_approval_required');
 }
 A.equal(state().length,0);h.approval=approval;h.now=20;A.equal(lab.run(request).reason,'approval_required');
});
test('rollback does not spend; new package and new approved ID cannot repeat a cold-start original run',t=>{
 const h=harness(t),a=h.open(),p=approve(h,a.lab);
 h.abort=true;A.throws(()=>a.lab.run(p.request),/rollback/);A.equal(a.state().length,0);
 h.abort=false;const b=h.open();A.equal(b.lab.run(p.request).phase,'result_for_review');
 h.row=snapshot(scope,'updated');const c=h.open();const fresh=approve(h,c.lab,args,'owner-fresh');
 A.notEqual(fresh.request.operation,p.request.operation);
 A.equal(c.lab.run(fresh.request).reason,'already_applied');A.equal(c.state().length,1);
});
test('upgrading the fixed fixture does not replay an existing consumed invocation',t=>{
 const h=harness(t),a=h.open(false);A.equal(a.lab.run(approve(h,a.lab).request).phase,'result_for_review');
 const b=h.open();A.equal(b.lab.run(approve(h,b.lab,args,'bound-owner').request).reason,'already_applied');A.equal(b.state().length,1);
});

test('cold reopen after authority and installer change preserves the original side-effect key',t=>{
 const h=harness(t),a=h.open(),old=approve(h,a.lab);
 A.equal(a.lab.run(old.request).phase,'result_for_review');A.equal(a.business().length,1);
 const v={...scope,epoch:'v2',installation:'install-two',executor:'next-local'};
 h.auth={...authority(v),subject:'replacement-main'};h.row=snapshot(v,'same-job-new-asset');
 h.row.lineage.currentSubject='replacement-main';h.row.lineage.prior=[{subject:'fixture-main',epoch:'v1'}];
 const b=h.open();A.equal(b.lab.run(old.request).reason,'approval_required');
 const fresh=approve(h,b.lab,args,'owner-two',v);
 A.equal(b.lab.run(fresh.request).reason,'already_applied');
 A.deepEqual(b.business(),a.business());A.equal(b.state().length,1);
 // Distinct fixed action: same original slot but a different explicitly approved region.
 const other=approve(h,b.lab,{...args,inputs:{region:'global'}},'global-owner',v);
 A.deepEqual(b.lab.run(other.request).output,{count:3});A.equal(b.business().length,2);
});
test('pre-upgrade V1 receipts under previous subjects and epochs do not get reexecuted',t=>{
 const h=harness(t),a=h.open(false);A.equal(a.lab.run(approve(h,a.lab).request).phase,'result_for_review');
 // Represent a database that predates V2: preserve the receipt and remove only
 // the new table so reopening has to take the migration path.
 a.db.exec('DROP TABLE lab_mcp_skill_business_v2');
 const v={...scope,epoch:'v5',installation:'install-five'};
 h.auth={...authority(v),subject:'replacement-main'};h.row=snapshot(v);
 h.row.lineage.currentSubject='replacement-main';
 h.row.lineage.prior=[{subject:'intermediate',epoch:'v3'},{subject:'fixture-main',epoch:'v1'}];
 const b=h.open(),key=approve(h,b.lab,args,'owner-five',v);
 A.equal(b.lab.run(key.request).reason,'already_applied');
 A.equal(b.state().length,1);A.equal(b.business().length,0);
});
test('missing, mismatched, duplicate or incomplete original lineage cannot consume a grant',t=>{
 const h=harness(t),{lab,state,business}=h.open(),ok=approve(h,lab);
 const row=snapshot(),l=row.lineage;
 for(const lineage of [undefined,{...l,complete:false},{...l,slot:'other'},{...l,currentSubject:'other'},
    {...l,prior:[{subject:'fixture-main',epoch:'v1'}]},{...l,prior:[{subject:'1',epoch:'2'},{subject:'1',epoch:'2'}]}]){
  h.row={...row,lineage};A.equal(lab.run({...ok.request,lineage:l}).reason,'original_lineage_unverified');
 }
 A.equal(state().length,0);A.equal(business().length,0);
});
test('changing formerly trusted lineage during approval read does not spend',t=>{
 const h=harness(t),{lab,state,business}=h.open(),key=approve(h,lab);
 h.approvalHook=()=>{h.row.lineage={...h.row.lineage,prior:[{subject:'old-main',epoch:'old-epoch'}]}};
 A.equal(lab.run(key.request).reason,'bundle_changed_before_commit');A.equal(state().length,0);
 A.equal(business().length,0);
});
test('migration preserves workspace isolation; new workspace can use same slot and inputs',t=>{
 const h=harness(t),{lab,state,business}=h.open();A.equal(lab.run(approve(h,lab).request).phase,'result_for_review');
 const v={...scope,workspace:'independent-board'};h.auth=authority(v);h.row=snapshot(v);
 const key=approve(h,lab,args,'owner-one',v);A.equal(lab.run(key.request).phase,'result_for_review');
 A.equal(state().length,2);A.equal(business().length,2);
});
