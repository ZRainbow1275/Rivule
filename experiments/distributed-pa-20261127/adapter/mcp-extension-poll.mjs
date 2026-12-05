import {randomUUID} from 'node:crypto';
import {bindMcpRead, describeMcpRead, projectMcpRead, reconcileMcpRead} from './mcp-readback-projection.mjs';

const integer = Number.isSafeInteger;
const time = n => integer(n) && n >= 0 && n <= 8_640_000_000_000_000;
const terminal = row => ['completed','failed','cancelled'].includes(row?.status);
const FALLBACK_MS = 5_000;

// Pure local observer; the caller owns authorized transport and request deadlines.
// The checkpoint is a local, separately scoped record, never a board response.
export function openExtensionObserver({scope, authority, now, checkpoint = null, deadlineMs = 15_000}) {
  if (!scope) return null;
  const {route, taskId, epoch} = scope;
  const valid = a => a?.route === route && a?.epoch === epoch &&
    typeof epoch === 'string' && epoch.length > 0 && a?.allowRead === true;
  const binding = bindMcpRead({...scope, mode:'extension'});
  if (!binding || !valid(authority) || !time(now) || !time(deadlineMs) ||
      deadlineMs < 1 || now + deadlineMs > 8_640_000_000_000_000) return null;
  if (checkpoint && (checkpoint.route !== scope.route || checkpoint.taskId !== scope.taskId ||
      checkpoint.epoch !== scope.epoch || !time(checkpoint.nextAt) || !time(checkpoint.highTime) ||
      checkpoint.highTime > now || !time(checkpoint.interval) || !time(now + checkpoint.interval))) return null;
  let row = checkpoint?.row ?? null, highTime = now, nextAt = checkpoint?.nextAt ?? now;
  let interval = checkpoint?.interval ?? FALLBACK_MS;
  let inflight = null, read = row ? 'prior-record' : 'not-observed';
  const allowed = valid;
  const clock = n => {
    if (!time(n) || n < highTime || !time(n + deadlineMs) || !time(n + interval)) return false;
    highTime = n; return true;
  };
  const board = a => allowed(a) ? {
    status: row?.status ?? null, artifact: row?.artifact ?? 'none', read,
    nextAt: terminal(row) ? null : nextAt
  } : null;
  const snapshot = a => allowed(a) ? {
    route, taskId, epoch, nextAt, highTime, interval, row:row && {...row}
  } : null;

  function begin(a, n) {
    if (!allowed(a) || !clock(n) || terminal(row) || n < nextAt) return null;
    if (inflight && n < inflight.expiresAt) return null;
    if (inflight) read = 'read-unavailable';
    // The next lookup has a fresh RPC ID. It is always the original task.
    const id = randomUUID();
    const token = Object.freeze({});
    inflight = {id,token,expiresAt:n+deadlineMs};
    nextAt = n + interval;
    return {token,...describeMcpRead(binding,id)};
  }

  function settle(a, n, token, receipt) {
    if (!allowed(a) || !inflight || token !== inflight.token || !clock(n))
      return false;
    const request = inflight;
    inflight = null;
    if (n >= request.expiresAt) {
      read = 'read-unavailable';
      nextAt = Math.max(nextAt,n);
      return false;
    }
    const evidence = projectMcpRead(binding, receipt, {route,reference:request.id});
    const result = reconcileMcpRead(row,evidence);
    row = result.row;
    read = result.read;
    if (result.read === 'observed') {
      const suggested = receipt.result.pollIntervalMs ?? FALLBACK_MS;
      const safeInterval = time(suggested) && time(n + Math.max(100,suggested)) ? Math.max(100,suggested) : interval;
      interval = safeInterval;
      nextAt = n + interval;
    }
    return result.read === 'observed';
  }
  return Object.freeze({board,snapshot,begin,settle});
}
