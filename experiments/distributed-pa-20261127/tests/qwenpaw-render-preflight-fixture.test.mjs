import {test} from 'node:test';
import A from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {makeFixtureWire,taggedRequestShape} from '../adapter/qwenpaw-ollama-wire-fixture.mjs';
import {makeQwenPawRenderPreflightFixture as make} from '../adapter/qwenpaw-render-preflight-fixture.mjs';
const h=x=>createHash('sha256').update(x).digest('hex');
const proof=makeFixtureWire(taggedRequestShape).proof;
const baseline={fixture:'isolated-ollama-pilot',owner:'local-owner',active:true,instance:'dedicated',epoch:'lease-1',
 ollamaImage:h('image'),model:h('model'),template:h('template'),tokenizer:h('tokenizer'),contextWindow:8192,inputLimit:2000,outputLimit:1000};
const o={source:'isolated-host-fixture',scope:'public-text-only',textOnly:true,instance:'dedicated',epoch:'lease-1',
 ollamaImage:baseline.ollamaImage,model:baseline.model,template:baseline.template,tokenizer:baseline.tokenizer,observedAt:499000,
 wireDigest:proof.payloadDigest,renderedInputTokens:255,billedPromptTokens:255,
 cap:{field:'max_tokens',asked:8,runtimeApplied:8,generated:8,stopReason:'length',sameRelease:true,includesReasoning:true}};
function setup(){
 let plan={...baseline},obs=structuredClone(o),now=500000,reads=0,hook;
 const g=make({enabled:true,resolvePlan:owner=>owner===plan.owner?{...plan}:null,clock:()=>now,
  readObservation:bound=>{reads++;A(Object.isFrozen(bound));hook?.();return structuredClone(obs);}});
 return {setPlan:obj=>Object.assign(plan,obj),setObs:obj=>Object.assign(obs,obj),setCap:obj=>Object.assign(obs.cap,obj),
  setClock:v=>now=v,hook:fn=>hook=fn,g,reads:()=>reads};
}
const expect=(x,state)=>A.deepEqual(x,{state});
test('disabled and unauthorized cannot select an observation; official short fixture gives only a review state',()=>{
 const f=setup();expect(make().inspect('local-owner'),'disabled');
 expect(f.g.inspect('other','fake attestation'),'owner_scope_unproven');A.equal(f.reads(),0);
 expect(f.g.inspect('local-owner'),'fixture_ready_for_operator_review');A.equal(f.reads(),1);
 f.setPlan({outputLimit:500});expect(f.g.inspect('local-owner'),'output_limit_exceeded');A.equal(f.reads(),1);
});
test('different image, model, template, tokenizer, deployment or payload fail separately',()=>{
 for(const k of ['ollamaImage','model','template','tokenizer','instance','epoch']){
  const f=setup();f.setObs({[k]:h(k+'changed')});expect(f.g.inspect('local-owner'),'render_evidence_unproven');
 }
 const f=setup();f.setObs({wireDigest:h('unbound wire')});expect(f.g.inspect('local-owner'),'original_wire_changed');
});
test('requires rendered-token equality and context for the whole output budget',()=>{
 const f=setup();f.setObs({billedPromptTokens:1});expect(f.g.inspect('local-owner'),'token_accounting_disagrees');
 f.setObs({renderedInputTokens:2001,billedPromptTokens:2001});expect(f.g.inspect('local-owner'),'context_budget_exceeded');
 f.setObs({renderedInputTokens:255,billedPromptTokens:255});f.setPlan({contextWindow:1254});
 expect(f.g.inspect('local-owner'),'context_budget_exceeded');
 f.setPlan({contextWindow:1255});expect(f.g.inspect('local-owner'),'fixture_ready_for_operator_review');
});
test('a UI cap, early stop, unmapped field or unmeasured thinking cannot pass a length canary',()=>{
 for(const wrong of [{field:'max_completion_tokens'},{runtimeApplied:12},{generated:5},{stopReason:'stop'},{sameRelease:false},{includesReasoning:false}]){
  const f=setup();f.setCap(wrong);expect(f.g.inspect('local-owner'),'runtime_output_cap_unproven');
 }
});
test('stale or future observations, mid-read switch or revocation keep the gate closed',()=>{
 const f=setup();f.setObs({observedAt:500001});expect(f.g.inspect('local-owner'),'render_evidence_unproven');
 f.setObs({observedAt:379999});expect(f.g.inspect('local-owner'),'render_evidence_unproven');
 f.setObs({observedAt:500000});f.hook(()=>f.setPlan({epoch:'new'}));expect(f.g.inspect('local-owner'),'plan_changed_during_review');
 const denied=setup();denied.hook(()=>denied.setPlan({active:false}));expect(denied.g.inspect('local-owner'),'plan_changed_during_review');
 const clock=setup();clock.hook(()=>clock.setClock(499999));expect(clock.g.inspect('local-owner'),'plan_changed_during_review');
});
test('a live host object mutated in place does not change the captured original plan',()=>{
 const plan={...baseline};
 const g=make({enabled:true,resolvePlan:()=>plan,clock:()=>500000,
  readObservation:()=>{plan.epoch='rebound';return {...o,epoch:'rebound'};}});
 expect(g.inspect('local-owner'),'plan_changed_during_review');
});
