// Synthetic, offline and read-only. Workspace lineage describes file
// provenance; it never authorizes a sibling, sends work, or changes receipts.
const own=(o,k)=>o&&typeof o==='object'?Object.getOwnPropertyDescriptor(o,k)?.value:undefined;
const keys=['project','seat','scope','grant','work','region'];
const token=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,38}$/.test(x);
const complete=k=>keys.every(n=>n==='grant'?Number.isSafeInteger(k[n])&&k[n]>0:token(k[n]));
const copy=(x,fields)=>Object.fromEntries(fields.map(f=>[f,own(x,f)]));
const same=(a,b,fields=keys)=>fields.every(k=>a[k]===b[k]);
const hidden=()=>({status:'not_authorized'});
const held=()=>({status:'lineage_unconfirmed'});

export function projectWorkspaceLineage(target,trustedBindings,observations,checkpointReads=[]){
 if([trustedBindings,observations,checkpointReads].some(x=>!Array.isArray(x)||x.length>32))
  return held();
 const query=copy(target,keys);
 if(!complete(query))return hidden();
 const bindings=new Map();
 let authorized=0, bound=null;
 for(let i=0;i<trustedBindings.length;i++){
  const row=copy(own(trustedBindings,i),[...keys,'session']);
  if(same(query,row)){authorized++;bound=row;}
  if(!complete(row)||!token(row.session))continue;
  if(row.project!==query.project||row.region!==query.region)continue;
  if(bindings.has(row.session))bindings.set(row.session,null);
  else bindings.set(row.session,row);
 }
 if(authorized!==1||!bindings.get(bound.session))return hidden();
 const seen=new Map();
 for(let i=0;i<observations.length;i++){
  const raw=copy(own(observations,i),['project','region','session','workspace','kind','parent','checkpoint','checkpointWorkspace','verified']);
  if(raw.project!==query.project||raw.region!==query.region||!token(raw.session))continue;
  if(seen.has(raw.session)){seen.set(raw.session,null);continue;}
  seen.set(raw.session,raw.verified===true&&token(raw.workspace)?raw:null);
 }
 const saved=new Map();
 for(let i=0;i<checkpointReads.length;i++){
  const r=copy(own(checkpointReads,i),['project','region','checkpoint','workspace','state']);
  if(r.project!==query.project||r.region!==query.region||!token(r.checkpoint))continue;
  if(saved.has(r.checkpoint))saved.set(r.checkpoint,null);
  else saved.set(r.checkpoint,r.state==='saved'&&token(r.workspace)?r:null);
 }
 const row=seen.get(bound.session);
 if(!row)return held();
 const proof=(start,path=new Set())=>{
  if(!start||path.has(start.session))return false;
  if(start.kind==='root')return start.parent===undefined&&start.checkpoint===undefined&&start.checkpointWorkspace===undefined;
  if(!token(start.parent))return false;
  const parent=seen.get(start.parent);
  if(!parent)return false;
  if(start.kind==='shared'){
   if(start.workspace!==parent.workspace||start.checkpoint!==undefined||start.checkpointWorkspace!==undefined)return false;
  }else if(start.kind==='fork'){
   if(start.workspace===parent.workspace||!token(start.checkpoint)||start.checkpointWorkspace!==parent.workspace||saved.get(start.checkpoint)?.workspace!==parent.workspace)return false;
  }else return false;
  return proof(parent,new Set([...path,start.session]));
 };
 if(!proof(row))return held();
 // No file path, IDs, or upstream execution claim cross into the work board.
 if(row.kind==='root')return {status:'verified',relation:'project_workspace'};
 if(row.kind==='shared')return {status:'verified',relation:'shared_workspace'};
 return {status:'verified',relation:'from_checkpoint'};
}
