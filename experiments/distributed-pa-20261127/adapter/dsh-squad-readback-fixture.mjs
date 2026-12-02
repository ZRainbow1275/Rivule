// Only normalized, synthetic metadata from the sending DSH node's own view.
// Not a Relay client, not a signature verifier, not an exported DSH API.
const phases=new Map([
 ['QUEUED_LOCAL','awaiting_transport'],['WAITING_FOR_PEER','awaiting_transport'],
 ['STORED_BY_RELAY','relay_has_envelope'],['RECEIVED_BY_NODE','peer_has_envelope'],
 ['DELIVERY_EXPIRED','delivery_expired'],
]);
const id=v=>typeof v==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,39}$/.test(v);
const exact=(v,ks)=>{
 if(!v||![null,Object.prototype].includes(Object.getPrototypeOf(v))||Reflect.ownKeys(v).length!==ks.length)return null;
 const f={};for(const k of ks){
  const d=Object.getOwnPropertyDescriptor(v,k);
  if(!d?.enumerable||!Object.hasOwn(d,'value'))return null;f[k]=d.value;
 }return f;
};
const identity=['delegation','route','sendingNode','recipientNode','organization'];
const view=state=>Object.freeze({state});
export function projectSquad(expected,raw){
 const a=exact(expected,identity),r=exact(raw,[...identity,'source','delivery','execution','result']);
 if(!a||!r||!['RELAY','DIRECT'].includes(a.route)||!identity.filter(k=>k!=='route').every(k=>id(a[k]))||
    !identity.every(k=>r[k]===a[k])||r.source!=='fixture-outbound-node')return view('readback_unavailable');
 const base=phases.get(r.delivery);
 if(!base||(a.route==='DIRECT'&&r.delivery==='STORED_BY_RELAY'))return view('readback_unavailable');
 if(r.delivery!=='RECEIVED_BY_NODE'){
  return r.execution===null&&r.result===null?view(base):view('readback_unavailable');
 }
 if(r.execution==='COMPLETED'&&r.result==='verified_result_metadata')return view('provider_done_review_required');
 if(r.result!==null)return view('readback_unavailable');
 if(r.execution==='WAITING_HUMAN')return view('provider_waits_for_input');
 if(['FAILED','REJECTED','CANCELED'].includes(r.execution))return view('provider_'+({FAILED:'failed',REJECTED:'rejected',CANCELED:'cancelled'}[r.execution]));
 if(['TRIAGING','RUNNING'].includes(r.execution))return view('running');
 return ['COMPLETED',null].includes(r.execution)?view(base):view('readback_unavailable');
}
