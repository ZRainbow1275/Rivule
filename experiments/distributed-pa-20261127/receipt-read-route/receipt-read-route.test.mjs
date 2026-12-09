import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MessageBridge} from '../../../src/owner/message-bridge.mjs';
import {bridgeTools,bridgeSourceOperation} from '../../../src/owner/bridge-source-contract.mjs';
import {createSourceBridge} from '../../../src/sdk/source-bridge.mjs';
import {planReceiptRead,projectResponseRead} from './receipt-read-route.mjs';

const S={source_id:'mock-pa',enabled:true};
const ctx={source_id:S.source_id,project_id:'mock-project',task_id:'mock-task',run_id:'mock-run',branch_id:'mock-main',thread_id:'mock-thread'};
const authority={source:S.source_id,account:'local-fixture-account',authorizationRevision:1,scopes:['pa:receipt'],verified:true};
const record={kind:'source_response',receiptId:'fixture-receipt',context:ctx,authority};
const sdkContext=Object.fromEntries(Object.entries(ctx).filter(([k])=>k!=='source_id'));
test('original authorized response selects one existing read-only tool',()=>{
 assert.deepEqual(planReceiptRead(record,record,authority,bridgeTools),{state:'read_only',tool:'bridge_response_receipt',args:{receipt_id:record.receiptId}});
});
test('original command cannot accidentally become an inbound claim or outbound response',()=>{
 const command={...record,kind:'command'};
 assert.equal(planReceiptRead(command,command,authority,bridgeTools).reason,'no_command_reader');
 assert.equal(planReceiptRead(record,command,authority,bridgeTools).reason,'original_response_missing');
 assert.equal(planReceiptRead(record,{...record,receiptId:'another'},authority,bridgeTools).state,'awaiting_evidence');
 assert.equal(planReceiptRead(record,{...record,context:{...ctx,thread_id:'other'}},authority,bridgeTools).state,'awaiting_evidence');
});
test('unknown authority, wider grants or changed catalogs do not create a plan',()=>{
 for(const authorityChange of [{verified:false},{account:'other'},{authorizationRevision:2},{scopes:['pa:publish','pa:receipt']},{source:'other'},{scopes:[]}]){
  assert.equal(planReceiptRead(record,record,{...authority,...authorityChange},bridgeTools).reason,'read_authority_unconfirmed');
 }
 const t=bridgeTools.find(x=>x.name==='bridge_response_receipt');
 assert.equal(planReceiptRead(record,record,authority,[t,t]).reason,'reader_unconfirmed');
 assert.equal(planReceiptRead(record,record,authority,[{...t,annotations:{...t.annotations,readOnlyHint:false}}]).reason,'reader_unconfirmed');
 assert.equal(planReceiptRead(record,record,authority,[{...t,inputSchema:{...t.inputSchema,additionalProperties:true}}]).reason,'reader_unconfirmed');
 assert.equal(planReceiptRead(record,record,authority,bridgeTools.filter(x=>x!==t)).reason,'reader_unconfirmed');
});
test('the actual SDK can check the original outbound receipt against read-only SQLite',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'rivule-receipt-readonly-')),p=join(dir,'synthetic.sqlite');
 let db=new DatabaseSync(p);
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 const bindings={ownerId:'fixture',appId:'fixture',userId:'fixture',dmId:'fixture',allowedProjectIds:[ctx.project_id],sources:[S]};
 const sql={exec(q,...a){if(q.trimStart().startsWith('CREATE TABLE')){db.exec(q);return {toArray:()=>[]}}return {toArray:()=>db.prepare(q).all(...a)}}};
 function make(readOnly){
   const storage={sql,transaction:async fn=>{
     assert.equal(readOnly,false,'a receipt read must not enter a write transaction');
     db.exec('BEGIN IMMEDIATE');
     try{const x=await fn(storage);db.exec('COMMIT');return x}
     catch(e){db.exec('ROLLBACK');throw e}
   }};
   return new MessageBridge({storage,bindings,sourceBinding:()=>1,enqueueTask(){assert.fail('no tasks')},
    enqueueResponse(...a){assert.equal(readOnly,false,'a receipt read must not enqueue');
     db.prepare("INSERT INTO outbox (receipt,status,last_error) VALUES (?,'sent',NULL)").run(a[3]);
    }});
 }
 db.exec('CREATE TABLE branches(branch_key TEXT PRIMARY KEY, source_id TEXT, project_id TEXT, payload TEXT, archived INTEGER); CREATE TABLE outbox(receipt TEXT,status TEXT,last_error TEXT)');
 db.prepare('INSERT INTO branches VALUES(?,?,?,?,0)').run(JSON.stringify([S.source_id,ctx.task_id,ctx.run_id,ctx.branch_id]),S.source_id,ctx.project_id,JSON.stringify({...ctx,sensitivity:'normal'}));
 const w=make(false);
 await w.setPreference(S,{mode:'every_response',commands_enabled:false,expected_revision:0,confirm:true});
 await w.registerContext(S,sdkContext);
 const first=await w.publishResponse(S,{...sdkContext,response_id:'fixture-response',text:'Synthetic inspection',content_kind:'user_visible_response',origin:'source'});
 db.close();
 db=new DatabaseSync(p,{readOnly:true});
 const bridge=make(true), calls=[];
 const item={...record,receiptId:first.receipt_id};
 const source=createSourceBridge({source_id:S.source_id,call:(action,args)=>{
   calls.push(action);
   assert.equal(action,'response_receipt'); 
   return bridgeSourceOperation(bridge,S,action,args);
 }});
 const plan=planReceiptRead(item,item,authority,bridgeTools);
 assert.equal(plan.state,'read_only');
 const reply=await source.receipt(plan.args.receipt_id);
 assert.deepEqual(calls,['response_receipt']);
 assert.deepEqual(projectResponseRead(item,item,authority,reply,bridgeTools),
   {state:'read',event:'accepted',channels:{discord:'provider_accepted',qq:'unsupported'},recipientConfirmation:'not_observed'});
 assert.equal(db.prepare('SELECT COUNT(*) n FROM bridge_commands').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM outbox').get().n,1);
 assert.equal(projectResponseRead(item,item,authority,{...reply,context:{...reply.context,run_id:'unrelated'}},bridgeTools).reason,'response_unmatched');
 assert.equal(projectResponseRead(item,item,authority,{...reply,receipt_id:'other'},bridgeTools).reason,'response_unmatched');
 const conservative=projectResponseRead(item,item,authority,{...reply,recipient_confirmation:'mistaken',channels:{discord:{state:'received'}}},bridgeTools);
 assert.equal(conservative.channels.discord,'unknown');assert.equal(conservative.recipientConfirmation,'not_observed');
 assert.doesNotMatch(JSON.stringify(conservative),/mock-task|fixture-response|receipt_id/);
});
