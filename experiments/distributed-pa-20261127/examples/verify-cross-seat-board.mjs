import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const userDir=mkdtempSync(tmpdir()+'/riv-cdp-');
const chrome=spawn(resolve(process.env.RIVULE_CHROME??'chrome-headless-shell-linux64/chrome-headless-shell'),[
 '--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+userDir,'about:blank'
],{stdio:['ignore','ignore','pipe']});
let ws;
try{
 const port=await new Promise((ok,bad)=>{let logs='';chrome.stderr.on('data',x=>{logs+=x;const m=logs.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);if(m) ok(+m[1]);});chrome.once('exit',code=>bad(Error('Chrome exit '+code+logs)));});
 const targets=await fetch('http://127.0.0.1:'+port+'/json/list').then(x=>x.json());
 ws=new WebSocket(targets.find(x=>x.type==='page').webSocketDebuggerUrl);
 await new Promise((ok,bad)=>{ws.onopen=ok;ws.onerror=bad;});
 let id=0;const pending=new Map(),events=[];
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id)pending.get(m.id)?.(m);else events.push(m);};
 const send=(method,params={})=>new Promise((ok,bad)=>{const n=++id;pending.set(n,r=>{pending.delete(n);r.error?bad(Error(JSON.stringify(r.error))):ok(r.result)});ws.send(JSON.stringify({id:n,method,params}));});
 const js=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const tap=async selector=>{
  const x=await js(`(()=>{const x=document.querySelector(${JSON.stringify(selector)});x.scrollIntoView({block:'center'});const r=x.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
  for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,x:x[0],y:x[1],button:'left',clickCount:1});
 };
 const url=pathToFileURL(resolve(process.argv[2])).href;
 await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
 const reports=[];
 for(const [width,height] of [[1180,800],[390,844],[320,730]]){
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
  await send('Page.navigate',{url});
  for(let k=0;k<35&&!await js('Boolean(document.querySelector("#scenario")?.options.length===33)').catch(()=>false);k++)
    await new Promise(r=>setTimeout(r,40));
  const scenes=await js('[...document.querySelector("#scenario").options].map(x=>x.value)');
  assert.equal(scenes.length,33);
  const choose=k=>js(`(()=>{const s=document.querySelector("#scenario");s.value=${JSON.stringify(k)};s.dispatchEvent(new Event("change",{bubbles:true}));return s.value;})()`);
  for(const scene of ['conflict','field-claims']){
  assert.equal(await choose(scene),scene);
  const x=['17 个入口','19 个入口'];
  const expected=[[...x,'结论冲突','可以开始','仍锁定'],[...x,'结论冲突','已验收','仍锁定'],[...x,scene==='field-claims'?'间接转引，共用原件':'旧对账已弃用','已验收','仍锁定'],[...x,'已核定为 17','已验收','可以开始']];
  for(const i of [0,1,2,3,2,0,3]){
   await tap('#steps button:nth-child('+(i+1)+')');
   const o=await js(`({values:[...document.querySelectorAll("#conflict-rail strong")].map(x=>x.textContent),pressed:[...document.querySelectorAll("#steps button")].map(x=>x.getAttribute("aria-pressed")),width:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,detail:document.querySelector("#conflict-rail article:last-child small, #conflict-rail .sync-tile:last-child small:last-child").textContent})`);
   assert.deepEqual(o.values,expected[i]);assert.equal(o.pressed.indexOf('true'),i);assert.equal(o.pressed.filter(x=>x==='true').length,1);assert.equal(o.width,o.client);assert.match(o.detail,i===3?/原件与对账已绑定/:/甲乙各派一次/);assert.equal(await js('document.querySelectorAll("#conflict-arena a,#conflict-arena input,#conflict-arena button").length'),0);
  }
  }
  for(const k of scenes){assert.equal(await choose(k),k);assert.equal(await js('document.documentElement.scrollWidth===document.documentElement.clientWidth'),true);if(!['conflict','field-claims'].includes(k))assert.equal(await js('document.querySelector("#conflict-rail").children.length'),0);}
  reports.push({width,height,scenes:scenes.length,nativeClicks:14});
 }
 const bad=events.filter(x=>x.method==='Runtime.exceptionThrown'||(x.method==='Network.requestWillBeSent'&&!x.params.request.url.startsWith('file:')));
 assert.deepEqual(bad,[]);console.log(JSON.stringify({reports,externalRequests:0,uncaughtErrors:0}));
}finally{ws?.close();chrome.kill();await new Promise(r=>setTimeout(r,350));try{rmSync(userDir,{recursive:true,force:true});}catch{}}
