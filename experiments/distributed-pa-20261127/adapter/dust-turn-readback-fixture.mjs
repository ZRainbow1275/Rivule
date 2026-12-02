/* Offline readback reducer. Input is a synthetic host's metadata projection,
 * not a remote object. No API, SDK, transport, result content, or dispatch. */
const scope=['seat','workspace','region','task','attempt','epoch','agent'];
const fields=[...scope,'conversation','userMessage'];
const receiptFields=[...fields,'source','kind','observedAt'];
const stream=new Set(['agent_action_success','generation_tokens','agent_message_success','agent_error','user_message_error']);
const history=new Set(['answer_observed','error_observed','not_found','running']);
const alias=v=>typeof v==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,33}$/.test(v);
const tick=v=>Number.isSafeInteger(v)&&v>=0;
const exact=(v,keys)=>{
 if(!v||![null,Object.prototype].includes(Object.getPrototypeOf(v))||Reflect.ownKeys(v).length!==keys.length)return null;
 const out={};
 for(const k of keys){
  const p=Object.getOwnPropertyDescriptor(v,k);
  if(!p?.enumerable||!Object.hasOwn(p,'value'))return null;
  out[k]=p.value;
 }
 return out;
};
const view=(state,readback='manual')=>Object.freeze({state,readback});
const silent=()=>view('disabled','none');
export function createDustTurnReadbackFixture({enabled=false,clock}={}){
 if(enabled!==true)return Object.freeze({project:silent});
 if(typeof clock!=='function')throw TypeError('fixture clock required');
 return Object.freeze({project(raw,observations=[]){
  const a=exact(raw,fields);
  if(!a||!scope.every(k=>k==='epoch'?tick(a[k]):alias(a[k]))||
    !['fixture-cn','fixture-intl'].includes(a.region))return view('unbound','none');
  if(a.conversation===null&&a.userMessage===null)return view('post_uncertain');
  if(!alias(a.conversation)||!alias(a.userMessage))return view('insufficient_locator');
  const waiting=view('posted_waiting','same_message_only');
  const now=clock();
  if(!tick(now)||!Array.isArray(observations)||observations.length>32)return view('observation_invalid','none');
  const usable=[];
  for(const raw of observations){
   const r=exact(raw,receiptFields);
   if(!r||!fields.every(k=>r[k]===a[k])||!tick(r.observedAt)||r.observedAt>now||now-r.observedAt>120000)continue;
   if(r.source==='stream'&&stream.has(r.kind)||r.source==='history'&&history.has(r.kind))usable.push(r);
  }
  const answers=usable.filter(r=>['agent_message_success','answer_observed'].includes(r.kind));
  const errors=usable.filter(r=>['agent_error','user_message_error','error_observed'].includes(r.kind));
  if(answers.length&&errors.length)return view('conflicting_turn_evidence','same_message_only');
  if(answers.length)return view('turn_answer_observed','none');
  if(errors.length)return view('turn_error_observed','none');
  // In-flight or briefly absent is not final and never grants another submit.
  if(usable.some(r=>r.source==='history'&&r.kind==='not_found'))
   return view('readback_inconclusive','same_message_only');
  return waiting;
 }});
}
