import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {start,openRead,readback,attachLocalAcceptance,board} from './task-observation.mjs';
const scope={account:'a',workspace:'w',pod:'pod-1',task:'t-14',authorization:'local-3'};
const view=(status,conversationId=null,more={})=>({scope,status,conversationId,...more});
function ingest(s,v){const {next,ticket}=openRead(s);const r=readback(next,ticket,v);assert.ok(r.ok,r.reason);return r.next}
const accepted=s=>attachLocalAcceptance(s,{scope,episode:s.episode,observation:s.applied,receiptId:'accepted-1',
 artifactSha:'a'.repeat(64),verifiedByBoard:true});
test('agent can label Dust done without linked conversation or manual acceptance; no resend',()=>{
 const s=ingest(start(scope),view('done',null,{doneBy:'agent',accepted:true,privateTitle:'do-not-copy'}));
 assert.equal(board(s).sourceLabel,'Dust 标记完成'); assert.equal(board(s).currentLocalAcceptance,null);
 assert.equal(board(s).nextAction,'verify-artifact'); assert.doesNotMatch(JSON.stringify(s),/do-not-copy/);
});
test('linked In progress is evidence that an agent was started, not currently live',()=>{
 const s=ingest(start(scope),view('in_progress','c-1'));
 assert.equal(board(s).sourceLabel,'Dust 已启动会话');assert.equal(board(s).nextAction,'none');
 const {next,ticket}=openRead(s); assert.equal(readback(next,ticket,view('in_progress')).ok,false);
});
test('switching authorized Pod, original task or generation rejects readback',()=>{
 const {next,ticket}=openRead(start(scope));
 for (const k of ['account','workspace','pod','task','authorization']) {
  assert.equal(readback(next,ticket,view('done',null,{scope:{...scope,[k]:'other'}})).reason,'wrong-original');
 }
});
test('late Done cannot replace newer manually observed Open; no stale or duplicate receipt',()=>{
 const first=openRead(start(scope)), second=openRead(first.next);
 assert.equal(readback(second.next,first.ticket,view('done')).reason,'stale-or-repeated');
 const open=readback(second.next,second.ticket,view('open'));
 assert.ok(open.ok); assert.equal(board(open.next).sourceLabel,'Dust 待开始');
 assert.equal(readback(open.next,second.ticket,view('done')).reason,'stale-or-repeated');
});
test('one verified Rivule acceptance per episode; pending newer original read blocks stale adoption',()=>{
 const s=ingest(start(scope),view('done','c-1'));assert.equal(attachLocalAcceptance(s,{scope,episode:1,observation:1,receiptId:'p'}),null);
 const yes=accepted(s);assert.equal(board(yes).currentLocalAcceptance.episode,1);
 assert.equal(accepted(yes),null);assert.equal(accepted(openRead(s).next),null);
});
test('reopen moves verified local receipt to history and does not automatically accept later re-completion',()=>{
 const a=accepted(ingest(start(scope),view('done','c-1')));
 const reopened=ingest(a,view('open'));
 assert.equal(reopened.episode,2);assert.equal(board(reopened).historicalAcceptances,1);
 assert.equal(board(reopened).currentLocalAcceptance,null);
 const done=ingest(ingest(reopened,view('in_progress','c-2')),view('done','c-2'));
 assert.equal(done.episode,2);assert.equal(board(done).currentLocalAcceptance,null);
 assert.equal(board(done).nextAction,'verify-artifact');
 assert.equal(attachLocalAcceptance(done,{scope,episode:1,observation:1,receiptId:'old',artifactSha:'a'.repeat(64),verifiedByBoard:true}),null);
});
test('removed/unknown data never suggests restarting task; linked conversation cannot be silently replaced',()=>{
 const c=ingest(start(scope),view('done','old-c')), {next,ticket}=openRead(c);
 assert.equal(readback(next,ticket,view('deleted')).ok,false);
 assert.equal(readback(next,ticket,view('done')).reason,'missing-original-conversation');
 const changed=readback(next,ticket,view('done','new-c'));assert.equal(changed.next.episode,2);
 assert.equal(board(next).nextAction,'verify-original');
});
test('SQLite cold read: acceptance history survives; body, person and temporary data never persisted',()=>{
 const tmp=mkdtempSync(join(tmpdir(),'dust-manual-ledger-')), f=join(tmp,'pilot.db');
 try{
  let s=accepted(ingest(start(scope),view('done','c-1',{body:'marker-private-task-description',assignee:'marker-private-assignee'})));
  s=ingest(s,view('open',null,{token:'marker-private-api-token'}));
  let db=new DatabaseSync(f);
  db.exec('CREATE TABLE fixture(v TEXT NOT NULL)');db.prepare('INSERT INTO fixture VALUES (?)').run(JSON.stringify(s));db.close();
  db=new DatabaseSync(f,{readOnly:true});const copy=JSON.parse(db.prepare('SELECT v FROM fixture').get().v);db.close();
  assert.deepEqual(board(copy),board(s));assert.equal(board(copy).historicalAcceptances,1);
  assert.doesNotMatch(readFileSync(f).toString(),/marker-private/);
 }finally{rmSync(tmp,{recursive:true,force:true})}
});

test('prior verified acceptance is marked historical-to-this-read while refresh is pending',()=>{
 const done=accepted(ingest(start(scope),view('done','same-conversation')));
 const {next,ticket}=openRead(done);
 assert.equal(board(next).currentLocalAcceptance,null);
 assert.deepEqual(board(next).lastConfirmedLocalAcceptance, done.accepted);
 assert.equal(board(next).nextAction,'verify-original');
 const now=readback(next,ticket,view('done','same-conversation')).next;
 assert.deepEqual(board(now).currentLocalAcceptance,done.accepted);
 assert.equal(board(now).lastConfirmedLocalAcceptance,null);
});
