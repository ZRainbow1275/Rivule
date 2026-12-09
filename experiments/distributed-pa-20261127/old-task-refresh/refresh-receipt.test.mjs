import {inspectRefresh} from "./refresh-receipt.mjs";

const baseline = {
  surface:"board",
  task:{source:"assistant-sample",project:"demo",task:"known-01",run:"r1",branch:"b1",status:"进行中"},
  history:[{seq:1,event:"e-01"},{seq:2,event:"e-02"}]
};
const event=(seq)=>({seq,event:"e-0"+seq});
const after=(change={})=>({...baseline,...change});
const row=(kind,value)=>[kind,value];
const cases=[
 row("waiting_for_verification",{surface:"waiting"}),
 row("verification_not_completed",{surface:"unverified",http:403}),
 row("unknown_view",{surface:"unknown"}),
 row("task_not_visible",{surface:"board"}),
 row("incomplete_identity",after({task:{...baseline.task,branch:""}})),
 row("different_task",after({task:{...baseline.task,run:"r2"}})),
 row("different_task",after({task:{...baseline.task,source:"other-assistant"}})),
 row("history_unverified",after({history:[event(2),event(1)]})),
 row("history_unverified",after({history:[event(1),{seq:2,event:"e-01"}]})),
 row("history_window_unknown",after({history:[event(3),event(4)]})),
 row("prior_event_missing",after({history:[event(3)],historyComplete:true})),
 row("prior_event_missing",after({history:[event(1),event(3)]})),
 row("history_conflict",after({history:[{seq:1,event:"changed"},event(2)]})),
 row("status_changed_without_visible_event",after({task:{...baseline.task,status:"完成"}})),
 row("same_task_and_history_anchor",after()),
 row("same_task_and_history_anchor",after({history:[event(2)]})),
 row("same_task_with_new_history",after({history:[event(2),event(3)],task:{...baseline.task,status:"完成"}}))
];
for (const [kind,value] of cases) {
  const out=inspectRefresh(baseline, value);
  if (out.kind !== kind || out.action !== "read_only") throw new Error(JSON.stringify({kind,out,value}));
}
console.log(cases.length + " old-task refresh cases passed");
