import {viewBoardWithWorkspace} from './board-workspace-readback.mjs';
const own=(o,k)=>o&&typeof o==='object'?Object.getOwnPropertyDescriptor(o,k)?.value:undefined;
const take=(o,ks)=>Object.fromEntries(ks.map(k=>[k,own(o,k)]));
const rowKeys=['lane','owner','work','epoch','region','scope','grant','channel','room','project'];
const pinKeys=[...rowKeys,'session','workspace','outputRevision','checkpoint','digest'];
const validToken=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,38}$/.test(x);
const okInt=x=>Number.isSafeInteger(x)&&x>0;
const validDigest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const fresh=(x,now)=>Number.isSafeInteger(x)&&x>=0&&x<=now&&now-x<=120;
const every=(a,b,keys)=>keys.every(k=>a[k]===b[k]);
const bounded=x=>Array.isArray(x)&&x.length<=32;
const rows=(x,keys)=>Array.from({length:x.length},(_,i)=>take(own(x,i),keys));
const pending=()=>({status:'artifact_unconfirmed'});

// The provider row, workspace lineage, and notification receipt already have
// independent meanings. A byte witness can add a fourth label, never change
// the other three or authorize reading another room.
function artifactLabel(card,target,now,extra){
 if(card.status==='not_authorized'||card.status==='source_authorization_required'||card.workspaceLineage?.status!=='verified')return null;
 const manifests=own(extra,'manifests'),reads=own(extra,'artifactReads');
 if(!bounded(manifests))return null;
 const pin=rows(manifests,pinKeys).filter(x=>every(x,target,rowKeys));
 if(pin.length===0)return null;
 if(pin.length!==1)return pending();
 const bound=pin[0];
 if(!okInt(bound.outputRevision)||!validDigest(bound.digest)||!['session','workspace','checkpoint'].every(k=>validToken(bound[k])))return pending();
 // Bind the artifact to the *current* validated workspace, not to the fork's
 // historical checkpoint or another shared session that can see those bytes.
 const bindings=own(extra,'bindings'),observations=own(extra,'observations');
 if(!bounded(bindings)||!bounded(observations))return pending();
 const session=rows(bindings,[...rowKeys,'session']).filter(x=>every(x,target,rowKeys));
 if(session.length!==1||session[0].session!==bound.session)return pending();
 const row=rows(observations,['project','region','session','workspace','verified']).filter(x=>
  x.project===bound.project&&x.region==='fixture-'+bound.region&&x.session===bound.session);
 if(row.length!==1||row[0].verified!==true||row[0].workspace!==bound.workspace)return pending();
 if(!bounded(reads))return pending();
 const exact=rows(reads,[...pinKeys,'state','seen','matchedBytes','checkpointCommitted'])
  .filter(x=>every(x,bound,pinKeys.filter(k=>k!=='digest')));
 if(exact.some(x=>x.state==='forbidden'))return null;
 if(exact.length!==1||!fresh(exact[0].seen,now))return pending();
 const proof=exact[0];
 if(proof.state!=='verified_bytes'||proof.matchedBytes!==true||proof.checkpointCommitted!==true||proof.digest!==bound.digest)return pending();
 return {status:'artifact_verified'};
}
export function viewBoardWithArtifact(fence,requests,now,evidence={}){
 if(!Array.isArray(requests)||requests.length>32)return {status:'invalid_batch'};
 const args=rows(requests,rowKeys);
 const original=viewBoardWithWorkspace(fence,args,now,evidence);
 if(original.status!=='snapshot')return original;
 return {status:'snapshot',cards:original.cards.map((card,i)=>{
  const label=artifactLabel(card,args[i],now,evidence);
  return label?{...card,artifact:label}:card;
 })};
}
