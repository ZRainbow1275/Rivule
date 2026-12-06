import test from 'node:test';
import A from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {ComposedFixture} from '../composed.mjs';

const scope=Object.freeze({mode:'fixture',provider:'bailian-compatible',region:'cn-beijing',slot:'fixture-slot-one',
 owner:'fixture-owner-one',workspace:'fixture-ws-one',executor:'fixture-executor-one',verifier:'fixture-verifier-two',
 challenge:'fixture-audit-20261206',session:'fixture-session-one',turn:'fixture-turn-one',agent:'fixture-agent-one'});
const policy={leaseMs:100,gapMs:10,maxAttempts:10};
const root=(s=scope,status='completed')=>({http:200,scope:s,record:{id:s.turn,session_id:s.session,
 agent_id:s.agent,subagent_id:null,object:'agent.session.turn',status,completed_at:40}});
const complete=(s=scope)=>({kind:'observed',evidence:{first:root(s),confirm:root(s),pages:[{http:200,scope:s,order:'asc',after:null,
 list:{object:'list',has_more:false,first_id:'one',last_id:'one',data:[{id:'one',turn_id:s.turn,type:'message',role:'assistant',
 phase:'final_answer',status:'completed',content:[{type:'output_text',text:s.challenge+'\nR-07,缺货\nR-18,有货'}]}]}}]}});
