// Pure projection from the isolated host. No API, write, file payload or task id returned.
// The signed status attestation and independent artifact capability remain gate inputs.
import {createCueQuiescenceFixture} from './manus-cue-quiescence-fixture.mjs';
const bindingKeys=['owner','seat','task','attempt','epoch','region','statusProvider','statusResource','statusGrant','artifactLane','artifactGrant'];
const cueKeys=['owner','seat','task','attempt','epoch','region','agent','main','originMessage'];
const sightingKeys=['target','correlation','observedAt','sequence','evidenceId'];
const alias=x=>typeof x==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,43}$/.test(x);
const exact=(v,fields)=>{
 if(!v||![null,Object.prototype].includes(Object.getPrototypeOf(v))||Reflect.ownKeys(v).length!==fields.length)return null;
 const out={};
 for(const k of fields){
  const p=Object.getOwnPropertyDescriptor(v,k);
  if(!p?.enumerable||!Object.hasOwn(p,'value'))return null;
  out[k]=p.value;
 }
 return Object.freeze(out);
};
const view=state=>Object.freeze({state});
const evidence=(state,status)=>Object.freeze({state,status:Object.freeze(status)});
export function createCueBoardJoinFixture({enabled=false,clock,verifyCorrelation}={}){
 if(enabled!==true)return Object.freeze({project:()=>view('disabled')});
 const source=createCueQuiescenceFixture({enabled:true,clock,verifyCorrelation});
 return Object.freeze({project(boardBinding,cueBinding,sighting,delivery,metadata){
  const board=exact(boardBinding,bindingKeys),cue=exact(cueBinding,cueKeys),seen=exact(sighting,sightingKeys);
  if(!board||!cue||!seen||board.statusProvider!=='manus-cue'||board.statusResource!==cue.main||
   !['owner','seat','task','attempt','epoch'].every(k=>board[k]===cue[k])||
   !['cn','intl'].some(r=>board.region===r+'-fixture'&&cue.region==='fixture-'+r)||
   !alias(seen.evidenceId)||!Number.isSafeInteger(seen.sequence)||seen.sequence<1)return view('not_projected');
  const {target,correlation,observedAt,sequence,evidenceId}=seen;
  const proof={...cue,target,correlation,observedAt};
  const state=source.classify(cue,proof,delivery,metadata).state;
  // Uncertain reads are projected as a conservative invalidation when the
  // synthetic host vouches for the observation and its current bound scope.
  if(!Number.isSafeInteger(observedAt)||observedAt<0)return view('not_projected');
  return evidence('status_projection',{...board,evidenceId,sequence,observedAt,state});
 }});
}
