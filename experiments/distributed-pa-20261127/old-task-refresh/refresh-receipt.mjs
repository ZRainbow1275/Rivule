const keyFields = ["source","project","task","run","branch"];
const nonempty = (s) => typeof s === "string" && s.trim() === s && s.length > 0;
const validRow = (row) => row && Number.isSafeInteger(row.seq) && row.seq > 0 && nonempty(row.event);
const validWindow = (entries) => Array.isArray(entries) && entries.length > 0 &&
  entries.every((row, i) => validRow(row) && (!i || row.seq > entries[i - 1].seq)) &&
  new Set(entries.map((row) => row.event)).size === entries.length;

/** Offline acceptance aid. Inputs are observations, not API calls or identity diagnostics. */
function inspectRefresh(before, after) {
  const action = "read_only";
  const result = (kind, next) => ({kind, next, action});
  if (after?.surface === "waiting") return result("waiting_for_verification", "use_original_discord_or_open_replay");
  if (after?.surface === "unverified") return result("verification_not_completed", "record_visible_prompt_without_credentials");
  if (after?.surface !== "board") return result("unknown_view", "observe_board_or_offer_replay");
  if (!after.task) return result("task_not_visible", "check_current_filter_or_open_known_task");
  if (before?.surface !== "board" || !before.task || !keyFields.every((f) => nonempty(before.task[f]) && nonempty(after.task[f]))) {
    return result("incomplete_identity", "inspect_source_task_run_branch");
  }
  if (!keyFields.every((f) => before.task[f] === after.task[f])) return result("different_task", "return_to_the_same_task");
  if (!validWindow(before.history) || !validWindow(after.history) ||
      !nonempty(before.task.status) || !nonempty(after.task.status)) {
    return result("history_unverified", "keep_the_result_unconfirmed");
  }
  const last = before.history.at(-1);
  const at = after.history.findIndex(x => x.seq === last.seq && x.event === last.event);
  if (at < 0) {
    const bracketed = last.seq >= after.history[0].seq && last.seq <= after.history.at(-1).seq;
    return result((after.historyComplete === true || bracketed) ? "prior_event_missing" : "history_window_unknown", "check_original_history_without_resending");
  }
  for (const row of before.history) {
    if (row.seq < after.history[0].seq) continue;
    if (!after.history.slice(0,at + 1).some(x => x.seq === row.seq && x.event === row.event)) {
      return result("history_conflict", "check_original_history_without_resending");
    }
  }
  if (at < after.history.length - 1) return result("same_task_with_new_history", "record_new_events_separately");
  if (after.task.status !== before.task.status) return result("status_changed_without_visible_event", "check_status_and_history");
  return result("same_task_and_history_anchor", "close_read_only_check");
}

export {inspectRefresh};
