'use strict';
const A=require('node:assert/strict'),{readFileSync}=require('node:fs'),vm=require('node:vm');
const html=readFileSync(process.argv[2]??'Rivule-调度看板演练.html','utf8');
A(html.includes("default-src 'none'"));
const run=html.match(/<script>([\s\S]+)<\/script>/)[1];
const elem=()=>({children:[],attrs:{},append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x},setAttribute(k,v){this.attrs[k]=v}});
const elements=Object.fromEntries(['scenario','steps','clock','caption','cn','foreign','join','first-heading','second-heading','sync-rail','skill-rail','access-rail','settled-rail','dispatch-rail','reviewed-rail','egress-rail','closure-rail','receipt-rail','access-lock','lanes','wiro-arena','wiro-heading','wiro-rail','review-arena','review-worklist','review-next','review-lock','wait-arena','wait-rail','zero-arena','zero-rail','dify-arena','dify-rail','trace-arena','trace-rail','agno-arena','agno-rail','coze-arena','coze-rail','conflict-arena','field-chain','conflict-rail','windmill-arena','windmill-rail','langflow-arena','langflow-rail','gumloop-arena','gumloop-rail','region-arena','region-rail','provider-preflight-arena','provider-preflight-rail','nod-arena','nod-rail','pool-arena','pool-rail'].map(x=>[x,elem()]));
vm.runInNewContext(run,{document:{getElementById:x=>elements[x],createElement:elem},structuredClone});
const check=(step,cn,us,merge)=>{
 elements.steps.children[step].onclick();
 for(const [group,want] of [['cn',cn],['foreign',us],['join',merge]])A.equal(elements[group].children[0].className,want);
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
};
check(2,'needs_review','leased','blocked');check(3,'needs_review','accepted','blocked');
matchMergeDependency('foreign','已验收');
check(4,'reported','accepted','blocked');check(5,'accepted','accepted','ready');
elements.scenario.onchange({target:{value:'muse'}});
A.equal(elements.foreign.children.length,2);A(elements.steps.children[5].textContent.includes('验收完成'));
elements.steps.children[5].onclick();A.equal(elements.join.children[0].className,'accepted');
elements.scenario.onchange({target:{value:'viktor'}});
check(0,'running','ready','blocked');check(1,'needs_review','ready','blocked');check(2,'needs_review','ready','blocked');check(3,'needs_review','accepted','blocked');
A.equal(elements['first-heading'].textContent,'Viktor · 海外');
A.equal(elements.cn.children[0].children[1].textContent,'待补充资料');
const rails=elements['sync-rail'];
A(rails.hidden);
elements.scenario.onchange({target:{value:'coordinator'}});
function syncStep(step,revA,revB,permit,task,merge){
 check(step,task,'ready',merge);
 A.equal(rails.hidden,false);
 A.equal(rails.children[0].children[2].textContent,'修订 '+revA);
 A.equal(rails.children[1].children[2].textContent,'修订 '+revB);
 A.equal(rails.children[2].children[1].textContent,permit+' 次');
 A.equal(rails.children[0].attrs['data-kind'],revA===revB?'steady':'lag');
}
syncStep(0,4,4,0,'leased','blocked');syncStep(1,4,5,1,'leased','blocked');syncStep(2,4,8,1,'leased','blocked');
syncStep(3,8,8,1,'accepted','ready');syncStep(4,8,8,1,'accepted','ready');syncStep(1,4,5,1,'leased','blocked');
A.equal(elements['first-heading'].textContent,'窗口 A · 当前任务');
elements.scenario.onchange({target:{value:'qwen'}});A(rails.hidden);A.equal(rails.children.length,0);
const skill=elements['skill-rail'];
A(skill.hidden);
elements.scenario.onchange({target:{value:'skill'}});
for(const [i,state,runs,n,task,merge] of [[0,'已识别',0,'未生成','leased','blocked'],[1,'待批准',0,'未生成','leased','blocked'],
 [2,'待重新审核',0,'未生成','leased','blocked'],[3,'待验收',1,'2 条','reported','blocked'],[4,'已验收',1,'2 条','accepted','ready']]){
 check(i,task,'ready',merge);A(!skill.hidden);A(rails.hidden);
 A.equal(skill.children[0].children[1].textContent,state);
 A.equal(skill.children[1].children[1].textContent,runs+' 次');A.equal(skill.children[2].children[1].textContent,n);
}
check(2,'leased','ready','blocked');
A.equal(skill.children[0].attrs['data-kind'],'lag');
A.equal(skill.children[1].children[2].textContent,'旧批准仍未使用');
elements.scenario.onchange({target:{value:'muse'}});A(skill.hidden);A.equal(skill.children.length,0);
elements.scenario.onchange({target:{value:'mcpPostRun'}});
for(const [i,label,rev,state] of [[0,'原单已交',7,'blocked'],[1,'发现新版',7,'blocked'],
 [2,'替换件被拒',7,'blocked'],[3,'核回原件',7,'blocked'],[4,'验收通过',8,'ready'],[1,'发现新版',7,'blocked']]){
 check(i,state==='ready'?'accepted':'reported','ready',state);
 A(!skill.hidden);A.equal(skill.children[0].children[1].textContent,label);
 A.equal(skill.children[1].children[1].textContent,'1 次');
 A.equal(skill.children[2].children[2].textContent,state==='ready'?'原件已验收':'合稿仍锁定');
 A(elements.clock.textContent.startsWith('记录修订 '+rev+' ·'));
}
elements.scenario.onchange({target:{value:'mcpFence'}});
for(const [i,label,rev,state] of [[0,'待核原件',7,'blocked'],[1,'独立任务已验',12,'blocked'],
 [2,'原件已核对',12,'blocked'],[3,'原件已验收',13,'ready'],[1,'独立任务已验',12,'blocked']]){
 check(i,state==='ready'?'accepted':'reported',i===0?'ready':'accepted',state);
 A(!skill.hidden);A.equal(skill.children[0].children[1].textContent,label);
 A.equal(skill.children[1].children[1].textContent,'1 次');
 A.equal(skill.children[2].children[2].textContent,state==='ready'?'原件已验收':'合稿仍锁定');
 A(elements.clock.textContent.startsWith('记录修订 '+rev+' ·'));
}
elements.scenario.onchange({target:{value:'skill'}});
check(2,'leased','ready','blocked');A.equal(skill.children[1].children[2].textContent,'旧批准仍未使用');
elements.scenario.onchange({target:{value:'muse'}});A(skill.hidden);A.equal(skill.children.length,0);
const access=elements['access-rail'];
A(access.hidden);
elements.scenario.onchange({target:{value:'access'}});
check(0,'running','ready','blocked');
A.equal(access.children[0].children[1].textContent,'已授权');
for(const i of [1,2,3]){
 elements.steps.children[i].onclick();
 A(elements.lanes.hidden);A(!elements['access-lock'].hidden);
 A.equal(access.children[0].children[2].textContent,'卡片已隐藏');
 A(elements.clock.textContent.startsWith('窗口 A 无可见修订'));
 for(const group of ['cn','foreign','join'])A.equal(elements[group].children.length,0);
 A.equal(access.children[2].children[1].textContent,i===1?'待验收':'已验收');
}
check(4,'reported','accepted','blocked');
A(!elements.lanes.hidden);A(elements['access-lock'].hidden);A(!access.hidden);
A.equal(access.children[0].children[1].textContent,'新授权 · 已同步');
elements.scenario.onchange({target:{value:'qwen'}});A(access.hidden);A.equal(access.children.length,0);
const settled=elements['settled-rail'];
A(settled.hidden);
elements.scenario.onchange({target:{value:'settled'}});
check(0,'reported','ready','blocked');check(1,'accepted','running','blocked');
const oldRevision=elements.clock.textContent.split(' · ')[0];
check(2,'accepted','running','blocked');
A.equal(elements.clock.textContent.split(' · ')[0],oldRevision);
A.equal(settled.children[1].children[1].textContent,'已拒绝');
check(3,'accepted','accepted','ready');
elements.scenario.onchange({target:{value:'qwen'}});
A(settled.hidden);A.equal(settled.children.length,0);
const dispatch=elements['dispatch-rail'];
A(dispatch.hidden);
elements.scenario.onchange({target:{value:'dispatch'}});
check(0,'ready','ready','blocked');A.equal(dispatch.children.length,4);
A.equal(dispatch.children[1].children[1].textContent,'地区不符');
check(1,'ready','leased','blocked');A.equal(dispatch.children[0].children[1].textContent,'正在占用');
check(2,'ready','leased','blocked');A.equal(dispatch.children[2].children[1].textContent,'可供主 Agent 选择');
check(3,'leased','leased','blocked');A.equal(dispatch.children[0].children[2].textContent,'尚未获得派送许可');
elements.scenario.onchange({target:{value:'qwen'}});
A(dispatch.hidden);A.equal(dispatch.children.length,0);
const reviewed=elements['reviewed-rail'];
A(reviewed.hidden);
elements.scenario.onchange({target:{value:'reviewed'}});
A(elements.caption.textContent.includes('预算变了'));
check(0,'leased','ready','blocked');const before=elements.clock.textContent.split(' · ')[0];
check(1,'leased','ready','blocked');A.equal(elements.clock.textContent.split(' · ')[0],before);
A.equal(reviewed.children[1].children[2].textContent,'模拟派送 0 次');
check(2,'leased','running','blocked');A.equal(reviewed.children[2].children[1].textContent,'执行中');
check(3,'ready','running','blocked');A.equal(reviewed.children[0].children[1].textContent,'租约已到期');
check(4,'submitting','running','blocked');A.equal(reviewed.children[1].children[2].textContent,'模拟派送 1 次');
check(1,'leased','ready','blocked');A(!reviewed.hidden);
elements.scenario.onchange({target:{value:'qwen'}});A(reviewed.hidden);A.equal(reviewed.children.length,0);
function matchMergeDependency(group,expected){
 const task=elements[group].children[0];
 const [title,status]=task.children.map(x=>x.textContent);
 A.equal(status,expected);
 A(elements.join.children[0].children.some(x=>x.textContent==='前置：'+title+' · '+expected));
 A.equal(elements.join.children[0].children[1].textContent,'等待前置验收');
}
const egress=elements['egress-rail'];A(egress.hidden);
elements.scenario.onchange({target:{value:'egress'}});
check(0,'submitting','ready','blocked');A.equal(egress.children[0].children[1].textContent,'已登记');
check(1,'submitting','ready','blocked');A.equal(elements.cn.children[0].children[1].textContent,'已登记 · 未发送');
A.equal(egress.children[0].children[1].textContent,'发送前拦截');
check(2,'submitting','submitting','blocked');A.equal(egress.children[2].children[1].textContent,'有模拟回执');
check(3,'submitting','submitting','blocked');A.equal(egress.children[2].children[2].textContent,'沿用原尝试，仅核回执');
A.match(elements.caption.textContent,/没有发第二次/);
matchMergeDependency('cn','已登记 · 未发送');matchMergeDependency('foreign','有模拟回执 · 待验收');
check(0,'submitting','ready','blocked');A.equal(egress.children[2].children[1].textContent,'未开始');
elements.scenario.onchange({target:{value:'qwen'}});A(egress.hidden);A.equal(egress.children.length,0);
const closure=elements['closure-rail'];A(closure.hidden);
elements.scenario.onchange({target:{value:'closure'}});
check(0,'submitting','submitting','blocked');A.equal(closure.children[2].children[1].textContent,'结果未知');
check(1,'ready','submitting','blocked');A.equal(closure.children[0].children[1].textContent,'已关闭 · 未发送');
check(2,'leased','submitting','blocked');A.equal(closure.children[1].children[1].textContent,'已重新领取');
check(3,'submitting','submitting','blocked');A.equal(closure.children[1].children[1].textContent,'有模拟回执');
A.match(elements.caption.textContent,/不自动重发/);
matchMergeDependency('cn','有模拟回执 · 待验收');matchMergeDependency('foreign','结果未知 · 不重发');
check(0,'submitting','submitting','blocked');matchMergeDependency('cn','已登记 · 未发送');matchMergeDependency('foreign','结果未知 · 不重发');
elements.scenario.onchange({target:{value:'qwen'}});A(closure.hidden);A.equal(closure.children.length,0);
const receipt=elements['receipt-rail'];A(receipt.hidden);
elements.scenario.onchange({target:{value:'receipt'}});
check(0,'submitting','submitting','blocked');
check(1,'needs_review','submitting','blocked');const expired=elements.clock.textContent.split(' · ')[0];
check(2,'needs_review','submitting','blocked');A.equal(elements.clock.textContent.split(' · ')[0],expired);
check(3,'needs_review','submitting','blocked');A.equal(receipt.children[0].children[1].textContent,'已记回原单');
A.equal(receipt.children[2].children[1].textContent,'2 单');
A.match(elements.caption.textContent,/继续等待产物验收/);
matchMergeDependency('cn','回执已入账 · 待人工核对');matchMergeDependency('foreign','结果未知 · 不重发');
check(2,'needs_review','submitting','blocked');A.equal(receipt.children[0].children[1].textContent,'找到原模拟回执');
elements.scenario.onchange({target:{value:'qwen'}});A(receipt.hidden);A.equal(receipt.children.length,0);
elements.scenario.onchange({target:{value:'artifact'}});
check(0,'needs_review','submitting','blocked');A.equal(receipt.children[0].children[1].textContent,'只有接收回执');
check(1,'reported','submitting','blocked');matchMergeDependency('cn','已交稿 · 待验收');
check(2,'accepted','submitting','blocked');matchMergeDependency('cn','原产物已验收');matchMergeDependency('foreign','结果未知 · 不重发');
const acceptedRev=elements.clock.textContent.split(' · ')[0];
check(3,'accepted','submitting','blocked');A.equal(elements.clock.textContent.split(' · ')[0],acceptedRev);
A.equal(receipt.children[0].children[1].textContent,'验收保留 · 无重复');A.equal(receipt.children[2].children[1].textContent,'2 单');
elements.scenario.onchange({target:{value:'qwen'}});A(receipt.hidden);A.equal(receipt.children.length,0);
const wiro=elements['wiro-rail'];
A.equal(elements['wiro-arena'].hidden,true);
elements.scenario.onchange({target:{value:'wiro'}});
A.equal(elements['wiro-arena'].hidden,false);A.equal(elements.lanes.hidden,true);
for(const [i,proof,review] of [
 [0,'原单仍在执行','未交稿'],[1,'平台代答，不是 Agent 交稿','未交稿'],
 [2,'原单仍无产物','未交稿'],[3,'先等证据对齐','未交稿'],[4,'核到原单产物','待验收']
]){
 elements.steps.children[i].onclick();
 A.equal(wiro.children[1].children[1].textContent,proof);
 A.equal(wiro.children[1].children[2].textContent,review);
 A.equal(wiro.children[2].children[1].textContent,'仍锁定');
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
}
elements.steps.children[0].onclick();
A.equal(wiro.children[0].children[2].textContent,'合并为 1 次原单核查');
elements.scenario.onchange({target:{value:'qwen'}});
A.equal(elements['wiro-arena'].hidden,true);A.equal(wiro.children.length,0);A.equal(elements.lanes.hidden,false);
const queue=elements['review-worklist'],afterQueue=elements['review-next'];
elements.scenario.onchange({target:{value:'reviewQueue'}});
A.equal(elements['review-arena'].hidden,false);A(elements.lanes.hidden);
A.deepEqual(queue.children.map(tile=>tile.children[1].textContent),['公开来源核对','独立编辑稿']);
A.equal(afterQueue.children[0].children[1].textContent,'1 项结果未知');
elements.steps.children[1].onclick();
A.equal(queue.children.length,0);A.equal(afterQueue.children.length,0);A.equal(elements['review-lock'].hidden,false);
elements.steps.children[2].onclick();A.equal(queue.children.length,2);A(elements['review-lock'].hidden);
elements.steps.children[3].onclick();A.equal(queue.children.length,1);
A.equal(afterQueue.children[1].children[1].textContent,'可以开始');
A.equal(afterQueue.children[2].children[1].textContent,'仍锁定');
elements.scenario.onchange({target:{value:'wiro'}});A(elements['review-arena'].hidden);A.equal(queue.children.length,0);
elements.scenario.onchange({target:{value:'qwen'}});A.equal(elements.lanes.hidden,false);
A.doesNotMatch(html,/[a-f0-9]{8}-bbbb-cccc-dddd-eeeeffff000[01]|only-this-session|task-nonce-test|forged result/);
const wait=elements['wait-rail'];
elements.scenario.onchange({target:{value:'waitCompare'}});
A(!elements['wait-arena'].hidden);A(elements.lanes.hidden);
A.equal(wait.children[0].children[1].textContent,'租约已到期');
for(const [i,label,next] of [
 [0,'仍在等待','保留原尝试'],[2,'送达结果未知','核对原回执，别重发'],
 [3,'找到本地回执','另一步记回原单'],[1,'租约已到期','先核对原尝试']
]){
 elements.steps.children[i].onclick();
 A.equal(wait.children[0].children[1].textContent,label);
 A.equal(wait.children[1].children[1].textContent,next);
 A.equal(wait.children[2].children[1].textContent,'仍锁定');
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
}
elements.scenario.onchange({target:{value:'qwen'}});A(elements['wait-arena'].hidden);A.equal(wait.children.length,0);A(!elements.lanes.hidden);
const zero=elements['zero-rail'];
elements.scenario.onchange({target:{value:'boundedZero'}});
A(!elements['zero-arena'].hidden);A(elements.lanes.hidden);
A.equal(zero.children[0].children[1].textContent,'查完 · 零命中');
for(const [i,status,proof,brief] of [
 [0,'找不到原件','没有可核对的报告','仍锁定'],[1,'检索没做完','范围还未查全','仍锁定'],
 [2,'查完 · 零命中','待主 Agent 验收','仍锁定'],[3,'零命中已验收','只放行相关简报','可以开始']
]){
 elements.steps.children[i].onclick();
 A.equal(zero.children[0].children[1].textContent,status);
 A.equal(zero.children[0].children[2].textContent,i<2?'尚无可验收的结论':'已核对 3 份来源 · 0 命中');
 A.equal(zero.children[1].children[1].textContent,proof);
 A.equal(zero.children[1].children[2].textContent,'合稿仍锁定');
 A.equal(zero.children[2].children[1].textContent,brief);
}
elements.scenario.onchange({target:{value:'waitCompare'}});A(elements['zero-arena'].hidden);A.equal(zero.children.length,0);A(!elements['wait-arena'].hidden);
elements.scenario.onchange({target:{value:'wiroMedia'}});
A(!elements['wiro-arena'].hidden);A(elements.lanes.hidden);
A.equal(wiro.attrs['data-mode'],'media');
for(const [i,state,review] of [[0,'原件暂不可取','暂无可验收产物'],[1,'副本核对失败','暂无可验收产物'],[2,'核回原件','待验收']]){
 elements.steps.children[i].onclick();
 A.equal(wiro.children[0].children[1].textContent,state);
 A.equal(wiro.children[1].children[1].textContent,review);
 A.equal(wiro.children[2].children[1].textContent,'仍锁定');
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
}
elements.steps.children[3].onclick();A.equal(wiro.children.length,0);A.match(elements.caption.textContent,/授权已撤/);
elements.scenario.onchange({target:{value:'wiro'}});
A.equal(wiro.attrs['data-mode'],'signal');
A.equal(elements['wiro-heading'].textContent,'原单证据核对');
A.equal(wiro.children[1].children[1].textContent,'原单仍在执行');
elements.scenario.onchange({target:{value:'dify'}});
const dify=elements['dify-rail'];
A(!elements['dify-arena'].hidden);A(elements.lanes.hidden);
A.equal(dify.children[0].children[1].textContent,'等人工输入');
for(const [i,main,peer,merge] of [
 [0,'执行中','可以开始','仍锁定'],[1,'等人工输入','可以开始','仍锁定'],
 [2,'等人工输入','已验收','仍锁定'],[3,'已交稿 · 待验收','已验收','仍锁定'],
 [4,'已验收','已验收','可以开始'],[1,'等人工输入','可以开始','仍锁定']
]){
 elements.steps.children[i].onclick();
 A.deepEqual(dify.children.map(x=>x.children[1].textContent),[main,peer,merge]);
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
}
elements.scenario.onchange({target:{value:'wiroMedia'}});
A(elements['dify-arena'].hidden);A.equal(dify.children.length,0);
elements.scenario.onchange({target:{value:'musePool'}});
const pool=elements['pool-rail'];A(!elements['pool-arena'].hidden);A(elements.lanes.hidden);
for(const [i,expected] of [['已领取','待领','1 / 2'],['区域不符','待领','1 / 2'],['达到席位上限','待领','1 / 2'],['授权已撤','已领取','2 / 2'],['共享上限已到','已验收','2 / 2']].entries()){
 elements.steps.children[i].onclick();
 A.deepEqual(pool.children.map(x=>x.children[1].textContent),expected);
}
elements.scenario.onchange({target:{value:'dify'}});A(elements['pool-arena'].hidden);A.equal(pool.children.length,0);
elements.scenario.onchange({target:{value:'windmill'}});
const windmill=elements['windmill-rail'];
A(!elements['windmill-arena'].hidden);A(elements.lanes.hidden);
A.equal(windmill.children[0].children[1].textContent,'原单暂不可见');
for(const [i,original,peer] of [
 [0,'读权限不足','可以开始'],[1,'原单暂不可见','可以开始'],[2,'原单暂不可见','已验收'],
 [3,'核到原单 · 待验收','已验收'],[0,'读权限不足','可以开始']]){
 elements.steps.children[i].onclick();
 A.deepEqual(windmill.children.map(x=>x.children[1].textContent),[original,peer,'仍锁定']);
 A.match(windmill.children[2].children[2].textContent,/原单只派 1 次/);
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
}
elements.scenario.onchange({target:{value:'mcpFence'}});
A(elements['windmill-arena'].hidden);A.equal(windmill.children.length,0);
elements.scenario.onchange({target:{value:'trace'}});
const trace=elements['trace-rail'];
for(const [i,expected] of [[0,['发布整稿','待验收','查原单']],[1,['发布整稿','可以安排','查原单']],[2,['交付独立简报','可以安排']],[0,['发布整稿','待验收','查原单']]]){
 elements.steps.children[i].onclick();
 A.deepEqual(trace.children.map(x=>x.children[1].textContent),expected);
}
elements.scenario.onchange({target:{value:'windmill'}});
A(elements['trace-arena'].hidden);A.equal(trace.children.length,0);
elements.scenario.onchange({target:{value:'langflow'}});
const langflow=elements['langflow-rail'];
A(!elements['langflow-arena'].hidden);A(elements.lanes.hidden);
for(const [i,original,peer] of [[0,'原结果待验收','可以开始'],[1,'本次结果已丢弃','可以开始'],
 [2,'原单待核','已验收'],[3,'新部署不能替旧单','已验收'],[1,'本次结果已丢弃','可以开始']]){
 elements.steps.children[i].onclick();
 A.deepEqual(langflow.children.map(x=>x.children[1].textContent),[original,peer,'仍锁定']);
 A.match(langflow.children[2].children[2].textContent,/原单只派 1 次/);
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
}
elements.scenario.onchange({target:{value:'trace'}});
A(elements['langflow-arena'].hidden);A.equal(langflow.children.length,0);
elements.scenario.onchange({target:{value:'gumloop'}});
const gumloop=elements['gumloop-rail'];
A(!elements['gumloop-arena'].hidden);A(elements.lanes.hidden);
for(const [i,original,peer] of [[0,'原单已排队','可以开始'],[1,'原单去向未明','可以开始'],
 [2,'会话有原单','已验收'],[3,'两处读数重叠','已验收'],[1,'原单去向未明','可以开始']]){
 elements.steps.children[i].onclick();
 A.deepEqual(gumloop.children.map(x=>x.children[1].textContent),[original,peer,'仍锁定']);
 A.match(gumloop.children[2].children[2].textContent,/原单只派 1 次/);
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
}
elements.scenario.onchange({target:{value:'langflow'}});
A(elements['gumloop-arena'].hidden);A.equal(gumloop.children.length,0);
elements.scenario.onchange({target:{value:'nod'}});
const nod=elements['nod-rail'];
A(!elements['nod-arena'].hidden);A(elements.lanes.hidden);
for(const i of [0,1,2,3,4,2,0]){
 elements.steps.children[i].onclick();
 const states=['原会话待确认','更正待送达','旧确认已失效','本轮有回复','原结果待验收'];
 A.deepEqual(nod.children.map(x=>x.children[1].textContent),[states[i],i>=2?'已验收':'可以开始','仍锁定']);
 A.match(nod.children[2].children[2].textContent,/原任务只派 1 次/);
}
elements.scenario.onchange({target:{value:'gumloop'}});
A(elements['nod-arena'].hidden);A.equal(nod.children.length,0);
elements.scenario.onchange({target:{value:'region'}});
const region=elements['region-rail'];A(!elements['region-arena'].hidden);A(elements.lanes.hidden);
for(const i of [0,1,2,3,4,2,0]){
 elements.steps.children[i].onclick();
 const states=['不可见','等待原区确认','等待原区确认','不可见','等待原区验收'];
 A.deepEqual(region.children.map(x=>x.children[1].textContent),[states[i],i>=2?'已验收':'可以开始','仍锁定']);
 A.match(region.children[2].children[2].textContent,/原任务只派 1 次/);
}
elements.scenario.onchange({target:{value:'nod'}});
A(elements['region-arena'].hidden);A.equal(region.children.length,0);
elements.scenario.onchange({target:{value:'provider-preflight'}});
const preflight=elements['provider-preflight-rail'];
A(!elements['provider-preflight-arena'].hidden);A(elements.lanes.hidden);
for(const i of [0,1,2,3,2,0,3]){
 elements.steps.children[i].onclick();
 const states=['拦截：权限太宽','拦截：权限太宽','拦截：含写入权限','通过：只读范围演练'];
 A.deepEqual(preflight.children.map(x=>x.children[1].textContent),[states[i],i>0?'已验收':'可以开始','仍锁定']);
 A.match(preflight.children[2].children[2].textContent,/原任务只派 1 次/);
}
elements.scenario.onchange({target:{value:'region'}});
A(elements['provider-preflight-arena'].hidden);A.equal(preflight.children.length,0);
elements.scenario.onchange({target:{value:'agno'}});
const agno=elements['agno-rail'],agnoStates=['原端待补充','查原单中','旧回包已弃用','原端已完成 · 待验收'];
A(!elements['agno-arena'].hidden);A(elements.lanes.hidden);
agnoStates.forEach((state,i)=>{
 elements.steps.children[i].onclick();
 A.deepEqual(agno.children.map(x=>x.children[1].textContent),[state,i?'已验收':'可以开始','仍锁定']);
 A.match(agno.children[2].children[2].textContent,/原单只派 1 次/);
 A.equal(elements.steps.children.filter(b=>b.attrs['aria-pressed']==='true').length,1);
});
elements.scenario.onchange({target:{value:'windmill'}});
A(elements['agno-arena'].hidden);A.equal(agno.children.length,0);
elements.scenario.onchange({target:{value:'coze'}});
const coze=elements['coze-rail'];
A(!elements['coze-arena'].hidden);A(elements.lanes.hidden);
['仅显示已有回执','查原单中','旧回包已弃用','已到截止 · 状态待核'].forEach((state,i)=>{
 elements.steps.children[i].onclick();
 A.deepEqual(coze.children.map(x=>x.children[1].textContent),[state,i?'已验收':'可以开始','仍锁定']);
 A.match(coze.children[0].children[2].textContent,new RegExp('模拟查询 '+(i?1:0)+' 次'));
});
elements.scenario.onchange({target:{value:'agno'}});A(elements['coze-arena'].hidden);A.equal(coze.children.length,0);
elements.scenario.onchange({target:{value:'conflict'}});
const cr=elements['conflict-rail'];A(!elements['conflict-arena'].hidden);
['结论冲突','结论冲突','旧对账已弃用','已核定为 17'].forEach((state,i)=>{
 elements.steps.children[i].onclick();
 A.deepEqual(cr.children.map(x=>x.children[1].textContent),['17 个入口','19 个入口',state,i?'已验收':'可以开始',i===3?'可以开始':'仍锁定']);
});
elements.scenario.onchange({target:{value:'coze'}});A(elements['conflict-arena'].hidden);A.equal(cr.children.length,0);
console.log(JSON.stringify({scenarios:33,canonicalFieldEvidence:true,canonicalCrossSeatClaims:true,canonicalCozeDeployment:true,canonicalAgnoOriginalRead:true,canonicalProviderScopePreflight:true,canonicalRegionalStatusOnly:true,canonicalNodCorrection:true,canonicalGumloopQueueReplay:true,canonicalLangflowIsolationReplay:true,canonicalDeliverableTrace:true,canonicalWindmillVisibilityReplay:true,canonicalMcpAcceptanceFence:true,canonicalMusePoolReplay:true,canonicalDifyReplay:true,canonicalWiroMediaReplay:true,canonicalBoundedZero:true,canonicalWaitComparison:true,canonicalReviewQueueReplay:true,canonicalMcpPostRunReplay:true,canonicalWiroEvidenceReplay:true,canonicalMockArtifactReplay:true,canonicalMockReceiptReplay:true,canonicalMockClosureReplay:true,canonicalMockEgressReplay:true,canonicalReviewedDispatch:true,canonicalDispatchPreview:true,canonicalSettledDeliveryReplay:true,canonicalAccessRevocationReplay:true,noProviderIO:true,canonicalQwenPawReplay:true,canonicalViktorReplay:true,canonicalCoordinatorReplay:true,canonicalMcpSkillReplay:true}));
