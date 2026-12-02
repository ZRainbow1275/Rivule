// Trusted, claim-specific provenance. Background citations are never counted.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9._-]{0,79}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const own=(o,k)=>{const p=Object.getOwnPropertyDescriptor(o??{},k);return p?.enumerable&&Object.hasOwn(p,'value')?p.value:undefined;};
const lex=(a,b)=>a<b?-1:a>b?1:0;
const plain=o=>o&&typeof o==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(o));
const dense=(a,cap)=>Array.isArray(a)&&a.length<=cap&&Object.keys(a).length===a.length&&Array.from(a,(_,i)=>own(a,String(i))).every(x=>x!==undefined);
export function compileFieldEvidence(doc){
 if(!plain(doc)||!dense(own(doc,'nodes'),64)||doc.nodes.length<1)return null;
 const nodes=new Map();
 for(const raw of doc.nodes){
  if(!plain(raw))return null;
  const [key,claim,locator,origin,value,artifact,refs]=['key','claim','locator','origin','value','artifact','refs'].map(k=>own(raw,k));
  if(!id(key)||nodes.has(key)||!id(claim)||!id(locator)||!(origin===null||sha(origin))||
   !(value===null||Number.isSafeInteger(value)&&value>=0)||!(artifact===null||sha(artifact))||!dense(refs,16))return null;
  const links=[];
  for(const ref of refs){
   if(!plain(ref))return null;
   const [to,role,field]=['to','role','claim'].map(k=>own(ref,k));
   if(!id(to)||!['supports','background'].includes(role)||!id(field)||links.some(x=>x[0]===to&&x[1]===role&&x[2]===field))return null;
   links.push([to,role,field]);
  }
  links.sort((a,b)=>lex(a.join(':'),b.join(':')));
  nodes.set(key,{key,claim,locator,origin,value,artifact,links});
 }
 if([...nodes.values()].some(n=>n.links.some(([to])=>!nodes.has(to))))return null;
 const canonical=[...nodes.values()].sort((a,b)=>lex(a.key,b.key));
 const digest=createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
 return {digest,trace({claim,key,artifact,value}){
  const start=nodes.get(key);
  if(!start||start.claim!==claim||start.artifact!==artifact||start.value!==value||start.origin!==null)return null;
  const visit=new Set(),cache=new Map();
  function find(n){
   if(visit.has(n.key)||n.claim!==claim)return null;
   if(cache.has(n.key))return cache.get(n.key);
   const links=n.links.filter(([,role,field])=>role==='supports'&&field===claim);
   if(n.origin!==null)return links.length?null:new Set([n.origin]);
   if(!links.length)return null;
   visit.add(n.key);
   const roots=new Set();
   for(const [to] of links){const found=find(nodes.get(to));if(!found)return null;for(const v of found)roots.add(v);}
   visit.delete(n.key);
   if(roots.size>16)return null;
   cache.set(n.key,roots);return roots;
  }
  const roots=find(start);
  return roots?.size?[...roots].sort():null;
 }};
}
