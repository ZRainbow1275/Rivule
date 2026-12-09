import {presentCommand} from "./command-receipt.mjs";
const target={id:"discord:demo-command-01",source:"demo-assistant",context:"demo/project/task/r1/b1"};
const row=(state,extra={},evidence={})=>({
  kind:"command",confirmed:true,source:target.source,context:target.context,
  receipt:{command_id:target.id,state,...evidence},...extra
});
const stages=[
 {key:"queued",tab:"01 入队",o:row("pending",{},{source_woken:false,execution:"not_started"}),next:"等助手领取",detail:"原指令已入队，助手尚未领取。"},
 {key:"claimed",tab:"02 领取",o:row("claimed",{now:100,claimUntil:200}),next:"等助手回报",detail:"原助手在有效期内领取；本条任务的状态仍独立记录。"},
 {key:"uncertain",tab:"03 待核",o:row("unknown"),next:"核对原指令",detail:"领取期限已过。查看同一条记录，不重新派发。"},
 {key:"reported",tab:"04 回报",o:row("completed",{},{execution_confirmed_by:"source_report_only"}),next:"交付物待验",detail:"已收到同一条指令的助手回报。产物还没有单独验收。"}
];
const escape=(s)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
function createPreview(){
  const s=stages.map(stage=>({...stage,display:presentCommand(target,stage.o)}));
  if(s.some(x=>x.display.sendAgain || x.display.changesTaskStatus)) throw Error("invalid projection for a display-only demo");
  const ids=s.map(x=>'<input type="radio" name="step" id="r-'+x.key+'"'+(x.key==="queued"?' checked':'')+'>').join("");
  const tabs=s.map(x=>'<label for="r-'+x.key+'">'+escape(x.tab)+'</label>').join("");
  const compact={"已入队，待助手领取":"已入队","助手已领取，等待回报":"助手已领取","结果待核对":"进度待核对"};
  const panels=s.map(x=>'<article id="p-'+x.key+'" aria-labelledby="h-'+x.key+'"><p class="source">示例助手 · 同一条指令</p><h2 id="h-'+x.key+'">'+escape(compact[x.display.label]??x.display.label)+'</h2><p class="next">'+escape(x.next)+'</p><details><summary>查看证据</summary><p>'+escape(x.detail)+'</p></details></article>').join("");
  const switchers=s.map(x=>'#r-'+x.key+':checked~.panels #p-'+x.key+'{display:block}#r-'+x.key+':checked~.steps label[for="r-'+x.key+'"]{background:#234944;color:#fff}#r-'+x.key+':focus-visible~.steps label[for="r-'+x.key+'"]{outline:2px solid #754924;outline-offset:3px}').join("");
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'"><title>Rivule｜同一条指令</title><style>'+
  ':root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#f7f5ef;color:#203b37;font:16px/1.55 system-ui,sans-serif}main{width:min(100% - 28px,652px);margin:clamp(20px,10vh,104px) auto}header{display:flex;justify-content:space-between;align-items:center}header strong{font:700 28px Georgia,serif}header span,.source{color:#78462d;font-size:.82rem;font-weight:650}h1{font-size:clamp(2rem,7vw,3.3rem);letter-spacing:-.06em;margin:24px 0 12px;line-height:1.14}fieldset{margin:20px 0;padding:0;border:0;min-width:0;position:relative}legend{padding:0;margin:0 0 10px;font-weight:650;font-size:.9rem}.steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}.steps label{cursor:pointer;display:grid;place-items:center;min-height:46px;border:1px solid #c7d3cb;border-radius:10px;font-size:.88rem;white-space:nowrap}.steps label:hover{border-color:#234944}input[type=radio]{position:absolute;clip-path:inset(50%);width:1px;height:1px}.panels article{display:none;margin-top:14px;padding:clamp(16px,5vw,28px);border:1px solid #cad5cb;border-radius:18px;background:#fffefa;box-shadow:0 10px 30px #203b3710}.source{margin:0 0 6px}h2{font-size:clamp(1.30rem,5.5vw,2rem);margin:0;line-height:1.3}.next{margin:10px 0 0;color:#324944}details{margin:16px 0 0;border-top:1px solid #e0e5dc;padding-top:12px;font-size:.89rem}details p{margin:6px 0 0}@media(max-width:370px){.steps label{font-size:.75rem}.steps{gap:4px}}'+switchers+'</style></head><body><main><header><strong>rivule.</strong><span>离线演示</span></header><h1>同一条指令。</h1><p>查看这一条指令的变化。</p><fieldset><legend>选择演示步骤</legend>'+
  ids+'<div class="steps">'+tabs+'</div><div class="panels">'+panels+'</div></fieldset></main></body></html>\n';
}

process.stdout.write(createPreview());