function sandbox(t){
 const dir=mkdtempSync(join(tmpdir(),'rivule-joined-')),p=join(dir,'one.sqlite'),all=[];
 t.after(()=>{for(const s of all)try{s.close()}catch{}rmSync(dir,{recursive:true,force:true})});
 return {p,open:(now=0,patch={})=>{const s=new ComposedFixture(p,{scope,policy,bucket:'fixture-aaa',expires:200000,...patch},now);all.push(s);return s}};
}
test('losing tab does not hide or advance existing witness',t=>{
 const {open}=sandbox(t),a=open(),b=open(),ticket=a.start(0);
 A.equal(b.start(1).reason,'read-in-flight');A.equal(b.status(1).readback,'reading');
 A.equal(a.finish(ticket,2,complete()).observation,'artifact-matched');
 A.equal(b.status(2).artifact,'verified-synthetic');
 A.equal(b.status(2).manualReview,'pending');
});
test('denied poll never masks verified receipt',t=>{
 const {open}=sandbox(t),a=open(),t0=a.start(0);
 a.finish(t0,10,complete());
 const {receipt}=a.status(10);
 A.equal(a.review({verifier:scope.verifier,...receipt}),'reviewed-in-fixture');
 A.equal(a.start(20).reason,'original-backoff');
 A.equal(a.status(20).manualReview,'fixture-reviewed');
});
test('cold restart distinguishes stalled read; late evidence cannot resurrect it',t=>{
 const {open}=sandbox(t),a=open(),t0=a.start(0),b=open(100);
 A.equal(b.status(100).readback,'read-expired');A.equal(b.status(100).artifact,'unverified');
 const t1=b.start(100);A.equal(a.finish(t0,101,complete()).reason,'stale-read');
 A.equal(b.finish(t1,102,{kind:'temporary'}).observation,'root-read-unconfirmed');
 A.equal(b.status(102).readback,'idle');
});
test('429 is atomic with evidence visibility and survives reopening',t=>{
 const {open}=sandbox(t),a=open(),t0=a.start(0);
 a.finish(t0,10,complete());const t1=a.start(10010);
 A.equal(a.finish(t1,10020,{kind:'rate-limited',retryMs:5000}).observation,'root-read-unconfirmed');
 const b=open(10020);A.equal(b.status(10020).readback,'rate-limited');
 A.equal(b.status(10020).lastOriginalStage,'completed');A.equal(b.status(10020).receipt,null);
 A.equal(b.start(10021).after,15020);
});
test('conflict disables auto reads, owner forensic obeys the same budget and needs fresh review',t=>{
 const {open}=sandbox(t),a=open();a.finish(a.start(0),5,complete());
 const verifier=scope.verifier;
 A.equal(a.review({verifier,...a.status(5).receipt}),'reviewed-in-fixture');
 a.finish(a.start(10005),10006,{kind:'observed',evidence:{first:root(scope,'failed')}});
 const b=open(10006);
 A.equal(b.start(20006).reason,'evidence-quarantined');
 A.equal(b.start(20006,{owner:scope.verifier,generation:1}).reason,'evidence-quarantined');
 A.equal(b.start(20006,{owner:scope.owner,generation:2}).reason,'evidence-quarantined');
 const owner={owner:scope.owner,generation:1};
 A.equal(b.finish(b.start(20006,owner),20008,complete()).observation,'quarantined-original-rematched');
 A.equal(b.status(20008).receipt,null);
 const observation=b.status(20008).quarantine.observation;
 A.equal(b.reconcile({...owner,observation},20008),'fixture-confirmed-recheck-required');
 A.equal(b.start(20009).reason,'original-backoff');
 b.finish(b.start(30008),30010,complete());
 A.equal(b.status(30010).manualReview,'pending');
});
test('failed evidence write rolls back the same transaction as lease completion',t=>{
 const {open,p}=sandbox(t),a=open(),other=new DatabaseSync(p);
 t.after(()=>other.close());
 const want=a.start(0);
 other.exec("CREATE TRIGGER force_fixture_failure BEFORE UPDATE OF stage ON pilot_original BEGIN SELECT RAISE(ABORT,'fixture-stop'); END;");
 A.throws(()=>a.finish(want,1,complete()),/fixture-stop/);
 A.equal(other.prepare('SELECT lease FROM originals').get().lease,100);
 A.equal(other.prepare('SELECT stage,current FROM pilot_original').get().stage,null);
 A.equal(a.status(2).readback,'reading');
 A.equal(a.start(2).reason,'read-in-flight');
 const b=open(100);other.exec("DROP TRIGGER force_fixture_failure");
 A.equal(b.finish(b.start(100),101,complete()).observation,'artifact-matched');
});
test('restart cannot move an original to a clean quota bucket or extend retention',t=>{
 const {open}=sandbox(t),a=open();a.start(0);
 A.throws(()=>open(2,{bucket:'fixture-bbb'}),/original-pin-conflict/);
 A.throws(()=>open(2,{expires:400000}),/original-pin-conflict/);
 A.equal(a.start(2).reason,'read-in-flight');
});
test('retention stops forensic path and delayed replies',t=>{
 const {open}=sandbox(t),a=open(0,{expires:20}),t0=a.start(1);
 A.equal(a.finish(t0,20,complete()).reason,'stale-read');
 A.equal(a.status(20).readback,'retention-ended');A.equal(a.start(20).reason,'expired');
 A.equal(a.status(20).externalDelivery,'not-sent');
});
test('confirmation at retention boundary does not remove quarantine',t=>{
 const {open}=sandbox(t),a=open(0,{expires:20100});a.finish(a.start(0),5,complete());
 a.finish(a.start(10005),10006,{kind:'observed',evidence:{first:root(scope,'failed')}});
 const owner={owner:scope.owner,generation:1};
 a.finish(a.start(20006,owner),20008,complete());
 const {observation}=a.status(20008).quarantine;
 A.equal(a.reconcile({...owner,observation},20100),false);
 A.equal(a.status(20100).quarantine.generation,1);
});
test('auth and other-quota deployment rows stay separate even under concurrent board use',t=>{
 const {open}=sandbox(t),a=open();
 const second={...scope,slot:'fixture-slot-two',challenge:'fixture-audit-two',turn:'fixture-turn-two',workspace:'fixture-ws-two'};
 const third={...scope,slot:'fixture-slot-three',challenge:'fixture-audit-three',turn:'fixture-turn-three'};
 const b=open(0,{scope:second}),c=open(0,{scope:third,bucket:'fixture-bbb'});
 a.finish(a.start(1),2,{kind:'auth-required'});
 A.equal(b.start(12).reason,'auth-required');
 A.equal(b.status(12).readback,'auth-required');
 A.equal(c.finish(c.start(12),13,complete(third)).observation,'artifact-matched');
});
