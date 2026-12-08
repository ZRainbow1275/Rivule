import {project} from "../connected-source-picker/picker.mjs";
import {projectCard} from "../relay-channel-card/channel-card.mjs";
const scopeKey=["owner","workspace","epoch"];
const equal=(x,y,keys)=>keys.every(k=>x?.[k]===y?.[k]);
const sourceKey=[...scopeKey,"source","provider","account"];

// Caller resolves each already-authorized registration into a single canonical source.
// History is an independent, viewer-authorized index of old records; no old card bodies.
export function compose({context,directory,trustedEvidence,registrations,history,cards,now}) {
  if(typeof context?.epoch!=="string"||!context.epoch) throw new TypeError("authorization epoch required");
  // Refuse to revive a previously verified connection from a different epoch.
  const current = trustedEvidence.filter(e=>e && equal(e,context,scopeKey));
  const {picker,explore}=project({scope:context,directory,trustedEvidence:current,now});
  const per = (p,a,c) => picker[c].some(r=>r.provider===p&&r.account===a);
  const emit=[];
  for(const ci of cards) {
    const n=ci?.notice;
    if(!n || !equal(n,context,scopeKey)) continue;
    const bindings=registrations.filter(r=>equal(r,n,sourceKey));
    // An ambiguous source registration must not be assigned to an arbitrary account.
    const candidates=registrations.filter(r=>equal(r,n,[...scopeKey,"source"]));
    if(bindings.length!==1 || candidates.length!==1 || !per(n.provider,n.account,"relay")) continue;
    const route = per(n.provider,n.account,"read") ? ci.routes : [];
    emit.push(...projectCard({...ci,routes:route,context}));
  }
  const historic = [];
  for(const h of history) {
    if(!h || !equal(h,context,["owner","workspace"]) || h.historyAllowed!==true ||
       typeof h.provider!=="string" || !explore.some(p=>p.id===h.provider)) continue;
    const source=explore.find(p=>p.id===h.provider);
    historic.push({name:source.name,availability:per(h.provider,h.account,"relay")?"已连接":"历史"});
  }
  return {picker:Object.fromEntries(Object.entries(picker).map(([k,v])=>[k,v.map(({provider,name})=>({provider,name}))])),
    explore, historical:historic, cards:emit};
}
