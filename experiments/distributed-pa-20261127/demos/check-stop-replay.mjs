import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const html=readFileSync(new URL('./rivule-stop-replay.html',import.meta.url),'utf8');
const scripts=[...html.matchAll(/<script\b([^>]*?)>([\s\S]*?)<\/script>/g)];
assert.equal(scripts.length,2);assert.match(html,/connect-src 'none'/);
assert.doesNotMatch(html,/(?:href|src)=["']https?:|\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/);
function node(){return {attrs:{},children:[],setAttribute(k,v){this.attrs[k]=v;},append(...c){this.children.push(...c);},replaceChildren(...c){this.children=c;}};}
const els=new Map(),get=id=>{if(!els.has(id))els.set(id,node());return els.get(id);};
get('trace').textContent=scripts[0][2];
runInNewContext(scripts[1][2],{document:{getElementById:get,createElement:node}});
const labels=i=>get('cards').children[i].children[2].children.map(r=>r.children.map(x=>x.textContent).join(':'));
const expect=(key,title)=>{
 get(key).onclick();
 assert.equal(get('phase').textContent,title);
 assert.equal(get(key).attrs['aria-pressed'],'true');
 assert.equal(['baseline','disconnected','interrupted','persisted'].filter(x=>get(x).attrs['aria-pressed']==='true').length,1);
 assert.match(get('submissions').textContent,/DSH 1 次，A2A 1 次/);
};
expect('disconnected','失去 DSH 回读');assert.ok(labels(0).includes('上次状态:记录为运行中'));assert.ok(labels(1).includes('回读连接:已查到原单'));
expect('interrupted','原 DSH 任务确认中断');assert.ok(labels(0).includes('投递记录:中继已收存'));assert.ok(labels(0).includes('执行器:确认中断'));
expect('persisted','A2A 仍返回「运行中」');assert.ok(labels(1).includes('执行器:在线情况未知'));
expect('baseline','两条任务都能查到');assert.ok(labels(0).includes('回读连接:已查到原单'));
console.log('4 phases, pressed state, original counters, isolated status cards and zero connection capability verified.');
