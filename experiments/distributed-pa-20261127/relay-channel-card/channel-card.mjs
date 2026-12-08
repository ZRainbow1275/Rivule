// Candidate: render a common task summary without transport or dispatch.
const channels = ["qq", "discord"];
const stages = {transport:"发送回执", received:"实收确认", returned:"回传核对"};
const labels = {task_update:"有新进展", response:"有新回复"};
const match = (x,y,ks) => ks.every(k => x[k] === y[k]);
const keys = ["owner","workspace","source","task","event","epoch"];
const binding = ["channel","recipient","delivery"];
const nonempty = s => typeof s === "string" && s.length>0;
const compact = (s,n) => {
  if (!nonempty(s)) return "";
  return [...s.normalize("NFKC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu," ")
    .replace(/[@#<>`|*_~]/gu," ").replace(/https?:\/\/\S+/giu," ").replace(/\s+/gu," ").trim()].slice(0,n).join("");
};
export function projectCard({notice, context, identities, policies, deliveries, evidence, routes}) {
  if (!notice || !context || !keys.every(k => nonempty(notice[k])) ||
      !match(notice,context,["owner","workspace","epoch"]) || !Object.hasOwn(labels,notice.kind)) return [];
  const names=identities.filter(x => match(x,notice,["owner","workspace","source","epoch"]));
  if (names.length!==1 || !compact(names[0].name,18) || !compact(notice.title,42)) return [];
  const prefs=policies.filter(x => match(x,notice,["owner","workspace","source","epoch"]));
  if(prefs.length!==1 || !["task_updates","all_replies"].includes(prefs[0].mode) ||
      (notice.kind==="response" && prefs[0].mode!=="all_replies")) return [];
  const headline=[compact(names[0].name,18),compact(notice.title,42),labels[notice.kind]].join("｜");
  const route=routes.filter(x=>match(x,notice,keys));
  const action=route.length===1 && typeof route[0].path==="string" &&
    /^\/tasks\/[A-Za-z0-9_-]{6,64}$/u.test(route[0].path) ? {label:"查看原单",path:route[0].path} : null;
  return channels.flatMap(channel=>{
    const ds=deliveries.filter(d=>d.channel===channel && match(d,notice,keys));
    if(ds.length!==1 || !binding.every(k=>nonempty(ds[0][k]))) return [];
    const d=ds[0], statuses={};
    for(const [tag,label] of Object.entries(stages)) {
      const records=evidence.filter(e=>e.stage===tag && match(e,d,[...keys,...binding]) &&
        Number.isSafeInteger(e.revision) && e.revision>0 && typeof e.confirmed==="boolean");
      const last=Math.max(0,...records.map(e=>e.revision));
      const latest=records.filter(e=>e.revision===last);
      statuses[label]=latest.length && latest.every(e=>e.confirmed) ? "已确认" : "待核对";
    }
    return [{channel,headline,action,statuses, // private operator view; never forwarded as task body
      taskBody:channel==="qq" ? headline : {title:headline,allowedMentions:{parse:[]}}}];
  });
}
