import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MessageBridge } from '../../../src/owner/message-bridge.mjs';
import { presentCommand } from './command-receipt.mjs';

// Synthetic local owner/task only. No channel, host, network or real credentials.
async function fixture(t, pref) {
  const dir = mkdtempSync(join(tmpdir(), 'rivule-receipt-reopen-'));
  const file = join(dir, 'synthetic.sqlite');
  const x = { now: 10_000, db: null };
  const source = { source_id: 'synthetic-pa', enabled: true };
  const context = {project_id:'fixture-p',task_id:'fixture-t',run_id:'fixture-r',branch_id:'fixture-b',thread_id:'fixture-thread'};
  const event = { channel:pref, owner_id:'fixture-o', event_id:'fixture-event', requester_id:'fixture-u', conversation_id:'fixture-d' };
  const command = {source_id:source.source_id,...context,text:'Synthetic report only',ttl_seconds:180};
  const bindings = {ownerId:event.owner_id,appId:'fixture-a',userId:event.requester_id,dmId:event.conversation_id,allowedProjectIds:[context.project_id],sources:[source]};
  function open() {
    x.db?.close();
    x.db = new DatabaseSync(file);
    const storage = {
      sql:{ exec(q,...args) {
        if(q.trimStart().startsWith('CREATE TABLE')) { x.db.exec(q); return {toArray:()=>[]}; }
        return {toArray:()=>x.db.prepare(q).all(...args)};
      }},
      async transaction(fn) {
        x.db.exec('BEGIN IMMEDIATE');
        try { const v=await fn(storage); x.db.exec('COMMIT'); return v; }
        catch(e) { x.db.exec('ROLLBACK'); throw e; }
      }
    };
    x.bridge = new MessageBridge({storage,bindings,sourceBinding:()=>1,recipient:t=>t===event,now:()=>x.now,
      enqueueResponse(){assert.fail('unexpected response dispatch');},
      enqueueTask(){assert.fail('unexpected task dispatch');}});
  }
  t.after(()=>{x.db?.close();rmSync(dir,{recursive:true,force:true});});
  open();
  x.db.exec('CREATE TABLE branches(branch_key TEXT PRIMARY KEY, source_id TEXT, project_id TEXT, payload TEXT, archived INTEGER)');
  x.db.prepare('INSERT INTO branches VALUES(?,?,?,?,0)').run(JSON.stringify([source.source_id,context.task_id,context.run_id,context.branch_id]),source.source_id,context.project_id,JSON.stringify({source_id:source.source_id,...context,sensitivity:'normal'}));
  await x.bridge.setPreference(source,{mode:'task_updates',commands_enabled:true,expected_revision:0,confirm:true});
  await x.bridge.registerContext(source,context);
  const enqueue = () => x.bridge.enqueueCommand(event,command);
  const claimed = await enqueue().then(()=>x.bridge.claim(source,{...context,claim_id:'fixture-claim'}));
  const original={id:claimed.command_id,source:source.source_id,context:JSON.stringify(context)};
  const ack = outcome => x.bridge.acknowledge(source,{command_id:claimed.command_id,claim_token:claimed.claim_token,outcome});
  const read = () => x.db.prepare('SELECT state,ack,payload FROM bridge_commands WHERE command_id=?').get(original.id);
  const rowCount = () => x.db.prepare('SELECT COUNT(*) n FROM bridge_commands').get().n;
  const obs = (receipt,extra={}) => ({kind:'command',confirmed:true,source:original.source,context:original.context,receipt,...extra});
  return {x,open,claimed,original,ack,read,enqueue,rowCount,obs};
}

test('lapsed lease with no report remains checkable; late first report survives cold reopen',async t=>{
  const f=await fixture(t,'discord');
  f.x.now=f.claimed.claim_until; f.open(); f.x.bridge.expire();
  assert.equal(f.read().state,'unknown'); assert.equal(f.read().ack,null);
  // Only the synthetic fixture reads SQL; no live read API is assumed.
  const projected=presentCommand(f.original,f.obs({command_id:f.original.id,state:f.read().state}));
  assert.equal(projected.label,'结果待核对');assert.equal(projected.next,'verify_original');
  assert.equal(projected.sendAgain,false);
  const receipt=await f.ack('completed');
  assert.equal(receipt.execution_confirmed_by,'source_report_only');
  assert.equal(presentCommand(f.original,f.obs(receipt)).label,'助手报告已完成');
  f.open();
  assert.equal(f.read().ack,'completed');assert.equal(f.read().payload,null);
  assert.equal((await f.ack('completed')).duplicate,true);
  assert.equal(f.rowCount(),1);
});

test('source-reported unknown stays separate, survives reopen and never becomes a new execution',async t=>{
  const f=await fixture(t,'qq');
  const receipt=await f.ack('unknown');
  assert.equal(receipt.execution_confirmed_by,'source_report_only');
  const initial=presentCommand(f.original,f.obs(receipt));
  assert.equal(initial.label,'助手报告结果未确认');assert.equal(initial.next,'inspect_original_evidence');
  f.open();
  assert.equal(f.read().ack,'unknown');assert.equal(f.read().payload,null);
  const retry=await f.ack('unknown'); assert.equal(retry.duplicate,true);
  assert.equal(presentCommand(f.original,f.obs(retry)).label,'结果待核对');
  // Proof only after the trusted local fixture recovered the persisted ACK.
  const confirmedAck={command_id:f.original.id,source:f.original.source,context:f.original.context,
      outcome:f.read().ack,basis:'source_report_only',verified:true};
  assert.deepEqual(presentCommand(f.original,f.obs(retry,{confirmedAck})),initial);
  await assert.rejects(f.ack('completed'),e=>e.code==='bridge_ack_conflict');
  assert.equal(f.read().ack,'unknown');assert.equal(f.rowCount(),1);
  for(const other of [{source:'different-pa'},{context:'different-task'},{command_id:'other'},{verified:false},{outcome:'completed'}]){
    const v=presentCommand(f.original,f.obs(retry,{confirmedAck:{...confirmedAck,...other}}));
    assert.equal(v.label,'结果待核对');assert.equal(v.sendAgain,false);assert.equal(v.changesTaskStatus,false);
  }
  assert.equal(initial.artifactVerified,false);assert.equal(initial.changesTaskStatus,false);
  assert.doesNotMatch(JSON.stringify(initial),/fixture-|synthetic-pa|claim_token/);
});
