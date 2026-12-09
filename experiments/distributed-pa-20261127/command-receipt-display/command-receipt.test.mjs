import {presentCommand} from "./command-receipt.mjs";

const original={id:"discord:synthetic-event",source:"synthetic-pa",context:"synthetic-run/branch/thread"};
const proof=(state, extra={}, rr={})=>({
  kind:"command",confirmed:true,source:original.source,context:original.context,
  receipt:{command_id:original.id,state,...rr},...extra
});
const ack=(outcome)=>({command_id:original.id,source:original.source,context:original.context,
  outcome,basis:"source_report_only",verified:true});
const cases=[
  ["入队待核对",{kind:"admission-timeout"}],
  ["这是通知回执",{kind:"provider-delivery",accepted:true}],
  ["没有对上原指令",proof("pending",{confirmed:false})],
  ["没有对上原指令",proof("pending",{source:"other-pa"})],
  ["没有对上原指令",proof("pending",{context:"other-run/branch/thread"})],
  ["没有对上原指令",proof("pending",{},{command_id:"qq:another-event"})],
  ["已入队，待助手领取",proof("pending",{},{source_woken:false,execution:"not_started"})],
  ["已入队，待助手领取",proof("pending",{},{duplicate:true,source_woken:false})],
  ["助手已领取，等待回报",proof("claimed",{now:999,claimUntil:1000},{execute:false})],
  ["已领取，当前状态待核对",proof("claimed")],
  ["原领取超时，结果待核对",proof("claimed",{now:1000,claimUntil:1000})],
  ["结果待核对",proof("unknown")],
  ["已到期，本次未领取",proof("expired")],
  ["需核对助手回报",proof("completed",{},{duplicate:true})],
  ["助手报告已完成",proof("completed",{},{execution_confirmed_by:"source_report_only"})],
  ["助手报告已完成",proof("completed",{confirmedAck:ack("completed")},{duplicate:true})],
  ["需核对助手回报",proof("completed",{confirmedAck:{...ack("completed"),command_id:"old"}})],
  ["助手报告已拒绝",proof("rejected",{confirmedAck:ack("rejected")})],
  ["结果待核对",proof("unrecognized")]
];
for (const [label,observation] of cases){
  const result=presentCommand(original,observation);
  if (result.label!==label || result.sendAgain!==false || result.changesTaskStatus!==false
      || result.artifactVerified===true) throw Error(JSON.stringify({label,result}));
  for (const x of Object.values(original)) if (JSON.stringify(result).includes(x)) throw Error("unexpected identifier");
}
console.log(cases.length+" command-receipt display cases passed");
