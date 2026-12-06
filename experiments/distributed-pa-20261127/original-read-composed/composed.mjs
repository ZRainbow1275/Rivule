import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ReadBudget} from './read-budget.mjs';
import {PilotOriginalEvidence} from './adapter/pilot-original-evidence.mjs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const knownResult=new Set(['observed','temporary','rate-limited','auth-required']);
const fixture=v=>typeof v==='string'&&/^fixture-[A-Za-z0-9_-]{2,64}$/.test(v);
const hold=reason=>({action:'none',reason});

export class ComposedFixture {
  #db; #budget; #evidence; #quota; #original; #owner; #tickets=new WeakMap();
  constructor(path,{scope,bucket,expires,policy},now){
    if(!fixture(bucket))throw Error('synthetic quota bucket required');
    this.#db=new DatabaseSync(path);
    try {
      this.#budget=new ReadBudget(this.#db,policy);
      this.#quota=hash([scope.provider,scope.region,bucket]);
      this.#owner=scope.owner;
      this.#original=hash([scope.provider,scope.region,scope.workspace,scope.session,scope.turn]);
      this.#db.exec('BEGIN IMMEDIATE');
      try {
        this.#evidence=new PilotOriginalEvidence(this.#db,scope);
        const reg=this.#budget.register({original:this.#original,scope:this.#quota,expires},now);
        if(reg.action!=='registered'&&reg.reason!=='already-registered')throw Error(reg.reason);
        this.#db.exec('COMMIT');
      }catch(e){this.#db.exec('ROLLBACK');throw e;}
    }catch(e){this.#db.close();throw e;}
  }
  close(){this.#db.close()}
  #tx(f){
    this.#db.exec('BEGIN IMMEDIATE');
    try{const v=f();this.#db.exec('COMMIT');return v}
    catch(e){this.#db.exec('ROLLBACK');throw e;}
  }
  start(now,forensic){
    const pair=this.#tx(()=>{
      const {quarantine}=this.#evidence.status();
      if(quarantine&&(!forensic||forensic.owner!==this.#owner||forensic.generation!==quarantine.generation))
        return {result:hold('evidence-quarantined')};
      if(!quarantine&&forensic)return {result:hold('no-active-quarantine')};
      const result=this.#budget.begin(this.#original,now);
      if(result.action!=='read-original-fixture')return {result};
      return {result,witness:this.#evidence.plan()};
    });
    if(!pair.witness)return pair.result;
    const {leaseUntil,token}=pair.result;
    const ticket=Object.freeze({action:pair.result.action,leaseUntil});
    this.#tickets.set(ticket,{token,witness:pair.witness}); return ticket;
  }
  finish(ticket,now,{kind,evidence,retryMs}={}){
    if(!knownResult.has(kind))throw Error('unknown fixture outcome');
    const pair=this.#tickets.get(ticket);
    if(!pair)return hold('invalid-ticket');
    const result=this.#tx(()=>{
      const budget=this.#budget.finish(this.#original,pair.token,kind,now,{retryMs});
      if(budget.action!=='recorded')return budget;
      const observation=this.#evidence.ingest(pair.witness,kind==='observed'?evidence:null);
      if(observation==='stale-observation'||observation==='invalid-observation')throw Error('divergent local sequence');
      return {action:'recorded',observation};
    });
    if(result.reason!=='clock-regressed')this.#tickets.delete(ticket);
    return result;
  }
  status(now){
    if(!Number.isSafeInteger(now)||now<0)throw Error('invalid fixture clock');
    this.#db.exec('BEGIN');
    try {
      const e=this.#evidence.status();
      const row=this.#db.prepare(`SELECT o.lease,o.expires,s.auth,s.until,c.now
        FROM originals o JOIN scopes s USING(scope) CROSS JOIN clock c
        WHERE o.original=? AND c.id=1`).get(this.#original);
      const last=Math.max(now,row.now);
      const readback=now<row.now?'clock-regressed':last>=row.expires?'retention-ended':
        row.auth?'auth-required':last<row.until?'rate-limited':
        e.observation==='checking'?(last<row.lease?'reading':'read-expired'):
        e.quarantine?'quarantined':'idle';
      this.#db.exec('COMMIT');return Object.freeze({...e,readback});
    } catch(e){this.#db.exec('ROLLBACK');throw e}
  }
  review(witness){return this.#evidence.review(witness)}
  reconcile(witness,now){
    return this.#tx(()=>{
      const row=this.#db.prepare(`SELECT o.expires,c.now FROM originals o CROSS JOIN clock c
        WHERE o.original=? AND c.id=1`).get(this.#original);
      if(!Number.isSafeInteger(now)||now<row.now||now>=row.expires)return false;
      this.#db.prepare('UPDATE clock SET now=? WHERE id=1').run(now);
      return this.#evidence.resolveFixtureQuarantine(witness);
    });
  }
}
