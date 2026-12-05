// Source-pinned Dify Agent Run Server observer; no network or dispatch.
const STATUS = new Set(["running", "succeeded", "failed", "cancelled"]);
const IDENTITY = ["installation", "workspace", "application", "runId"];
export function observeDifyRun(previous, binding, reply) {
  if (!binding || !reply || !IDENTITY.every(k =>
      typeof binding[k] === "string" && binding[k].length && binding[k] === reply[k] &&
      (!previous || previous[k] === binding[k]))) return previous;
  if (!Number.isSafeInteger(reply.poll) || reply.poll < 1 ||
      reply.poll <= (previous?.poll ?? 0) || previous?.terminal) return previous;
  const base = {installation: binding.installation, workspace: binding.workspace,
    application: binding.application, runId: binding.runId, poll: reply.poll,
    providerStatus: previous?.providerStatus ?? null, terminal: false};
  if (reply.http === 404) return {...base, check: "record_unavailable"};
  if (reply.http !== 200) return {...base, check: "read_failed"};
  if (reply.body?.run_id !== binding.runId || !STATUS.has(reply.body?.status))
    return {...base, check: "unverified_reply"};
  const providerStatus = reply.body.status;
  return {...base, providerStatus, terminal: providerStatus !== "running",
    check: providerStatus === "running" ? "execution_unconfirmed" : "terminal_recorded"};
}
