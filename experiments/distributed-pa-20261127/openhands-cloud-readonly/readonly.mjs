/** Offline contract for an existing OpenHands Cloud conversation. No network client. */
const ORIGIN = 'https://app.all-hands.dev';
const ID = /^[A-Za-z0-9_-]{1,128}(?![\s\S])/;
const knownStatus = new Set(['STARTING', 'RUNNING', 'STOPPED']);
const knownRuntime = new Set([
  'STATUS$STOPPED', 'STATUS$BUILDING_RUNTIME', 'STATUS$STARTING_RUNTIME',
  'STATUS$RUNTIME_STARTED', 'STATUS$SETTING_UP_WORKSPACE', 'STATUS$SETTING_UP_GIT_HOOKS',
  'STATUS$READY', 'STATUS$ERROR', 'STATUS$ERROR_RUNTIME_DISCONNECTED',
  'STATUS$ERROR_LLM_AUTHENTICATION', 'STATUS$ERROR_LLM_SERVICE_UNAVAILABLE',
  'STATUS$ERROR_LLM_INTERNAL_SERVER_ERROR', 'STATUS$ERROR_LLM_OUT_OF_CREDITS',
  'STATUS$ERROR_LLM_CONTENT_POLICY_VIOLATION', 'CHAT_INTERFACE$AGENT_RATE_LIMITED_STOPPED_MESSAGE',
  'STATUS$GIT_PROVIDER_AUTHENTICATION_ERROR', 'STATUS$LLM_RETRY', 'STATUS$ERROR_MEMORY',
]);
const same = (a, b) => (
  ['accountKey','workspaceKey','grantRevision','conversationId','surface'].every(k => a?.[k]===b?.[k])
);
const limited = (outcome) => ({outcome, observation:null});
const valid = a => Boolean(a && ['accountKey','workspaceKey','conversationId'].every(k =>
  typeof a[k]==='string' && ID.test(a[k])) && Number.isSafeInteger(a.grantRevision) &&
  a.grantRevision > 0 && a.surface==='openhands-cloud-conversation');
const explainFailure = status => {
  if (status >= 300 && status < 400) return 'redirect-refused';
  if (status === 401 || status === 403) return 'authorization-required';
  if (status === 404) return 'not-observed';
  if (status === 429) return 'rate-limited';
  return 'unavailable';
};

// Caller must already hold this original conversation's verified read grant.
// This object intentionally contains no user-provided base URL, tokens, or write methods.
export function planOriginalRead(original, current) {
  if (!valid(original) || !valid(current) || current.allowMetadataRead !== true ||
      !same(original,current)) return null;
  return Object.freeze({
    method:'GET', url:ORIGIN + '/api/conversations/' + encodeURIComponent(original.conversationId),
    redirect:'error', credentialSlot:'verified-session-key', transport:'fixture-only',
  });
}

// The fixture transport receives only the plan. Only allowlisted states cross this boundary.
// No free text, repository, URL, token, PR number, headers, error body, or raw snapshot escapes.
export async function observeOriginal({original, getCurrent, fixtureTransport}) {
  const pin=Object.freeze(Object.fromEntries(
    ['accountKey','workspaceKey','grantRevision','conversationId','surface'].map(k=>[k,original?.[k]])
  ));
  const plan=planOriginalRead(pin,getCurrent());
  if (!plan) return limited('scope-unconfirmed');
  let response;
  try { response=await fixtureTransport(plan); } catch { return limited('unavailable'); }
  if (!planOriginalRead(pin,getCurrent())) return limited('scope-changed');
  if (response?.status!==200) return limited(explainFailure(response?.status));
  const body=response.body;
  if (!body) return limited('not-observed');
  if (body.conversation_id!==pin.conversationId) return limited('wrong-original');
  const conversationState = knownStatus.has(body.status) ? body.status : null;
  const runtimeState = knownRuntime.has(body.runtime_status) ? body.runtime_status : null;
  if (conversationState===null && runtimeState===null) return limited('unrecognized-state');
  return {
    outcome:'metadata-observed',
    observation:{
      conversationState, runtimeState,
      agentExecution:'unconfirmed', artifact:'unverified', humanAcceptance:'unchanged', delivery:'unchanged',
    },
  };
}
