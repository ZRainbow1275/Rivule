import {createHash} from 'node:crypto';

const plain=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
function canonical(x,budget={left:4096},depth=0){
 if(--budget.left<0||depth>16)throw Error('descriptor bounds');
 if(x===null||typeof x==='boolean'||typeof x==='number'&&Number.isFinite(x))return JSON.stringify(x);
 if(typeof x==='string'&&x.length<=8192)return JSON.stringify(x);
 if(Array.isArray(x))return '['+x.map(y=>canonical(y,budget,depth+1)).join(',')+']';
 if(plain(x))return '{'+Object.keys(x).sort().map(k=>canonical(k,budget,depth+1)+':'+canonical(x[k],budget,depth+1)).join(',')+'}';
 throw Error('descriptor data not JSON');
}
export function descriptorDigest(x){
 if(!plain(x)||typeof x.name!=='string'||!plain(x.inputSchema))throw Error('bad tool descriptor');
 const s=canonical(x);
 if(Buffer.byteLength(s)>65536)throw Error('descriptor limit');
 return createHash('sha256').update(s).digest('hex');
}
const names=/^[a-zA-Z0-9_.-]{1,128}$/;
const cursor=x=>typeof x==='string'&&x.length>0&&x.length<=256;
const fixture=x=>typeof x==='string'&&/^fixture-[a-z0-9_-]{2,60}$/.test(x);
const ticks=x=>Number.isSafeInteger(x)&&x>=0;
function find(pages,name){
 if(!Array.isArray(pages)||pages.length<1||pages.length>8)return ['listing-incomplete'];
 const seen=new Set(),cursors=new Set();let next=null,picked;
 for(let i=0;i<pages.length;i++){
  const p=pages[i];
  if(!plain(p)||p.after!==next||!Array.isArray(p.tools)||p.tools.length>64)return ['listing-incomplete'];
  for(const d of p.tools){
   if(!plain(d)||typeof d.name!=='string'||!names.test(d.name)||seen.has(d.name))return ['listing-ambiguous'];
   seen.add(d.name);if(d.name===name)picked=d;
  }
  next=p.nextCursor??null;
  if(next===null&&i!==pages.length-1)return ['listing-incomplete'];
  if(next!==null&&(!cursor(next)||cursors.has(next)))return ['listing-incomplete'];
  if(next!==null)cursors.add(next);
 }
 return next!==null?['listing-incomplete']:picked?['listed',picked]:['tool-missing'];
}

// session & grant identities are assigned by the host, not read from the manifest.
export class FixtureDriftGate{
 #pin;#epoch=0;#current=null;#pending=null;#last=0;#tokens=new WeakMap();
 constructor(pin){
  if(pin?.kind!=='fixture-manual-review'||pin.effect!=='read-status'||!fixture(pin.binding)||!fixture(pin.grant)||
     typeof pin.name!=='string'||!names.test(pin.name)||typeof pin.digest!=='string'||!/^[a-f0-9]{64}$/.test(pin.digest)||
     !ticks(pin.maxAge)||pin.maxAge===0)throw Error('independent review pin required');
  this.#pin=Object.freeze({...pin});
 }
 #time(now){if(!ticks(now)||now<this.#last)throw Error('pass host monotonic ticks');this.#last=now}
 invalidate(){this.#epoch++;this.#current=null;this.#pending=null}
 beginList({binding,grant},now){
  this.#time(now);this.invalidate();
  if(binding!==this.#pin.binding||grant!==this.#pin.grant)return null;
  const ticket=Object.freeze({generation:this.#epoch});
  this.#pending=ticket;return ticket;
 }
 finishList(ticket,pages,now){
  this.#time(now);
  if(!ticket||ticket!==this.#pending)return 'stale-list';
  this.#pending=null;
  const [status,descriptor]=find(pages,this.#pin.name);
  if(status!=='listed')return status;
  let digest;
  try{digest=descriptorDigest(descriptor)}catch{return 'tool-unreviewed'}
  if(digest!==this.#pin.digest)return 'tool-unreviewed';
  this.#current={since:now};return 'read-schema-confirmed';
 }
 #fresh(now){return this.#current!==null&&now-this.#current.since<this.#pin.maxAge}
 plan(now){
  this.#time(now);
  if(!this.#fresh(now))return null;
  const token=Object.freeze({mode:'read-status',name:this.#pin.name});
  this.#tokens.set(token,{epoch:this.#epoch,stage:'planned'});return token;
 }
 authorizeOnce(token,now){
  this.#time(now);
  const q=this.#tokens.get(token);
  if(!q||q.epoch!==this.#epoch||q.stage!=='planned'||!this.#fresh(now))return false;
  q.stage='reading';return true;
 }
 useResponse(token,now){
  this.#time(now);
  const q=this.#tokens.get(token);
  if(!q||q.epoch!==this.#epoch||q.stage!=='reading'||!this.#fresh(now))return false;
  this.#tokens.delete(token);return true;
 }
}
