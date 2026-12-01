// No provider transport, execution capability, or real probe. This is an offline
// acceptance checklist for the synthetic host. It never reserves or dispatches.
import { makeFixtureWire, taggedRequestShape } from './qwenpaw-ollama-wire-fixture.mjs';

const exact=(o,fields)=>o!==null&&typeof o==='object'&&
 (Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null)&&
 Object.keys(o).sort().join('|')===fields.split('|').sort().join('|');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const name=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x);
const whole=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
const at=(v,now)=>whole(v,0,now)&&now-v<=120_000;
const result=state=>Object.freeze({state});
const keys=['instance','epoch','ollamaImage','model','template','tokenizer'];

export function makeQwenPawRenderPreflightFixture({enabled=false,resolvePlan,readObservation,clock}={}){
 if(enabled!==true)return Object.freeze({inspect:()=>result('disabled')});
 if(![resolvePlan,readObservation,clock].every(f=>typeof f==='function'))throw TypeError('Missing isolated host callbacks');
 const wire=makeFixtureWire(taggedRequestShape).proof;
 const stopField='max_tokens';
 return Object.freeze({inspect(owner){
  if(!name(owner))return result('owner_scope_unproven');
  try{
   const supplied=resolvePlan(owner), now=clock();
   if(!whole(now,0,Number.MAX_SAFE_INTEGER)||
    !exact(supplied,'fixture|owner|active|instance|epoch|ollamaImage|model|template|tokenizer|contextWindow|inputLimit|outputLimit'))
    return result('owner_scope_unproven');
   const plan=Object.freeze({...supplied});
   if(
    plan.fixture!=='isolated-ollama-pilot'||plan.owner!==owner||plan.active!==true||!name(plan.instance)||!name(plan.epoch)||
    !keys.slice(2).every(k=>hex(plan[k]))||!whole(plan.contextWindow,128,262144)||
    !whole(plan.inputLimit,1,8000)||!whole(plan.outputLimit,1,1000))
   return result('owner_scope_unproven');
   if(wire.maxBillableOutput>plan.outputLimit)return result('output_limit_exceeded');
   // Never accept an observation object from inspect()'s caller. The trusted
   // host opens the one fixed lab observation by plan, not by a user URL.
   const x=readObservation(Object.freeze(Object.fromEntries(keys.map(k=>[k,plan[k]]))));
   const after=resolvePlan(owner),end=clock();
   if(!exact(after,'fixture|owner|active|instance|epoch|ollamaImage|model|template|tokenizer|contextWindow|inputLimit|outputLimit')||
    Object.keys(plan).some(k=>plan[k]!==after[k])||!whole(end,now,Number.MAX_SAFE_INTEGER))
    return result('plan_changed_during_review');
   if(!exact(x,'source|instance|epoch|ollamaImage|model|template|tokenizer|observedAt|wireDigest|renderedInputTokens|billedPromptTokens|textOnly|scope|cap')||
    x.source!=='isolated-host-fixture'||x.scope!=='public-text-only'||x.textOnly!==true||!at(x.observedAt,end)||
    !keys.every(k=>x[k]===plan[k]))return result('render_evidence_unproven');
   if(x.wireDigest!==wire.payloadDigest)return result('original_wire_changed');
   if(!whole(x.renderedInputTokens,1,262144)||x.billedPromptTokens!==x.renderedInputTokens)
    return result('token_accounting_disagrees');
   if(x.renderedInputTokens>plan.inputLimit||x.renderedInputTokens+wire.maxBillableOutput>plan.contextWindow)
    return result('context_budget_exceeded');
   const c=x.cap;
   if(!exact(c,'field|asked|runtimeApplied|generated|stopReason|sameRelease|includesReasoning')||
    c.field!==stopField||!whole(c.asked,1,16)||c.asked!==c.runtimeApplied||
    c.generated!==c.asked||c.stopReason!=='length'||c.sameRelease!==true||c.includesReasoning!==true)
    return result('runtime_output_cap_unproven');
   return result('fixture_ready_for_operator_review');
  }catch{return result('render_evidence_unavailable');}
 }});
}
