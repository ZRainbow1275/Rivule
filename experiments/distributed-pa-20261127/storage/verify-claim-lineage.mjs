// Host-registered Ed25519 assertions, over public identifiers and content hashes.
// This module does not fetch, issue credentials, or trust worker-supplied identity.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {compileFieldEvidence} from './field-claim-evidence.mjs';
const str=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9._-]{0,79}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const keys=['owner','epoch','claim','policy','unit','value','artifact','basis','source','worker','seat','receipt'];
const head=['purpose','issuer','revision','principal','roots','scope','pair'];
const prop=(o,k)=>{const p=Object.getOwnPropertyDescriptor(o??{},k);return p?.enumerable&&Object.hasOwn(p,'value')?p.value:undefined;};
const plain=o=>o&&typeof o==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(o));
const v=Object.values;
export function lineageEnvelope(item,pin){
 if(!plain(item)||!plain(pin))return null;
 const body=Object.fromEntries([...head,...keys].map(k=>[k,prop(item,k)]));
 if(!['rivule-claim-origin-v1','rivule-claim-origin-v2'].includes(body.purpose)||![body.issuer,body.principal,body.scope,body.owner,body.claim,body.unit,body.source,body.worker,body.seat,body.receipt].every(str)||
   ![body.epoch,body.revision].every(n=>Number.isSafeInteger(n)&&n>0)||!Number.isSafeInteger(body.value)||body.value<0||
   ![body.policy,body.artifact,body.basis].every(sha)||!Array.isArray(body.roots)||body.roots.length<1||body.roots.length>16||
   body.roots.length!==Object.keys(body.roots).length)return null;
 const roots=[];
 for(let i=0;i<body.roots.length;i++){const root=prop(body.roots,String(i));if(!sha(root)||(i&&roots.at(-1)>=root))return null;roots.push(root);}
 body.roots=roots;
 if(body.pair!==null){
  if(!Array.isArray(body.pair)||body.pair.length!==2||Object.keys(body.pair).length!==2)return null;
  const a=prop(body.pair,'0'),b=prop(body.pair,'1');
  if(!sha(a)||!sha(b)||a>=b)return null;
  body.pair=[a,b];
 }
 for(const k of ['scope','owner','epoch','claim','policy'])if(prop(pin,k)!==body[k])return null;
 if(body.purpose==='rivule-claim-origin-v2'){
  const graph=prop(item,'graph'),fieldEntry=prop(item,'fieldEntry');
  if(!sha(graph)||!str(fieldEntry))return null;
  return JSON.stringify([...v(body),graph,fieldEntry]);
 }
 return JSON.stringify(v(body));
}
export function buildClaimLineageVerifier(entries,{requireFieldGraph=false}={}){
 if(!Array.isArray(entries)||entries.length<1||entries.length>64)throw new TypeError('review issuers required');
 const issuers=new Map();
 for(const r of entries){
  if(!plain(r)||!str(r.issuer)||issuers.has(r.issuer)||!Number.isSafeInteger(r.revision)||r.revision<1)
   throw new TypeError('invalid review issuer');
  const key=createPublicKey(r.publicKey);
  if(key.asymmetricKeyType!=='ed25519')throw new TypeError('invalid review key');
  issuers.set(r.issuer,{key,revision:r.revision});
 }
 function proof(item,pin,graph){
  const packet=prop(item,'lineage');
  if(!plain(packet)||requireFieldGraph&&prop(packet,'purpose')!=='rivule-claim-origin-v2')return null;
  const signed=lineageEnvelope(packet,pin),signature=prop(packet,'signature');
  const issuer=issuers.get(prop(packet,'issuer'));
  if(!signed||!issuer||prop(packet,'revision')!==issuer.revision||typeof signature!=='string'||
    !/^[A-Za-z0-9_-]{86}$/.test(signature)||keys.some(k=>prop(packet,k)!==prop(item,k)))return null;
  const bytes=Buffer.from(signature,'base64url');
  if(bytes.length!==64||bytes.toString('base64url')!==signature||!verify(null,Buffer.from(signed),issuer.key,bytes))return null;
  const decoded=JSON.parse(signed),pair=prop(item,'pair')??null;
  if(JSON.stringify(decoded[6])!==JSON.stringify(pair))return null;
  if(decoded[0]==='rivule-claim-origin-v2'){
   if(!graph||graph.digest!==prop(packet,'graph'))return null;
   const roots=graph.trace({claim:packet.claim,key:packet.fieldEntry,artifact:packet.artifact,value:packet.value});
   if(!roots||JSON.stringify(roots)!==JSON.stringify(decoded[4]))return null;
  }
  return {principal:decoded[3],roots:decoded[4],digest:createHash('sha256').update(signed).digest('hex')};
 }
 return (pin,items,document)=>{
  if(!Array.isArray(items)||![2,3].includes(items.length))return null;
  const graph=document===undefined?null:compileFieldEvidence(document);
  if(requireFieldGraph&&!graph)return null;
  const found=items.map(item=>proof(item,pin,graph));
  if(found.some(x=>!x))return null;
  const actors=new Set(),roots=new Set();
  for(const e of found){
   if(actors.has(e.principal)||e.roots.some(x=>roots.has(x)))return null;
   actors.add(e.principal);
   for(const x of e.roots)roots.add(x);
  }
  return found.map(x=>x.digest).sort();
 };
}
