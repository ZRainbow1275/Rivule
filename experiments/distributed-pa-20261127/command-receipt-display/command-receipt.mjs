/**
 * Offline display projection, not a new transport or authentication flow.
 * "confirmed" below means the local owner runtime matched an original command
 * with its stored source/context. User-visible text contains no payload/IDs.
 */
function presentCommand(original, observation) {
  const show = (label, next = "wait", extra = {}) => ({
    label, next, sendAgain: false, changesTaskStatus: false, ...extra
  });
  if (observation?.kind === "admission-timeout") return show("入队待核对", "verify_original");
  if (observation?.kind === "provider-delivery") return show("这是通知回执", "look_for_command_receipt");
  if (!original?.id || !original?.source || !original?.context ||
      observation?.confirmed !== true || !observation.receipt ||
      observation.receipt.command_id !== original.id || observation.source !== original.source ||
      observation.context !== original.context) {
    return show("没有对上原指令", "verify_original");
  }
  const r = observation.receipt;
  const ack = observation.confirmedAck;
  const matchesReport = ack?.command_id === original.id && ack?.source === original.source &&
    ack?.context === original.context && ack?.outcome === r.state &&
    ack?.basis === "source_report_only" && ack?.verified === true;
  const reported = r.execution_confirmed_by === "source_report_only" || matchesReport;
  switch (r.state) {
    case "pending":
      return show("已入队，待助手领取");
    case "claimed":
      if (!Number.isFinite(observation.now) || !Number.isFinite(observation.claimUntil)) {
        return show("已领取，当前状态待核对", "verify_original");
      }
      return observation.now >= observation.claimUntil
        ? show("原领取超时，结果待核对", "verify_original")
        : show("助手已领取，等待回报");
    case "unknown":
      // A lapsed claim has no ACK and can still receive its first report.
      // A stored source report of unknown already concluded the ACK path.
      return reported
        ? show("助手报告结果未确认", "inspect_original_evidence", {basis: "source_report_only", artifactVerified: false})
        : show("结果待核对", "verify_original");
    case "expired":
      return show("已到期，本次未领取", "verify_original");
    case "completed":
    case "rejected": {
      // Duplicate/replayed state may omit attribution; only a verified
      // previously stored acknowledgment may supply it.
      if (!reported) return show("需核对助手回报", "verify_original");
      return show(r.state === "completed" ? "助手报告已完成" : "助手报告已拒绝",
        "inspect_result", {basis: "source_report_only", artifactVerified: false});
    }
    default:
      return show("结果待核对", "verify_original");
  }
}

export {presentCommand};
