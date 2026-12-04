import {projectWorkspaceLineage} from './workspace-lineage.mjs';

const own=(o,k)=>o&&typeof o==='object'?Object.getOwnPropertyDescriptor(o,k)?.value:undefined;
const capture=(x,keys)=>Object.fromEntries(keys.map(k=>[k,own(x,k)]));
const exactChannel=['lane','owner','work','epoch','region','scope','grant','channel','room'];
const region=new Map([['domestic','fixture-domestic'],['intl','fixture-intl']]);

// A local, synchronous projection on the original board's one-statement read.
// Both the destination and the independent workspace observation must match.
// This takes no write capability and never translates lineage into job status.
export function viewBoardWithWorkspace(fence,requests,now,evidence={}){
 if(!Array.isArray(requests)||requests.length>32)return {status:'invalid_batch'};
 const args=Array.from({length:requests.length},(_,i)=>capture(own(requests,i),[...exactChannel,'project']));
 const board=fence.viewBoard(args,now);
 if(board.status!=='snapshot')return board;
 const bindings=own(evidence,'bindings');
 const observations=own(evidence,'observations');
 const checkpointReads=own(evidence,'checkpoints')??[];
 return {status:'snapshot',cards:board.cards.map((card,i)=>{
  if(card.status==='not_authorized'||card.status==='source_authorization_required')return card;
  const row=args[i], place=region.get(row.region);
  if(!place||!Array.isArray(bindings)||bindings.length>32)return card;
  const exact=Array.from({length:bindings.length},(_,j)=>capture(own(bindings,j),[...exactChannel,'project','session']))
   .filter(x=>exactChannel.every(k=>x[k]===row[k])&&x.project===row.project);
  if(!exact.length)return card;
  const map=(x)=>({project:x.project,region:place,seat:x.owner,work:x.work,scope:x.scope,grant:x.grant,session:x.session});
  const label=projectWorkspaceLineage(map(row),exact.map(map),observations,checkpointReads);
  return label.status==='not_authorized'?card:{...card,workspaceLineage:label};
 })};
}
