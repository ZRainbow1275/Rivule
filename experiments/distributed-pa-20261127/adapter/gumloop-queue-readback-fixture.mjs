// Synthetic readback only. No transport or credentials, no mutation, no retry,
// and no inference of which Agent version executed a transcript reply.
import { createHash } from 'node:crypto';

const state = name => Object.freeze({state: name});
const rec = v => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const input = v => typeof v === 'string' && v.trim() !== '' && Buffer.byteLength(v) <= 4096;
const hash = v => createHash('sha256').update(v, 'utf8').digest('hex');
const origin = 'https://api.gumloop.com';
const root = sid => '/api/v1/sessions/'+sid;

export function classifyGumloopQueueReadback({enabled=false, binding, queue, transcript}={}) {
 if (enabled !== true) return state('disabled');
 if (!rec(binding)) return state('awaiting_original_storage_receipt');
 const {agentId, sessionId, teamId, senderId, inputDigest, receipt, canceled} = binding;
 if (canceled === true) return state('canceled_locally_do_not_retry');
 if (![agentId, sessionId, teamId, senderId].every(id) || ['gumball','analytics'].includes(agentId) ||
   !digest(inputDigest) || !rec(receipt) || receipt.source !== 'recorded_original_queued_post' ||
   receipt.origin !== origin || receipt.method !== 'POST' || receipt.path !== root(sessionId)+'/messages' ||
   receipt.senderId !== senderId || receipt.teamId !== teamId || receipt.delivery !== 'queued' ||
   receipt.httpStatus !== 202 || receipt.body?.status !== 'accepted' || !id(receipt.body?.message_id) ||
   !input(receipt.originalInput) || hash(receipt.originalInput) !== inputDigest ||
   typeof receipt.idempotencyKey !== 'string' || !/^[!-~]{1,256}$/.test(receipt.idempotencyKey) ||
   receipt.attachmentCount !== 0 || receipt.stream !== false)
  return state('awaiting_original_storage_receipt');
 const messageId = receipt.body.message_id;
 // These booleans are injected by the isolated test host, never taken from provider JSON.
 const gate = (x, path) => rec(x) && x.fixtureVerified === true && x.currentPrivateAccess === true &&
   x.singleUseSession === true && x.publicTextOnly === true && x.noExternalTools === true &&
   x.origin === origin && x.method === 'GET' && x.path === path &&
   x.sessionId === sessionId && x.teamId === teamId && x.senderId === senderId;
 const status = x => {
   if ([401,403].includes(x.httpStatus)) return 'read_not_authorized';
   if ([404,410].includes(x.httpStatus)) return 'original_session_unavailable';
   return x.httpStatus === 200 ? null : 'read_not_conclusive';
 };
 if (!gate(queue, root(sessionId)+'/queue')) return state('queue_scope_unproven');
 const qStatus = status(queue);
 if (qStatus) return state(qStatus);
 const q = queue.body?.queue;
 if (!Array.isArray(q) || q.length > 32 || q.some(v=>!rec(v)||!id(v.id)) ||
   new Set(q.map(v=>v.id)).size !== q.length) return state('queue_snapshot_unproven');
 const row = q.find(v => v.id === messageId);
 if (row && (!input(row.input) || hash(row.input) !== inputDigest)) return state('original_input_unproven');
 if (row && (row.state !== 'queued' || !Number.isSafeInteger(row.position) || row.position < 1))
   return state('queue_snapshot_unproven');
 if (transcript == null) return state(row ? 'original_message_waiting_in_queue' : 'original_message_location_unknown');
 if (!gate(transcript, root(sessionId))) return state('transcript_scope_unproven');
 const tStatus = status(transcript);
 if (tStatus) return state(tStatus);
 const s = transcript.body?.session;
 if (!rec(s) || s.id !== sessionId || s.agent_id !== agentId || s.agent_team_id !== teamId ||
   s.creator?.id !== senderId || s.incognito === true ||
   !Array.isArray(s.agent_tools) || s.agent_tools.length !== 0 ||
   !Array.isArray(s.messages) || s.messages.length > 16 ||
   s.messages.some(v=>!rec(v)||!id(v.id)) || new Set(s.messages.map(v=>v.id)).size !== s.messages.length)
   return state('transcript_snapshot_unproven');
 const m = s.messages.find(v => v.id === messageId);
 if (m && (m.role !== 'user' || m.creator_id !== senderId || !input(m.content) || hash(m.content) !== inputDigest ||
   (m.parts != null && (!Array.isArray(m.parts) || m.parts.length !== 0))))
   return state('original_input_unproven');
 if (row && m) return state('observations_overlap_recheck_original');
 if (row) return state('original_message_waiting_in_queue');
 if (!m) return state('original_message_location_unknown');
 if (s.state === 'approval_required') return state('original_message_recorded_human_step_pending');
 return state('original_message_recorded_execution_unproven');
}
