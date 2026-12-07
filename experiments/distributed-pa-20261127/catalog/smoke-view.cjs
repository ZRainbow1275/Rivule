'use strict';
const A=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function node(tag){return {tag,children:[],value:'',textContent:'',addEventListener(_,fn){this.on=fn},append(...x){this.children.push(...x.flatMap(n=>n.tag==='frag'?n.children:[n]))},replaceChildren(...x){this.children=[];this.append(...x)}}}
const els=Object.fromEntries(['market','mode','search','stats','tally','cards'].map(x=>[x,node(x)]));
const doc={createElement:node,getElementById:x=>els[x],createDocumentFragment:()=>node('frag')};
const html=fs.readFileSync(process.argv[2]??'catalog/Rivule-PA-接入清单.html','utf8'),code=html.match(/<script>([\s\S]+)<\/script>/)[1];
const context={document:doc};vm.runInNewContext(code,context);
const count=()=>els.cards.children.filter(n=>n.tag==='article').length;
const all=count();A.equal(all,190);A.equal(els.stats.children.length,3);
els.mode.value='push';els.mode.on();A(count()>0&&count()<all);
els.mode.value='';els.market.value='';els.search.value='Dify 已发布';els.search.on();A.equal(count(),1);A.match(els.cards.children[0].children[0].textContent, /Dify/);els.search.value='';els.search.on();
els.search.value='Windmill 固定版';els.search.on();A.equal(count(),1);A.match(els.cards.children[0].children[0].textContent,/Windmill/);els.search.value='';els.search.on();
els.mode.value='';els.market.value='cn';els.market.on();A(count()>0&&count()<all);
els.market.value='';els.search.value='Langflow Workflow';els.search.on();A.equal(count(),1);A.match(els.cards.children[0].children[0].textContent,/Langflow/);els.search.value='';els.search.on();
els.market.value='';els.search.value='Agno AgentOS';els.mode.value='read';els.search.on();A.equal(count(),1);
A(els.cards.children[0].children.some(n=>n.tag==='span'&&n.textContent.includes('查阅状态')));
els.mode.value='push';els.mode.on();A.equal(count(),0);els.mode.value='';
els.market.value='cn';els.search.value='扣子 AI 编程部署';els.mode.value='observe';els.search.on();A.equal(count(),1);
A(els.cards.children[0].children.find(n=>n.tag==='ul').children.some(n=>n.textContent.includes('保活')));
for (const mode of ['read','push','pull']) {els.mode.value=mode;els.mode.on();A.equal(count(),0);}
els.mode.value='';
els.market.value='';els.search.value='Glean';els.search.on();A.equal(count(),1);A(els.cards.children[0].children[0].textContent.includes('Glean'));
els.search.value="Wiro";els.search.on();A.equal(count(),1);
const wiro=els.cards.children[0];A(wiro.children[0].textContent.includes("Wiro"));
A(wiro.children.some(n=>n.tag==="span"&&n.textContent==="主动派工 · 有官方说明"));
A(wiro.children.find(n=>n.tag==="ul").children.some(n=>n.textContent.includes("没有实际发送器")));
els.market.value="cn";els.market.on();A.equal(count(),0);els.market.value="global";els.market.on();A.equal(count(),1);els.market.value="";
els.market.value='';els.mode.value='read';els.search.value='n8n 工作流执行';els.search.on();A.equal(count(),1);
A(els.cards.children[0].children.some(n=>n.tag==='span'&&n.textContent.includes('查阅状态')));
A(els.cards.children[0].children.find(n=>n.tag==='ul').children.some(n=>n.textContent.includes('禁止凭成功状态验收')));
for (const mode of ['push','pull']) {els.mode.value=mode;els.mode.on();A.equal(count(),0);}
els.market.value='cn';els.mode.value='observe';els.search.value='QoderWake CN 自动任务';els.search.on();A.equal(count(),1);
A(els.cards.children[0].children.find(n=>n.tag==='ul').children.some(n=>n.textContent.includes('映射缺失')));
for (const mode of ['read','push','pull']) {els.mode.value=mode;els.mode.on();A.equal(count(),0);}
els.market.value='global';els.mode.value='observe';els.search.value='Cue OS（Plus One Labs）';els.search.on();
A.equal(count(),1);A.match(els.cards.children[0].children[0].textContent,/Cue OS/);
for (const mode of ['read','push','pull']) {els.mode.value=mode;els.mode.on();A.equal(count(),0);}
els.mode.value='push';els.search.value='Manus Cue';els.search.on();A.equal(count(),1);
A.match(els.cards.children[0].children[0].textContent,/Manus Cue/);
A(els.cards.children[0].children.find(n=>n.tag==='ul').children.some(n=>n.textContent.includes('后台明确已停')));
els.market.value='';els.mode.value='observe';els.search.value='Flowise OSS 上游';els.search.on();A.equal(count(),1);
A(els.cards.children[0].children.some(n=>n.tag==='span'&&n.textContent.includes('已退场')));
for (const mode of ['read','push','pull','handoff']) {els.mode.value=mode;els.mode.on();A.equal(count(),0);}
for (const [market,query] of [['cn','小艺开放平台 · 云 A2A'],['global','Gemini 企业版 · Agent Registry']]) {
 els.market.value=market;els.mode.value='observe';els.search.value=query;els.search.on();A.equal(count(),1);
 for (const mode of ['read','push','pull','handoff']) {els.mode.value=mode;els.mode.on();A.equal(count(),0);}
 els.mode.value='observe';els.market.value=market==='cn'?'global':'cn';els.market.on();A.equal(count(),0);
}
els.market.value='both';els.mode.value='observe';els.search.value='OpenClaw A2A · 原任务回读';els.search.on();A.equal(count(),1);
for (const mode of ['read','push','pull','handoff']) {els.mode.value=mode;els.mode.on();A.equal(count(),0);}
for(const [query,expected] of [['Make · MCP 原执行结果','read'],['AWS Bedrock AgentCore Runtime','observe']]){
 els.market.value='global';els.search.value=query;
 for(const mode of ['read','push','pull','observe','handoff']){
  els.mode.value=mode;els.search.on();A.equal(count(),mode===expected?1:0);
 }
 els.market.value='cn';els.mode.value=expected;els.search.on();A.equal(count(),0);
}
els.market.value='';els.mode.value='';els.search.value='no-provider-should-exist';els.search.on();A.equal(count(),0);A.equal(els.cards.children[0].tag,'p');
A(!/https?:[^\s"'<>]+[?&](token|secret|key)=/i.test(html));
console.log(JSON.stringify({verified:all,search:true,filter:true,empty:true,recipientNetworkCalls:0}));
