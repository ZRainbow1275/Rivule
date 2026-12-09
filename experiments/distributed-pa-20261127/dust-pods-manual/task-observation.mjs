// Offline manual readback only: no network, task submit, reopen, or approval relay.
const clean = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_:\-]{0,95}$/.test(s);
const states = new Set(['open', 'in_progress', 'done']);
const scopeKeys = ['account', 'workspace', 'pod', 'task', 'authorization'];
const validScope = s => !!s && scopeKeys.every(k => clean(s[k]));
const sameScope = (a,b) => validScope(a) && validScope(b) && scopeKeys.every(k => a[k] === b[k]);
const validSeq = n => Number.isSafeInteger(n) && n >= 1;

export function start(scope) {
  if (!validScope(scope)) throw new Error('missing pinned scope');
  return {scope:Object.fromEntries(scopeKeys.map(k=>[k,scope[k]])), issued:0, applied:0,
    current:null, episode:1, history:[], accepted:null};
}

export function openRead(s) {
  if (!Number.isSafeInteger(s.issued + 1)) throw new Error('sequence exhausted');
  const next = {...s, issued:s.issued + 1};
  return {next, ticket:{scope:{...s.scope}, seq:next.issued}};
}

export function readback(s, ticket, view) {
  if (!ticket || !sameScope(s.scope,ticket.scope) || !sameScope(s.scope,view?.scope)) return {ok:false, reason:'wrong-original', next:s};
  if (!validSeq(ticket.seq) || ticket.seq !== s.issued || ticket.seq <= s.applied) return {ok:false, reason:'stale-or-repeated', next:s};
  if (!states.has(view.status) || !(view.conversationId === null || clean(view.conversationId)) ||
      (view.status === 'in_progress' && view.conversationId === null)) return {ok:false, reason:'missing-verified-observation', next:s};
  const c = s.current;
  // Reopening a completion or explicitly changing linked work invalidates active local acceptance.
  // A previously observed linked conversation is not silently forgotten when a read lacks a link.
  if (c?.conversationId && view.conversationId === null && view.status !== 'open') {
    return {ok:false, reason:'missing-original-conversation', next:s};
  }
  const changedAttempt = !!c && ((c.status === 'done' && view.status !== 'done') ||
    (c.status !== 'open' && view.status === 'open') ||
    (c.conversationId !== null && view.conversationId !== null && c.conversationId !== view.conversationId));
  const history = changedAttempt && s.accepted ? [...s.history,s.accepted] : s.history;
  const current = {status:view.status, conversationId:view.conversationId};
  return {ok:true, next:{...s, current, history, applied:ticket.seq, episode:s.episode + Number(changedAttempt),
    accepted:changedAttempt ? null : s.accepted}};
}

export function attachLocalAcceptance(s, humanReceipt) {
  if (!humanReceipt || !sameScope(s.scope,humanReceipt.scope) || !s.current ||
      s.current.status !== 'done' || s.applied !== s.issued || humanReceipt.episode !== s.episode ||
      humanReceipt.observation !== s.applied || !clean(humanReceipt.receiptId) ||
      !/^[a-f0-9]{64}$/.test(humanReceipt.artifactSha ?? '') || humanReceipt.verifiedByBoard !== true || s.accepted) return null;
  // Input originates in Rivule's verified acceptance UI, not in a pasted Dust observation.
  return {...s, accepted:{episode:s.episode, observation:s.applied, receiptId:humanReceipt.receiptId, artifactSha:humanReceipt.artifactSha}};
}

export function board(s) {
  const pending=s.issued>s.applied;
  return { source: s.current?.status ?? 'not-yet-captured',
    sourceLabel:s.current?.status==='done'?'Dust 标记完成':s.current?.status==='in_progress'?'Dust 已启动会话':s.current?'Dust 待开始':'尚无原单观察',
    latestObservationPending:pending, currentLocalAcceptance:pending?null:s.accepted,
    lastConfirmedLocalAcceptance:pending?s.accepted:null,
    historicalAcceptances:s.history.length, linkedConversation:s.current?.conversationId ?? null,
    nextAction:pending?'verify-original':s.current?.status==='done'&&!s.accepted?'verify-artifact':'none'};
}
