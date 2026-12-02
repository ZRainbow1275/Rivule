// Decision-only lab. No host transport, DSH installation, dispatch, or approval.
const deliveries=['QUEUED_LOCAL','WAITING_FOR_PEER','STORED_BY_RELAY','RECEIVED_BY_NODE','DELIVERY_EXPIRED'];
const order=new Map(deliveries.map((v,i)=>[v,i]));
const executions=new Set(['QUEUED','RUNNING','WAITING_HUMAN','COMPLETED','FAILED','CANCELED','REJECTED']);
const terminal=new Set(['COMPLETED','FAILED','CANCELED','REJECTED']);
const id=v=>typeof v==='string'&&/^fixture-[a-z0-9-]{1,44}$/.test(v);
const field=(obj,k)=>{const d=Object.getOwnPropertyDescriptor(obj,k);return d&&Object.hasOwn(d,'value')?d.value:undefined;};
export function createNativeReadbackLab(binding){
 const {node,peer,delegation,route}=binding;
 if(![node,peer,delegation].every(id)||!['RELAY','DIRECT'].includes(route)||node===peer)throw TypeError('synthetic binding required');
 let row=null,sequence=0;
 const board=connection=>Object.freeze({connection,delivery:row?.delivery??null,execution:row?.execution??null,
  decision:row?.execution==='COMPLETED'?'artifact_review_pending':row?.execution==='WAITING_HUMAN'?'receiver_decides':null});
 return Object.freeze({
  observe(seq,provenNode,raw){
   // seq is order of local read requests; DSH revision orders execution,
   // not delivery. Never use updatedAt as an independent ordering token.
   if(!Number.isSafeInteger(seq)||seq<=sequence)return board('older_poll');
   sequence=seq;
   if(provenNode!==node||!raw||typeof raw!=='object'||Array.isArray(raw))return board('unavailable');
   if(field(raw,'found')!==true||field(raw,'direction')!=='OUTGOING'||field(raw,'peerNodeId')!==peer||field(raw,'delegationId')!==delegation)
    return board('unavailable');
   const delivery=field(raw,'deliveryStatus'),execution=field(raw,'status'),revision=field(raw,'revision');
   if(!order.has(delivery)||!executions.has(execution)||!Number.isSafeInteger(revision)||revision<0||
     (route==='DIRECT'&&delivery==='STORED_BY_RELAY')||(delivery==='DELIVERY_EXPIRED'&&execution!=='FAILED'))
    return board('unavailable');
   if(row){
    if(revision<row.revision||order.get(delivery)<order.get(row.delivery)||
      (delivery==='DELIVERY_EXPIRED'&&row.delivery==='RECEIVED_BY_NODE')||
      (execution!==row.execution&&(revision===row.revision||terminal.has(row.execution)||row.execution!=='QUEUED'&&execution==='QUEUED')))
     return board('conflict');
   }
   row={delivery,execution,revision};
   return board('current');
  }
 });
}
