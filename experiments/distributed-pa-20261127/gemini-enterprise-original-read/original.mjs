// Offline contract; no I/O. Membership and capability are supplied by a local operator.
const allowedAgent = new Set(['custom','workflow-builder','core-assistant']);
const regions = new Set(['global','us','eu']);
const segment = s => typeof s==='string' && /^[A-Za-z0-9_-]{1,160}$/.test(s);
const namespace = ['project','location','collection','app','assistant','agent','task','context','principal','epoch'];
const same = (a,b) => !!a && !!b && namespace.every(k=>a[k]===b[k]);
const encoder = new Map([
 ['TASK_STATE_SUBMITTED','submitted'], ['TASK_STATE_WORKING','working'],
 ['TASK_STATE_INPUT_REQUIRED','input-required'], ['TASK_STATE_AUTH_REQUIRED','auth-required'],
 ['TASK_STATE_COMPLETED','completed'], ['TASK_STATE_FAILED','failed'],
 ['TASK_STATE_CANCELLED','cancelled'], ['TASK_STATE_REJECTED','rejected']
]);
const terminal = new Set(['completed','failed','cancelled','rejected']);
function planGeminiOriginal(pin, workspace) {
 if(!pin || pin.fixture!==true || pin.surface!=='gemini-enterprise-http-json-0.3.0' ||
    !allowedAgent.has(pin.kind) || !regions.has(pin.location) ||
    !namespace.every(k=>segment(pin[k])) || !same(pin,workspace) ||
    workspace.fixtureReadAuthorized!==true || workspace.getTaskSupported!==true)
  return null;
 return {method:'GET',location:pin.location,
  resource:['projects',pin.project,'locations',pin.location,'collections',pin.collection,'engines',pin.app,
    'assistants',pin.assistant,'agents',pin.agent,'a2a','v1','tasks',pin.task].join('/'),
  includesContent:false};
}
function readGeminiOriginal(pin, workspace, event, previous = null){
 const fail=check=>({last:previous?.last??null,check,artifact:'pending',review:'pending',
  ...(previous?.readSequence?{readSequence:previous.readSequence}:{}),
  ...(previous?.quarantined||check==='conflict'?{quarantined:true}:{})});
 if(!planGeminiOriginal(pin,workspace))return fail('not-authorized');
 if(!same(pin,event?.binding)) return fail('wrong-binding');
 if(!event || !Number.isSafeInteger(event.sequence) || event.sequence<1 ||
    (previous && event.sequence<=previous.readSequence)) return fail('stale');
 if(event.http===404)return {...fail('unavailable'),readSequence:event.sequence};
 if(event.http===501)return {...fail('not-supported'),readSequence:event.sequence};
 if(event.http!==200)return {...fail('unconfirmed'),readSequence:event.sequence};
 if(event.body?.id!==pin.task || event.body?.contextId!==pin.context)
  return {...fail('wrong-original'),readSequence:event.sequence};
 const state=encoder.get(event.body?.status?.state);
 if(!state)return {...fail('unknown-state'),readSequence:event.sequence};
 if(previous?.quarantined===true || (terminal.has(previous?.last) && previous.last!==state))
  return {...fail('conflict'),readSequence:event.sequence};
 return {last:state,check:'observed',readSequence:event.sequence,artifact:'pending',review:'pending'};
}

export {planGeminiOriginal,readGeminiOriginal};
