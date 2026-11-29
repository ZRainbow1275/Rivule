// Pure fixture; no credentials, I/O, dispatch, callback endpoint or journal writes.
import { createHash } from 'node:crypto';
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const id = x => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(x);
const guid = x => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const hash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const revision=x=>Number.isSafeInteger(x)&&x>=1;
const unix=x=>Number.isSafeInteger(x)&&x>=0;
const state = name => Object.freeze({ state:name });
const terminals = ['agent_end','agent_error','agent_cancel'];
const pending = ['agent_queue','agent_start','agent_output'];
const good = r => r?.result === true && Array.isArray(r.errors) && r.errors.length === 0;

// The argument is resolved by the fixture host, not from callback input. The
// caller may coalesce wake IDs; no key routes arbitrary provider reads.
export function wiroFixtureWake({ enabled = false, original, event } = {}) {
  if (enabled !== true) return state('disabled');
  if (!guid(original?.messageGuid) || event?.messageguid !== original.messageGuid ||
      !terminals.includes(event.status)) return state('ignored');
  return state('request_bound_readback');
}

export function classifyWiroFixture({ enabled = false, original, reads, mediaObservation } = {}) {
  if (enabled !== true) return state('disabled');
  const { agentGuid, sessionKey, ownerId, messageGuid, runToken, inputDigest, challenge } = original ?? {};
  if (![agentGuid,messageGuid].every(guid) || ![sessionKey,ownerId,challenge].every(id) || !hash(inputDigest))
    return state('unknown_original');
  // History is scoped by agent + session; Detail is scoped by GUID + session;
  // Detail does not document an agent GUID in the response body.
  const { audit, history, detail } = reads ?? {};
  if (audit?.fixtureVerified !== true || audit.policyCurrent !== true || audit.exclusiveInstance !== true ||
      audit.ownerId !== ownerId || audit.historyRequest?.useragentguid !== agentGuid ||
      audit.historyRequest?.sessionkey !== sessionKey || audit.detailRequest?.messageguid !== messageGuid ||
      audit.detailRequest?.sessionkey !== sessionKey) return state('scope_unproven');
  const row = detail?.data;
  if (!good(detail) || row?.guid !== messageGuid || row.sessionkey !== sessionKey ||
      !good(history) || !Array.isArray(history.data?.messages) || history.data.messages.length > 200)
    return state('unknown_original');
  const rows = history.data.messages.filter(x => x?.guid === messageGuid);
  if (rows.length !== 1) return state('unknown_original');
  const copy = rows[0];
  for (const x of [row, copy]) {
    if (x.uuid !== ownerId || x.deletestatus !== 0 || typeof x.content !== 'string' ||
        Buffer.byteLength(x.content) > 32_768 || digest(x.content) !== inputDigest)
      return state('scope_unproven');
  }
  if (copy.status !== row.status || copy.agenttoken !== row.agenttoken ||
      copy.metadata?.type !== row.metadata?.type) return state('readback_not_settled');
  if (row.status === 'agent_done' || row.metadata?.type === 'setup_result' || row.agenttoken === null)
    return state('non_work_turn');
  if (!id(runToken) || row.agenttoken !== runToken) return state('unknown_original');
  if (pending.includes(row.status)) return state('in_progress');
  if (row.status === 'agent_cancel') return state('cancelled_observed');
  if (row.status === 'agent_error') return state('failure_observed');
  if (row.status !== 'agent_end' || row.metadata?.type !== 'progressGenerate') return state('readback_not_settled');
  // A terminal conversational turn can be a progress note, not the result.
  // Only a single, scoped, explicitly framed fixture artifact can be reviewed.
  const raw = row.response;
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 16_384 || copy.response !== raw)
    return state('readback_not_settled');
  if (/^\[SECURITY_BLOCKED\](?:\s|$)/.test(raw)) return state('failure_observed');
  let frame;
  try { frame = JSON.parse(raw); } catch { return state('awaiting_artifact'); }
  // Experiment-only format. A result notice and a digest are not the
  // bytes. Only a host-attested, bounded local copy can reach review.
  if (frame?.kind==='rivule.fixture.media.v1'){
    if(Object.keys(frame).length!==4||frame.challenge!==challenge||!id(frame.mediaId)||!hash(frame.sha256)||!revision(original.deliveryRevision))
      return state('awaiting_artifact');
    const local=mediaObservation?.localArtifact;
    if(!local||local.bytes==null)return state('artifact_unavailable');
    if(local.verifiedLocal!==true||local.messageGuid!==messageGuid||local.agentGuid!==agentGuid||
       local.sessionKey!==sessionKey||local.ownerId!==ownerId||local.deliveryRevision!==original.deliveryRevision||
       local.mediaId!==frame.mediaId||!unix(local.capturedAt)||!unix(mediaObservation.checkedAt)||local.capturedAt>mediaObservation.checkedAt||
       !(local.bytes instanceof Uint8Array)||local.bytes.byteLength===0||local.bytes.byteLength>1_048_576)
      return state('media_scope_unproven');
    const artifactDigest=createHash('sha256').update(local.bytes).digest('hex');
    if(artifactDigest!==frame.sha256)return state('media_scope_unproven');
    return Object.freeze({state:'awaiting_coordinator_review',artifactDigest});
  }
  if (!frame || Object.keys(frame).length !== 3 || frame.kind !== 'rivule.fixture.result.v1' ||
      frame.challenge !== challenge || typeof frame.artifact !== 'string' || !frame.artifact.trim())
    return state('awaiting_artifact');
  return Object.freeze({state:'awaiting_coordinator_review', artifactDigest:digest(frame.artifact)});
}
