import {bindMcpRead,describeMcpRead,projectMcpRead,reconcileMcpRead} from './mcp-readback-projection.mjs';

// One local read window for one already approved route + native task + dialect.
// Caller supplies transport facts. This module never initializes, sends or retries.
export function createMcpReadWindow(initial, {sessionBound=false}={}) {
  const pin = bindMcpRead(initial);
  if (!pin || (sessionBound && pin.mode !== 'legacy')) return null;
  let current = pin, pending = null, nextId = 0, row = null, read = 'not-checked';
  let phase = 'ready';
  const revoke = () => {
    pending = null; current = null; row = null; read = 'access-ended'; phase = 'revoked';
  };
  const snapshot = () => ({phase,read,row:row && {...row}});
  return Object.freeze({
    snapshot,
    open() {
      if (phase !== 'ready' || pending || nextId >= Number.MAX_SAFE_INTEGER) return null;
      const reference = ++nextId, ticket = Object.freeze({});
      pending = {ticket, reference};
      return {ticket, ...describeMcpRead(current,reference)};
    },
    receive(ticket, {httpStatus, receipt}={}) {
      // Drop late/cross-window deliveries without inspecting their body.
      if (!pending || pending.ticket !== ticket || phase !== 'ready') return 'ignored';
      const {reference} = pending;
      pending = null;
      if (httpStatus === 401 || httpStatus === 403) {
        revoke();
      } else if (httpStatus === 404 && sessionBound) {
        phase = 'needs-reconnect'; read = 'unavailable';
      } else if (httpStatus === 200) {
        ({row,read} = reconcileMcpRead(row,projectMcpRead(current,receipt,{route:current.route,reference})));
      } else {
        read = 'unavailable';
      }
      return 'handled';
    },
    disconnect() {
      if (phase !== 'ready') return;
      pending = null; phase = 'needs-reconnect'; read = 'unavailable';
    },
    reconnect(next) {
      if (phase !== 'needs-reconnect') return false;
      const b = bindMcpRead(next);
      if (!b || b.route !== pin.route || b.taskId !== pin.taskId || b.mode !== pin.mode) return false;
      current = b; phase = 'ready';
      // Last row stays historical until a new result passes reconciliation.
      return true;
    },
    revoke
  });
}
