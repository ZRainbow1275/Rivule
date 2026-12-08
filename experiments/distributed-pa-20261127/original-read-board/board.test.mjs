import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
const file=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const traces=JSON.parse(file('traces.json'));
const html=file('index.html');
const ids=['trace','tabs','log','cards','summary','caption','case-title','case-desc','desk','count','prev','next','locator','delta','delta-title','delta-list'];
class Element {
 constructor(tag){this.tag=tag;this.attrs={};this.events={};this.children=[];this.textContent='';}
 setAttribute(k,v){this.attrs[k]=v}
 addEventListener(k,v){this.events[k]=v}
 append(...xs){this.children.push(...xs)}
 replaceChildren(...xs){this.children=xs}
 focus(){this.focused=true}
}
function app(hash='',denied=false){
 const nodes=new Map(ids.map(k=>[k,new Element(k)]));
 const get=k=>nodes.get(k)??find(nodes.get('tabs'),k)??find(nodes.get('log'),k);
 const find=(e,k)=>e.id===k?e:e.children.map(child=>find(child,k)).find(Boolean);
 get('trace').textContent=JSON.stringify(traces);
 const document={querySelector:s=>get(s.slice(1)),createElement:t=>new Element(t)};
 const location={hash}, writes=[], events={};
 const window={addEventListener:(name,fn)=>{events[name]=fn}};
 const history={replaceState:(_state,_title,value)=>{
  if(denied)throw Error('History API unavailable');
  writes.push(value);
  location.hash=value;
 }};
 vm.runInNewContext(file('board.mjs'),{document,location,history,window});
 return {location,writes,jump:hash=>{location.hash=hash;events.hashchange()},get,click:k=>get(k).events.click(), read:k=>get(k).textContent,card:i=>get('cards').children[i].children[1].textContent,
 press:k=>get('tabs').events.keydown({key:k,preventDefault(){}})};
}
test('standalone includes verified script hash, exact embedded trace and no outbound resources',()=>{
 const [,json,js]=html.match(/<script id="trace" type="application\/json">([\s\S]*?)<\/script><script>([\s\S]*?)<\/script>/);
 assert.deepEqual(JSON.parse(json),traces);
 assert.equal(js,file('board.mjs'));
 assert.ok(html.includes('sha256-'+createHash('sha256').update(js).digest('base64')));
 assert.ok(html.includes("default-src 'none'"));assert.doesNotMatch(html,/<(?:script|img|iframe|link)[^>]*\b(?:src|href)=|\bfetch\(|\bXMLHttpRequest/);
});
test('all trace labels and visible artifact axis are exactly reproduced',()=>{
 const a=app();
 for(let i=0;i<traces.length;i++){
  const scene=traces[i];a.click('tab'+i);assert.equal(a.get('tab'+i).attrs['aria-selected'],'true');
  for(let j=0;j<scene.steps.length;j++){
   const s=scene.steps[j];a.click('step'+j);
   assert.equal(a.read('summary'),s.label);assert.equal(a.read('caption'),s.hint);
   assert.equal(a.get('step'+j).attrs['aria-current'],'step');
   assert.equal(a.card(2),['file','handoff'].includes(scene.id)?'可读':s.conflict?'隔离中':s.artifact==='verified-synthetic'?'内容已匹配':'待核对');
   assert.equal(s.delivery,'not-sent');
  }
 }
});
test('lease expiry and late reply remain distinct in restart timeline',()=>{
 const a=app();a.click('tab1');a.click('step1');assert.equal(a.card(1),'上次查询已过期');
 a.click('step3');assert.equal(a.card(1),'查原单中');assert.equal(a.card(2),'待核对');
 a.click('step4');assert.equal(a.card(2),'内容已匹配');assert.equal(a.card(3),'待验收');
});
test('backoff does not rewrite the last execution state',()=>{
 const a=app();a.click('tab2');a.click('step2');
 assert.equal(a.card(0),'执行已结束');assert.equal(a.card(1),'限流暂停');assert.equal(a.card(2),'待核对');
});
test('owner recheck does not reinstate previous review',()=>{
 const a=app();a.click('tab3');assert.equal(a.card(3),'演练已通过');
 a.click('step3');assert.equal(a.card(2),'隔离中');assert.equal(a.card(3),'待验收');
 a.click('step5');assert.equal(a.card(2),'内容已匹配');assert.equal(a.card(3),'待验收');
 a.click('step6');assert.equal(a.card(3),'演练已通过');
});
test('keyboard tablist, step boundaries and focus are preserved',()=>{
 const a=app();assert.equal(a.get('prev').disabled,true);a.press('End');
 assert.equal(a.get('tab5').focused,true);a.press('ArrowRight');assert.equal(a.get('tab0').attrs['aria-selected'],'true');
 a.click('next');a.click('next');a.click('next');
 assert.equal(a.get('next').disabled,true);assert.equal(a.get('prev').focused,true);
 a.click('prev');assert.equal(a.read('count'),'03 / 04');
});

test('file proof stays separate from execution, readable text, review and outbound status',()=>{
 const a=app();a.click('tab4');
 const expected=['待核对','同名旧版，待核','字节不符，待核','原版已核'];
 for(let i=0;i<expected.length;i++){
  a.click('step'+i);
  assert.equal(a.card(0),'执行已结束');
  assert.equal(a.card(2),'可读');
  assert.equal(a.card(3),expected[i]);
  assert.equal(a.card(4),'待验收');
  assert.equal(traces[4].steps[i].delivery,'not-sent');
 }
});

test('signed declaration never marks bytes or human review before independent check',()=>{
 const a=app();a.click('tab5');
 const stages=['缺对照，待核','与对照不符','与对照吻合','与对照吻合'];
 for(let i=0;i<stages.length;i++){
  a.click('step'+i);
  assert.equal(a.card(0),'执行已结束');
  assert.equal(a.card(2),'可读');
  assert.equal(a.card(3),stages[i]);
  assert.equal(a.card(4),i===3?'原件已核':'待核对');
  assert.equal(a.card(5),'待验收');
  assert.equal(traces[5].steps[i].delivery,'not-sent');
 }
 assert.doesNotMatch(html,/fixture: R10|privateKey|signature":/);
});

test('all 28 fixture steps reopen at the exact same evidence',()=>{
 assert.equal(traces.reduce((sum,t)=>sum+t.steps.length,0),28);
 for(const t of traces)for(const [i,s] of t.steps.entries()){
  const hash='#replay='+t.id+'.'+(i+1), a=app(hash);
  assert.equal(a.read('summary'),s.label);
  assert.equal(a.get('locator').attrs.href,hash);
  assert.equal(a.get('step'+i).attrs['aria-current'],'step');
  assert.equal(a.writes.length,0);
 }
});
test('unknown, out-of-range and noncanonical locators fall back with no write',()=>{
 for(const hash of ['#replay=other.1','#replay=file.5','#replay=file.01','#replay=restart.0','#replay=file.2&task=x','#replay=file.%32','#replay=restart.999','#replay=constructor.1']){
  const a=app(hash);assert.equal(a.read('summary'),traces[0].steps[0].label);
  assert.equal(a.get('locator').attrs.href,'#replay=concurrency.1');assert.equal(a.writes.length,0);
 }
});
test('navigation, refresh and externally changed hash do not move verification between frames',()=>{
 const a=app('#replay=handoff.3');
 assert.equal(a.card(4),'待核对');
 a.click('next');
 assert.equal(a.location.hash,'#replay=handoff.4');assert.equal(a.card(4),'原件已核');
 a.jump('#replay=handoff.3');
 assert.equal(a.card(4),'待核对');assert.equal(a.card(5),'待验收');
 a.press('Home');
 assert.equal(a.location.hash,'#replay=concurrency.1');
 assert.deepEqual(a.writes,['#replay=handoff.4','#replay=concurrency.1']);
 const restricted=app('#replay=handoff.3',true);
 restricted.click('next');
 assert.equal(restricted.card(4),'原件已核');
 assert.equal(restricted.get('locator').attrs.href,'#replay=handoff.4');
});

test('comparison lists true evidence changes without upgrading independent acceptance',()=>{
 const a=app('#replay=handoff.3');
 const readDelta=()=>a.get('delta-list').children.map(li=>li.children.map(item=>item.textContent));
 assert.deepEqual(readDelta(),[['签名声明','与对照不符 → 与对照吻合']]);
 a.click('next');
 assert.deepEqual(readDelta(),[['原件字节','待核对 → 原件已核']]);
 assert.equal(a.card(5),'待验收');
 a.press('Home');
 assert.equal(a.get('delta').hidden,true);
 assert.deepEqual(readDelta(),[]);
});
test('no changes in fixture status bars remains explicit and first frames expose no prior state',()=>{
 for(const t of traces)assert.equal(app('#replay='+t.id+'.1').get('delta').hidden,true);
 let neutral=0;
 for(const t of traces)for(let i=2;i<=t.steps.length;i++){
  const a=app('#replay='+t.id+'.'+i), rows=a.get('delta-list').children;
  if(rows.length===0){
   assert.match(a.read('delta-title'),/状态栏无变化/);neutral++;
  }else assert.equal(a.read('delta-title'),'较上一步 · '+rows.length+' 项变化');
 }
 assert.ok(neutral>0);
});
