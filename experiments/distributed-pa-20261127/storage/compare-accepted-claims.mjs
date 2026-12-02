// Lab decision support only. No ledger writes, dispatch, or supplier I/O.
const state=(decision,proof=null)=>Object.freeze({decision,proof:proof&&Object.freeze(proof)});
const val=(o,k)=>{
 if(!o||typeof o!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(o)))return undefined;
 const p=Object.getOwnPropertyDescriptor(o,k);return p?.enumerable&&Object.hasOwn(p,'value')?p.value:undefined;
};
const id=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9._-]{0,79}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const scopes=['owner','epoch','claim','policy'];
const fields=['receipt','artifact','basis','source','worker','seat','unit'];
const accepted=(raw,pin)=>{
 for(const k of scopes)if(val(raw,k)!==val(pin,k))return null;
 if(val(raw,'state')!=='accepted'||!fields.every(k=>['artifact','basis'].includes(k)?sha(val(raw,k)):id(val(raw,k))))return null;
 const value=val(raw,'value');
 if(!Number.isSafeInteger(value)||value<0)return null;
 return Object.freeze(Object.fromEntries([...fields,'value'].map(k=>[k,val(raw,k)])));
};
export function compareAcceptedClaims({pin,left,right,decision,verifyLineage}={}){
 if(!id(val(pin,'owner'))||!id(val(pin,'claim'))||!sha(val(pin,'policy'))||
  !Number.isSafeInteger(val(pin,'epoch'))||val(pin,'epoch')<1)return state('not_visible');
 if(!left||!right)return state('waiting_for_accepted_sources');
 const a=accepted(left,pin),b=accepted(right,pin);
 if(!a||!b)return state('waiting_for_accepted_sources');
 if(a.receipt===b.receipt||a.worker===b.worker||a.seat===b.seat||a.source===b.source||a.basis===b.basis)
  return state('independence_not_verified');
 if(a.unit!==b.unit)return state('comparison_incompatible');
 // Same exact accepted report references are included to prevent a later
 // report (even with the same numeric value) reusing an earlier decision.
 const reports=[a.artifact,b.artifact].sort();if(reports[0]===reports[1])return state('independence_not_verified');
 const bind=items=>verifyLineage===undefined?[]:verifyLineage(pin,items);
 const pairLineage=bind([left,right]);
 if(!pairLineage)return state('independence_not_verified');
 const next=values=>JSON.stringify([val(pin,'owner'),val(pin,'epoch'),val(pin,'claim'),val(pin,'policy'),a.unit,...[a,b].sort((x,y)=>x.artifact.localeCompare(y.artifact)).map(x=>[x.artifact,x.basis,x.source,x.worker,x.seat,x.receipt,x.value]),...values]);
 if(a.value===b.value)return state('corroborated_preview',{digestInput:next(['corroborated',a.value,...pairLineage]),value:a.value,unit:a.unit});
 if(!decision)return state('contradictory_hold');
 // This assertion is supplied by the verified journal host, not by a worker or a provider.
 // A third independent accepted source must agree with exactly one of the two readings.
 const c=accepted(decision,pin);
 if(!c||val(decision,'authority')!=='coordinator-reviewed-adjudication')return state('contradictory_hold');
 const binding=val(decision,'pair');
 if(!Array.isArray(binding)||binding.length!==2||val(decision,'unit')!==a.unit||
    binding[0]!==reports[0]||binding[1]!==reports[1]||
    [a,b].some(y=>['artifact','basis','source','worker','seat','receipt'].some(k=>c[k]===y[k]))||
    (c.value!==a.value&&c.value!==b.value))return state('contradictory_hold');
 const thirdLineage=bind([left,right,decision]);
 if(!thirdLineage)return state('contradictory_hold');
 return state('adjudicated_preview',{digestInput:next(['adjudicated',c.artifact,c.value,...thirdLineage]),value:c.value,unit:c.unit});
}
