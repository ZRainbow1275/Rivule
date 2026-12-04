// Readback-to-room adapter. Local fixtures only; no router, sender, or provider transport.
import {createHash} from 'node:crypto';
import {createNativeReadbackLab} from '../adapter/dsh-native-readback-lab.mjs';
import {openRetainedTaskFixture} from '../adapter/openclaw-retained-task-fixture.mjs';
const own=(v,k)=>v&&typeof v==='object'?Object.getOwnPropertyDescriptor(v,k)?.value:undefined;
const dsh=new Map([['RUNNING','running_record_only'],['WAITING_HUMAN','provider_waits_for_input'],
 ['COMPLETED','provider_done_review_required'],['FAILED','provider_failed'],['CANCELED','provider_cancelled'],['REJECTED','provider_failed']]);
const a2a=new Map([['queued','queued'],['running_record_only','running_record_only'],
 ['provider_done_review_required','provider_done_review_required'],['provider_failed','provider_failed'],
 ['provider_rejected','provider_failed'],['provider_cancelled','provider_cancelled']]);
const tag=x=>typeof x==='string'&&/^fixture-[a-z0-9-]{1,38}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>0;
const targetFields=['lane','owner','work','epoch','region','scope','grant','channel','room'];
const providerFields={dsh:['node','peer','delegation','route','region','epoch'],openclaw:['instance','peer','task','context','region','epoch']};
const freeze=(k,v)=>Object.freeze(Object.fromEntries(k.map(n=>[n,own(v,n)])));
export function openProviderStageProjection(fence,targetArgs,kind,bindingArgs,initialReadSequence=0,durable=false){
 if(!Object.hasOwn(providerFields,kind)||!Number.isSafeInteger(initialReadSequence)||initialReadSequence<0)throw TypeError('invalid read sequence');
 const target=freeze(targetFields,targetArgs),binding=freeze(providerFields[kind],bindingArgs);
 if(!['lane','owner','work','scope','room'].every(k=>tag(target[k]))||!nat(target.epoch)||!nat(target.grant)||
    !['domestic','intl'].includes(target.region)||binding.region!==(kind==='openclaw'?'fixture-'+target.region:target.region)||binding.epoch!==target.epoch||!['qq','discord'].includes(target.channel))
  throw TypeError('separate same-region fixture authorization required');
 const adapter=kind==='dsh'?createNativeReadbackLab(binding):openRetainedTaskFixture(binding,{observeOnly:durable});
 // Fixed order from providerFields binds kind, source, task and context without
 // persisting the raw native reference in the room outbox.
 const pin=createHash('sha256').update(JSON.stringify([kind,...providerFields[kind].map(k=>binding[k])])).digest('hex');
 let seq=initialReadSequence,latest=null;
 function issue(at){
  const receipt=durable?fence.reserveRead(target,at,pin):null;
  if(durable&&!receipt)return null;
  const n=receipt?.revision??seq+1;if(!nat(n))throw RangeError('read sequence exhausted');
  seq=n;latest=Object.freeze({readSequence:seq,receipt});
  const native=kind==='openclaw'?adapter.issue():null;
  return Object.freeze({local:latest,native});
 }
 function accept(wrapper,e,at){
  if(!latest||own(wrapper,'local')!==latest)return 'older_poll';
  const {readSequence:n,receipt}=latest;latest=null;
  const project=(prior=null,priorTerminal=null)=>{
  const t=own(e,'transport');
  let stage=null;
  if(receipt&&kind==='dsh'&&(t===401||t===403))return {stage:null,authorizationRequired:true};
  if(kind==='dsh'&&t===200){
   const native=own(e,'body');
   // Rehydrate the exact original's three safe ordering fields inside the
   // winning SQLite transaction. A prior process's rejected reply cannot
   // mutate this decoder, nor can a new replica forget the native revision.
   const local=receipt?createNativeReadbackLab(binding):adapter;
   if(receipt&&prior)local.observe(1,binding.node,{found:true,direction:'OUTGOING',peerNodeId:binding.peer,
    delegationId:binding.delegation,deliveryStatus:prior.delivery,status:prior.execution,revision:prior.revision});
   const out=local.observe(receipt?2:n,own(e,'provenNode'),native);
   if(out.connection==='current'){
    if(out.delivery==='DELIVERY_EXPIRED'&&out.execution==='FAILED')stage='provider_failed';
    else if(out.execution==='QUEUED')stage=out.delivery==='STORED_BY_RELAY'?'relay_stored':out.delivery==='RECEIVED_BY_NODE'?'receiver_received':'queued';
    else if(out.delivery==='RECEIVED_BY_NODE')stage=dsh.get(out.execution)??null;
    // Only a receiver-confirmed FAILED record can carry a specific cause.
    const revision=own(native,'revision');
    let interrupted=false;
    if(receipt&&out.delivery==='RECEIVED_BY_NODE'&&out.execution==='FAILED'){
     const code=own(native,'errorCode');
     if(prior?.interrupted===true){
      if(code!==undefined&&code!==null&&code!=='EXECUTION_INTERRUPTED')return null;
      interrupted=true; // omission is not a new reason
     }else if(priorTerminal===null&&code==='EXECUTION_INTERRUPTED')interrupted=true;
     if(interrupted)stage='provider_interrupted';
    }
    if(receipt)return {stage,dsh:{delivery:out.delivery,execution:out.execution,revision,...(interrupted?{interrupted:true}:{})}};
   }
  }else if(kind==='openclaw'){
   const out=adapter.accept(own(wrapper,'native'),own(e,'binding'),own(e,'body'),t);
   if(receipt&&out.connection==='authorization_required'&&(t===401||t===403))return {stage:null,authorizationRequired:true};
   if(out.connection==='original_task_read'){
    stage=a2a.get(out.lastProviderState)??null;
    if(receipt&&stage!==null)return {stage,a2a:out.lastProviderState};
   }
  }
  return stage;
  };
  if(receipt)return fence.settleRead(target,receipt,at,project,pin);
  const stage=project();
  return fence.observe({...target,revision:n,seen:at,
   proof:stage===null?'own_source_unavailable':'own_source_read',stage},at);
 }
 return Object.freeze({issue,accept});
}

// The composed read path should use durable reservation; the preceding
// in-memory sequence remains for the original standalone observer tests.
export function openDurableProviderStageProjection(fence,target,kind,binding){
 return openProviderStageProjection(fence,target,kind,binding,0,true);
}
