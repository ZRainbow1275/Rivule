import { DatabaseSync } from 'node:sqlite';

const resultKinds = new Set(['observed','temporary','rate-limited','auth-required','conflict']);
const valid = (v,min=0) => Number.isSafeInteger(v) && v>=min;
const exact = id => typeof id==='string' && /^[a-f0-9]{64}$/.test(id);
const no = (reason,more={}) => ({action:'none',reason,...more});

/** Offline admission gate. No transport, endpoint discovery, external callback or dispatch. */
export class ReadBudget {
  constructor(path,{leaseMs=15000,gapMs=1000,maxAttempts=8}={}) {
    if (!valid(leaseMs,1)||leaseMs>86400000||!valid(gapMs,1)||gapMs>86400000||!valid(maxAttempts,1)||maxAttempts>100) throw Error('invalid policy');
    this.leaseMs=leaseMs; this.gapMs=gapMs; this.maxAttempts=maxAttempts;
    this.db=new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=4000;
      CREATE TABLE IF NOT EXISTS clock(id INTEGER PRIMARY KEY CHECK(id=1), now INTEGER NOT NULL);
      INSERT OR IGNORE INTO clock VALUES(1,0);
      CREATE TABLE IF NOT EXISTS policy(id INTEGER PRIMARY KEY CHECK(id=1), lease INTEGER NOT NULL,
        gap INTEGER NOT NULL, attempts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS scopes(scope TEXT PRIMARY KEY, until INTEGER NOT NULL DEFAULT 0,
        next INTEGER NOT NULL DEFAULT 0, auth INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS originals(original TEXT PRIMARY KEY, scope TEXT NOT NULL, expires INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0,
        lease INTEGER NOT NULL DEFAULT 0);
    `);
    try { this.tx(()=>{
      this.db.prepare('INSERT OR IGNORE INTO policy VALUES(1,?,?,?)').run(leaseMs,gapMs,maxAttempts);
      const got=this.db.prepare('SELECT lease,gap,attempts FROM policy WHERE id=1').get();
      if(got.lease!==leaseMs||got.gap!==gapMs||got.attempts!==maxAttempts) throw Error('fixture policy mismatch');
    }); } catch(error) {this.db.close();throw error}
  }
  close(){this.db.close()}
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {const result=fn();this.db.exec('COMMIT');return result}
    catch (error) {this.db.exec('ROLLBACK');throw error}
  }
  time(now){
    if(!valid(now)||now>8e15) throw Error('invalid time');
    const last=this.db.prepare('SELECT now FROM clock WHERE id=1').get().now;
    if(now<last) return false;
    this.db.prepare('UPDATE clock SET now=? WHERE id=1').run(now); return true;
  }
  register({original,scope,expires},now) {
    if(!exact(original)||!exact(scope)||!valid(expires)||expires>8e15) throw Error('invalid fixture pin');
    return this.tx(()=>{
      if(!this.time(now)) return no('clock-regressed');
      const old=this.db.prepare('SELECT scope, expires FROM originals WHERE original=?').get(original);
      if(old) return no(old.scope===scope&&old.expires===expires?'already-registered':'original-pin-conflict');
      if(expires<=now) return no('expired');
      this.db.prepare('INSERT OR IGNORE INTO scopes(scope) VALUES(?)').run(scope);
      this.db.prepare('INSERT INTO originals(original,scope,expires) VALUES(?,?,?)').run(original,scope,expires);
      return {action:'registered'};
    });
  }
  begin(original,now) {
    return this.tx(()=>{
      if(!this.time(now)) return no('clock-regressed');
      const row=this.db.prepare(`SELECT o.*,s.until,s.auth,s.next AS scope_next FROM originals o
        JOIN scopes s USING(scope) WHERE o.original=?`).get(original);
      if(!row) return no('unknown-original');
      if(now>=row.expires) return no('expired');
      if(row.blocked) return no('evidence-conflict');
      if(row.auth) return no('auth-required');
      if(row.lease>now) return no('read-in-flight',{after:row.lease});
      if(row.attempts>=this.maxAttempts) return no('budget-exhausted');
      const after=Math.max(row.next,row.until,row.scope_next);
      if(now<after) return no(row.until===after?'scope-rate-limit':row.scope_next===after?'scope-gap':'original-backoff',{after});
      const inScope=this.db.prepare('SELECT MAX(lease) AS lease FROM originals WHERE scope=? AND lease>?').get(row.scope,now).lease;
      if(inScope) return no('scope-read-in-flight',{after:inScope});
      const token=row.attempts+1, leaseUntil=Math.min(row.expires,now+this.leaseMs);
      this.db.prepare('UPDATE originals SET attempts=?,lease=? WHERE original=?').run(token,leaseUntil,original);
      this.db.prepare('UPDATE scopes SET next=? WHERE scope=?').run(now+this.gapMs,row.scope);
      return {action:'read-original-fixture',token,leaseUntil};
    });
  }
  finish(original,token,result,now,{retryMs}={}) {
    if(!resultKinds.has(result)||!valid(token,1)||(retryMs!==undefined&&(!valid(retryMs)||retryMs>86400000))) throw Error('invalid observation');
    return this.tx(()=>{
      if(!this.time(now)) return no('clock-regressed');
      const row=this.db.prepare('SELECT * FROM originals WHERE original=?').get(original);
      if(!row||row.attempts!==token||row.lease<=now||row.expires<=now) return no('stale-read');
      const backoff=Math.min(300000,1000*2**Math.min(20,token-1));
      const step=result==='observed'?10000:backoff;
      this.db.prepare('UPDATE originals SET lease=0,next=?,blocked=? WHERE original=?')
        .run(now+step,Number(result==='conflict'),original);
      if(result==='rate-limited') this.db.prepare('UPDATE scopes SET until=MAX(until,?) WHERE scope=?')
        .run(now+Math.max(backoff,retryMs??0),row.scope);
      if(result==='auth-required') this.db.prepare('UPDATE scopes SET auth=1 WHERE scope=?').run(row.scope);
      return {action:'recorded',result};
    });
  }
}
