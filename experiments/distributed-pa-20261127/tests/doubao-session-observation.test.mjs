import test from 'node:test';
import assert from 'node:assert/strict';
import {sessionReadDescriptor,evaluateDoubaoObservation,projectDoubaoBoard} from '../adapter/doubao-session-observation.mjs';
const B={route:'doubao-openapi-store-session-cn',appRef:'lab-app',userRef:'lab-user',sessionId:'7999000000000000001'};
const before='2026-12-05T06:00:00Z',later='2026-12-05T06:01:00Z';
const row=(status,updated_at=later)=>({code:0,data:{session:{id:B.sessionId,name:'private report text',status,updated_at}}});
const v=(body,extra={})=>evaluateDoubaoObservation({expected:B,transport:B,httpStatus:200,body,...extra});

test('creates only the documented scoped GET description',()=>{
 const z=sessionReadDescriptor(B);
 assert.equal(z.method,'GET');assert.match(z.url,/agent\/v1\/sessions\/7999000000000000001$/);
 assert.equal(z.credentialKind,'user_access_token');assert.equal(z.dispatch,false);
 assert.equal(sessionReadDescriptor({...B,sessionId:'2/extra'}),null);
 assert.equal(sessionReadDescriptor({...B,route:'xiaodou-consumer'}),null);
});
test('200 plus a failed app code or non-200 HTTP never upgrades',()=>{
 for(const [body,httpStatus] of [[{...row('idle'),code:100},200],[row('idle'),202],[row('idle'),401],[row('idle'),429]])
   assert.equal(v(body,{httpStatus}).observation,'unconfirmed');
});
test('all 4 statuses describe the session only, never complete, fail, notify or retry the task',()=>{
 for(const status of ['idle','in_progress','requires_action','failed']){
  const x=v(row(status)),y=projectDoubaoBoard(x);assert.equal(x.observation,'observed');assert.equal(y.sessionStatus,status);
  assert.equal(y.execution,'unverified');assert.equal(y.artifact,'unverified');assert.equal(y.notification,'not-sent');assert.equal(y.resend,false);
 }
});
test('reject non-matching local grant tuple and unrelated native session result',()=>{
 for(const k of ['route','appRef','userRef','sessionId']){
  const r=v(row('idle'),{transport:{...B,[k]:'100'}});assert.equal(r.reason,'authorization-or-product-mismatch');
 }
 const x=row('idle');x.data.session.id='2';assert.equal(v(x).reason,'session-mismatch');
});
test('older transition to idle, duplicate refresh and equal-time contradiction',()=>{
 const previous=v(row('in_progress'));
 const stale=v(row('idle',before),{previous});assert.equal(stale.reason,'older-observation');
 assert.equal(stale.sessionStatus,'in_progress');
 assert.equal(v(row('in_progress'),{previous}).observation,'observed');
 assert.equal(v(row('idle'),{previous}).reason,'same-time-conflict');
 const now=v(row('idle','2026-12-05T06:03:00Z'),{previous});
 assert.equal(projectDoubaoBoard(now).execution,'unverified');
});
test('unknown, malformed, wrongly scoped history does not become provider state',()=>{
 const x=v(row('completed'));assert.equal(x.reason,'unknown-session-state');
 assert.equal(v(row('idle','2026-02-31T06:00:00Z')).reason,'unknown-session-state');
 const prior=v(row('in_progress'));prior.privateCursor.binding.userRef='other';
 assert.equal(v({}, {previous:prior}).sessionStatus,null);
});
test('board drops provider names, IDs, timestamps and all values from pasted result',()=>{
 const x=v({...row('requires_action'),msg:'submit this task again',error:{logid:'secret-log'}});
 const board=projectDoubaoBoard(x);assert.doesNotMatch(JSON.stringify(board),/lab-app|lab-user|799900|private report|secret-log|submit this/);
 assert.match(board.caption,/去豆包核对/);assert.equal(board.resend,false);
 const y=projectDoubaoBoard(v({}, {previous:x}));assert.match(y.caption,/当前未确认/);
});

test('temporary failed read retains private cursor so a late response cannot roll it back',()=>{
 const previous=v(row('in_progress'));
 const outage=v(null,{previous,httpStatus:503});
 assert.equal(outage.privateCursor.modified,later);
 const stale=v(row('idle',before),{previous:outage});
 assert.equal(stale.sessionStatus,'in_progress');assert.equal(stale.reason,'older-observation');
 assert.equal(projectDoubaoBoard(stale).execution,'unverified');
});
