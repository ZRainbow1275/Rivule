// Pure picker projection. Caller supplies the authenticated scope and trusted evidence.
const caps = ["relay", "read", "dispatch"];
const validText = s => typeof s === "string" && s.length > 0;
const positive = n => Number.isSafeInteger(n) && n > 0;
const exactScope = (x, s) => x.owner === s.owner && x.workspace === s.workspace;
const key = (p, account, cap) => JSON.stringify([p, account, cap]);
const permit = x => x.kind === "verified" && positive(x.expires);
const equivalent = (a, b) => a.kind === b.kind && (a.kind === "revoked" || a.expires === b.expires);
const put = (map, evidence) => {
  const k = key(evidence.provider, evidence.account, evidence.cap);
  const prev = map.get(k);
  if (!prev || evidence.rev > prev.row.rev) map.set(k, {row:evidence, conflict:false});
  else if (evidence.rev === prev.row.rev && !equivalent(prev.row, evidence)) prev.conflict = true;
};

// Evidence from catalog entries, notifications and task history never enters the grant fold.
// Mode controls presentation only; an executor must independently validate the same grant.
export function project({scope, directory = [], trustedEvidence = [], now, phase = "relay"}) {
  if (!validText(scope?.owner) || !validText(scope?.workspace) || !positive(now))
    throw new TypeError("picker requires a trusted scope and clock");
  const catalog = new Map();
  for (const d of directory) {
    if (validText(d?.id) && validText(d.name) && !catalog.has(d.id))
      catalog.set(d.id, {id:d.id, name:d.name});
  }
  const evidence = new Map();
  for (const g of trustedEvidence) {
    if (!g || !exactScope(g,scope) || !catalog.has(g.provider) || !validText(g.account) ||
        !caps.includes(g.cap) || !positive(g.rev) || !(g.kind === "revoked" || permit(g))) continue;
    put(evidence,g);
  }
  const rows = [...evidence.values()].filter(e => !e.conflict && permit(e.row) && e.row.expires > now)
    .map(({row:g}) => ({provider:g.provider, name:catalog.get(g.provider).name, account:g.account, cap:g.cap}));
  const picker = Object.fromEntries(caps.map(c => [c,
    c === "dispatch" && phase !== "dispatch-lab" ? [] : rows.filter(r => r.cap === c)
  ]));
  const inUse = new Set(rows.filter(r => r.cap !== "dispatch" || phase === "dispatch-lab").map(r => r.provider));
  return {picker, explore:[...catalog.values()].map(d => ({...d,status:inUse.has(d.id)?"已连接":"待验证"}))};
}
