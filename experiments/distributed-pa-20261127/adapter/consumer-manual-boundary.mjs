import {buildManualBrief, prepareManualCandidate} from './manual-handoff.mjs';

const verifiedLanes = Object.freeze({
  'xiaodou-consumer': Object.freeze({product:'小豆',handoff:'manual-only',toolDirection:'no-public-contract-verified'}),
  'lingguang-consumer': Object.freeze({product:'灵光',handoff:'manual-only',toolDirection:'provider-calls-mcp'}),
});
const token=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,96}$/.test(x);
const scopes=['board','task','subject','attempt'];
function lane(route,authorization){
  if(!Object.hasOwn(verifiedLanes,route)||!scopes.every(k=>token(authorization?.[k]))||authorization.channel!==route)
    throw new TypeError('consumer product or scoped attempt not eligible');
  return verifiedLanes[route];
}
export function describeConsumerLane(route){
  return Object.hasOwn(verifiedLanes,route)?{
    ...verifiedLanes[route],autoDispatch:false,nativeReadback:false,
    decisions:'owner-only',
  }:null;
}
export async function draftConsumerBrief({route,authorization,text}){
  lane(route,authorization);
  const p=await buildManualBrief({route,authorization,text});
  return {status:p.status,draft:p.draft,privateExportRecord:{
    route,...Object.fromEntries(scopes.map(k=>[k,authorization[k]])),...p.proof,
  }};
}
export async function reviewConsumerReturn({route,authorization,privateExportRecord,result,provenance}){
  const {product}=lane(route,authorization);
  // The caller resolves this record from the owner's trusted local export history,
  // not from the provider response, network, or pasted clipboard text.
  if(privateExportRecord?.route!==route||!scopes.every(k=>privateExportRecord[k]===authorization[k]))
    throw new TypeError('return does not match the original manual export');
  const p=await prepareManualCandidate({route,authorization,briefProof:privateExportRecord,result,provenance});
  return {...p,product,completion:'unverified',executionState:'unobserved',notification:'not-sent'};
}
