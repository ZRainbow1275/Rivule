// Offline contract only. No transport, catalogue permissions, or credentials.
const isId=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const textId=x=>typeof x==='string'&&/^fixture-[a-z0-9_-]{2,60}$/.test(x);
const int=x=>Number.isSafeInteger(x)&&x>0;
const tool=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(x);
const state=(status,extra={})=>Object.freeze({status,artifact:'unverified',review:'pending',send:false,replay:false,...extra});
const valid=b=>b?.mode==='fixture'&&textId(b.tenant)&&textId(b.zone)&&int(b.scenarioId)&&tool(b.reviewedTool)&&int(b.generation);

// subscription identity comes from the trusted fixture wiring, not upstream prose.
export function planOriginalRead(binding,receipt){
 if(!valid(binding))return state('binding-unconfirmed');
 if(!isId(receipt?.executionId))return state('original-id-missing');
 if(receipt.scenarioId!==binding.scenarioId||receipt.tenant!==binding.tenant||receipt.zone!==binding.zone||
    receipt.generation!==binding.generation)return state('receipt-scope-conflict');
 return state('read-planned',{request:Object.freeze({tool:binding.reviewedTool,
   scenarioId:binding.scenarioId,executionId:receipt.executionId,generation:binding.generation})});
}

// A host may implement this only after independently reviewing tools/list and
// the actual response schema. The response here is synthetic host-normalized data.
export function reconcileOriginalRead(binding,receipt,normalized){
 const plan=planOriginalRead(binding,receipt);
 if(plan.status!=='read-planned')return plan;
 const b=plan.request;
 if(normalized?.kind==='fixture-transport-lost')return state('read-unconfirmed');
 if(normalized?.tenant!==binding.tenant||normalized.zone!==binding.zone||
    normalized.tool!==b.tool||normalized.generation!==b.generation||
    normalized.scenarioId!==b.scenarioId||normalized.executionId!==b.executionId)
    return state('read-scope-conflict');
 const next={'pending':'original-pending','missing':'original-not-readable','expired':'original-not-readable',
  'denied':'read-not-authorized','warning':'execution-warning','error':'execution-error',
  'success':'execution-reported-success'};
 const status=typeof normalized.outcome==='string'&&Object.hasOwn(next,normalized.outcome)?next[normalized.outcome]:'read-unconfirmed';
 return state(status);
}
