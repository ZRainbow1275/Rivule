// Offline helper. Host supplies isolated bundle bytes and its own trusted policy
// records. This module neither opens paths nor interprets frontmatter or scripts.
import {createHash} from 'node:crypto';
const d=x=>createHash('sha256').update(x).digest('hex');
const sha=/^[a-f0-9]{64}$/;
const id=/^[A-Za-z0-9_-]{1,80}$/;
const skill=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const scopes=['workspace','slot','executor','installation','epoch'];
const pathSegment=/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}$/;
const device=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const identity=x=>typeof x==='string'&&id.test(x);
function acceptPath(p) {
 return typeof p==='string'&&p.length<=256&&p.split('/').every(s=>pathSegment.test(s)&&!s.endsWith('.')&&!device.test(s));
}
export function packageSnapshot({name,version,files}={}) {
 if(typeof name!=='string'||name.length>64||!skill.test(name)||!identity(version)||
   !Array.isArray(files)||files.length<1||files.length>64) throw Error('invalid bundle');
 let size=0;const seen=new Set(),dirs=new Map(),entries=[];
 for(const f of files){
  if(!f||!acceptPath(f.path)||f.kind!=='regular'||!(f.bytes instanceof Uint8Array))throw Error('invalid file');
  const key=f.path.toLowerCase(),pieces=f.path.split('/');
  if(seen.has(key)||dirs.has(key))throw Error('duplicate path');
  while(pieces.length>1){pieces.pop();const dir=pieces.join('/'),alias=dir.toLowerCase();
   if(seen.has(alias)||dirs.has(alias)&&dirs.get(alias)!==dir)throw Error('path collision');dirs.set(alias,dir);}
  size+=f.bytes.byteLength;
  if(size>1_048_576)throw Error('bundle too big');
  seen.add(key);entries.push(Object.freeze([f.path,f.bytes.byteLength,d(f.bytes)]));
 }
 if(!entries.some(([p,,])=>p==='SKILL.md'))throw Error('missing entry point');
 entries.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 return Object.freeze({name,version,entries:Object.freeze(entries),
  digest:d(JSON.stringify(['rivule-skill-bundle-v1',name,version,entries]))});
}
function scopeOK(row) {
 return !!row&&scopes.every(k=>identity(row[k]));
}
const reply=state=>Object.freeze({state});
export function preflightLocalSkill({request,installation,review,activeGrant,now}={}) {
 if(!scopeOK(request)||!scopeOK(installation)||!scopes.every(k=>request[k]===installation[k])||
   installation.mode!=='offline-fixture'||installation.active!==true)return reply('blocked_installation');
 if(!scopeOK(review)||!scopes.every(k=>review[k]===installation[k])||review.active!==true||
   typeof installation.bundleDigest!=='string'||!sha.test(installation.bundleDigest)||
   review.bundleDigest!==installation.bundleDigest||request.bundleDigest!==installation.bundleDigest||
   review.toolPin!==request.toolPin||typeof review.toolPin!=='string'||!sha.test(review.toolPin))
   return reply('needs_bundle_review');
 const g=activeGrant;
 if(!scopeOK(g)||!scopes.every(k=>g[k]===installation[k])||g.active!==true||
   g.bundleDigest!==installation.bundleDigest||g.toolPin!==review.toolPin||
   typeof request.operationPin!=='string'||!sha.test(request.operationPin)||
   g.operationPin!==request.operationPin||!identity(g.grantId)||
   ![now,g.issuedAt,g.expiresAt].every(x=>Number.isSafeInteger(x)&&x>=0)||
   now<g.issuedAt||now>=g.expiresAt||g.expiresAt-g.issuedAt>60_000)return reply('needs_action_approval');
 // Only pass this pin to the existing transactional single-use host. It does
 // not reserve the grant, start a script, consume an approval, or mint a token.
 return Object.freeze({state:'ready_for_host_check',grantId:g.grantId,
   pins:Object.freeze({bundle:installation.bundleDigest,tool:review.toolPin,operation:g.operationPin})});
}
