const statuses = new Set(['working','input_required','completed','failed','cancelled']);
const profile = Object.freeze({legacy:'2025-11-25',extension:'2026-07-28'});
const extension = 'io.modelcontextprotocol/tasks';
const own = (x,k) => Object.hasOwn(x,k);
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const token = x => typeof x === 'string' && x.length > 0 && x.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(x);
const ms = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(s) ? Date.parse(s) : NaN;
const term = s => s === 'completed' || s === 'failed' || s === 'cancelled';
const rpcID = x => token(x) || Number.isSafeInteger(x);

// These descriptors are for a local, already authorized "get existing task"
// adapter. Creation, enumeration and mutation are deliberately absent.
export function bindMcpRead({route,taskId,mode,negotiatedVersion,serverCapabilities}){
  if (!token(route) || !token(taskId) || !obj(serverCapabilities)) return null;
  if (mode==='legacy' && negotiatedVersion===profile.legacy && obj(serverCapabilities.tasks))
    return Object.freeze({route,taskId,mode});
  if (mode==='extension' && negotiatedVersion===profile.extension && obj(serverCapabilities.extensions) && obj(serverCapabilities.extensions[extension]))
    return Object.freeze({route,taskId,mode});
  return null;
}
export function describeMcpRead(binding,reference){
  if (!binding || !rpcID(reference)) return null;
  const {mode,taskId}=binding;
  if (!token(taskId) || !own(profile,mode)) return null;
  // Descriptor is transient; never serialize this on a board, logs, or chat.
  const headers=mode==='extension'?{'Mcp-Method':'tasks/get','Mcp-Name':taskId}:{};
  return {headers,request:{jsonrpc:'2.0',id:reference,method:'tasks/get',params:{taskId}}};
}
export function projectMcpRead(binding,receipt,{route,reference}){
  if (!binding || !token(route) || route!==binding.route || !rpcID(reference))
    return {kind:'wrong-route'};
  if (!obj(receipt) || receipt.jsonrpc!=='2.0' || receipt.id!==reference ||
      (own(receipt,'error')===own(receipt,'result')))
    return {kind:'invalid-receipt'};
  // The absence of a row (including expiry) never determines execution.
  if (own(receipt,'error')) return {kind:'read-unavailable'};
  const t=receipt.result;
  if (!obj(t) || t.taskId!==binding.taskId || !statuses.has(t.status))
    return {kind:'wrong-task-or-shape'};
  const creation=ms(t.createdAt), update=ms(t.lastUpdatedAt);
  if (!Number.isFinite(creation) || !Number.isFinite(update) || update<creation)
    return {kind:'wrong-task-or-shape'};
  if (binding.mode==='legacy'){
    if (!own(t,'ttl') || own(t,'ttlMs') || own(t,'resultType') || own(t,'result') || own(t,'inputRequests'))
      return {kind:'wrong-dialect'};
  } else if (binding.mode==='extension'){
    if (!own(t,'ttlMs') || own(t,'ttl') || t.resultType!=='complete') return {kind:'wrong-dialect'};
    if ((t.status==='completed' && !obj(t.result)) ||
        (t.status==='failed' && !obj(t.error)) ||
        (t.status==='input_required' && !obj(t.inputRequests)))
      return {kind:'wrong-task-or-shape'};
  } else return {kind:'wrong-dialect'};
  const ttl=binding.mode==='legacy'?t.ttl:t.ttlMs;
  if (ttl!==null && (!Number.isSafeInteger(ttl) || ttl<0)) return {kind:'wrong-task-or-shape'};
  const artifact=t.status!=='completed'?'none':binding.mode==='legacy'?'separate-read-unverified':
    t.result.isError===true?'tool-reported-error':'present-not-reviewed';
  // No IDs, native identities, text, URLs, payloads, errors or input prompts.
  return {kind:'read',row:{status:t.status,creation,update,artifact}};
}
export function reconcileMcpRead(previous,evidence){
  if (evidence?.kind!=='read') return {row:previous??null,read:'unavailable'};
  const next=evidence.row;
  if (previous && (previous.creation!==next.creation || next.update<previous.update ||
      (term(previous.status) && previous.status!==next.status) ||
      (next.update===previous.update && (next.status!==previous.status || next.artifact!==previous.artifact))))
    return {row:previous,read:'conflicting-snapshot'};
  return {row:next,read:'observed'};
}
