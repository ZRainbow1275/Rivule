const $=(s,p=document)=>p.querySelector(s);
const data=JSON.parse($('#trace').textContent);
const tabs=$('#tabs'), log=$('#log'), cards=$('#cards'), summary=$('#summary'), caption=$('#caption');
const read={reading:['查原单中','info'],idle:['暂无查询','neutral'],'read-expired':['上次查询已过期','warn'],
 'rate-limited':['限流暂停','warn'],quarantined:['冲突隔离','warn']};
let scene=0, frame=0;
function readLocator(){
 const match=/^#replay=([a-z]+)\.([1-9][0-9]?)$/.exec(location.hash);
 const k=match?data.findIndex(row=>row.id===match[1]):-1;
 const i=match?Number(match[2])-1:-1;
 [scene,frame]=k>=0&&i<data[k].steps.length?[k,i]:[0,0];
}
function locator(){return '#replay='+data[scene].id+'.'+(frame+1)}
function update(){
 try{if(location.hash!==locator())history.replaceState(null,'',locator())}catch{}
 render();
}
function el(tag,text,cl){const e=document.createElement(tag);if(text!==null)e.textContent=text;if(cl)e.className=cl;return e;}
function onStep(k){frame=k;update();$('#step'+k).focus();}
function onTab(k){scene=k;frame=0;update();$('#tab'+k).focus();}
data.forEach(({title},k)=>{const b=el('button',title,'tab');b.id='tab'+k;b.setAttribute('aria-controls','desk');b.setAttribute('role','tab');b.addEventListener('click',()=>onTab(k));tabs.append(b)});
tabs.addEventListener('keydown',e=>{const k=e.key==='ArrowRight'?(scene+1)%data.length:e.key==='ArrowLeft'?(scene+data.length-1)%data.length:e.key==='Home'?0:e.key==='End'?data.length-1:null;if(k===null)return;e.preventDefault();onTab(k)});
function card(title,value,tone){const box=el('div',null,'card '+tone);box.append(el('dt',title),el('dd',value));return box}
function render(){
 const {title,desc,steps}=data[scene], x=steps[frame];
 [...tabs.children].forEach((b,k)=>{b.setAttribute('aria-selected',String(k===scene));b.tabIndex=k===scene?0:-1});
 $('#desk').setAttribute('aria-labelledby','tab'+scene);
 $('#case-title').textContent=title;$('#case-desc').textContent=desc;
 $('#locator').setAttribute('href',locator());
 $('#count').textContent=String(frame+1).padStart(2,'0')+' / '+String(steps.length).padStart(2,'0');
 $('#prev').disabled=frame===0;$('#next').disabled=frame===steps.length-1;
 log.replaceChildren(...steps.map((s,i)=>{
  const li=el('li',null,i<frame?'prior':'');
  const b=el('button',null,'event');b.id='step'+i;b.append(el('span',String(i+1).padStart(2,'0'),'ordinal'),el('span',s.label,'event-label'));
  if(i===frame)b.setAttribute('aria-current','step');b.addEventListener('click',()=>onStep(i));li.append(b);return li
 }));
 summary.textContent=x.label;caption.textContent=x.hint;
 const current=projection(data[scene].id,x);
 cards.replaceChildren(...current.map(row=>card(...row)));
 const prev=frame>0?projection(data[scene].id,steps[frame-1]):null;
 const delta=$('#delta'), entries=$('#delta-list');
 if(!prev){
  delta.hidden=true;
  entries.replaceChildren();
  return;
 }
 delta.hidden=false;
 const changed=current.flatMap(([title,value],i)=>{
  const [,old]=prev[i];
  if(old===value)return [];
  const li=el('li',null);
  li.append(el('strong',title),el('span',old+' → '+value));
  return [li];
 });
 $('#delta-title').textContent=changed.length?'较上一步 · '+changed.length+' 项变化':'较上一步 · 状态栏无变化';
 entries.replaceChildren(...changed);
}
function projection(id,x){
 const [val,tone]=read[x.readback]??['待核对','warn'];
 const handoffMode=id==='handoff';
 const fileMode=id==='file';
 const proofLabel={'pairing-unavailable':'缺对照，待核','proof-mismatch':'与对照不符',
  'signed-proof-matches-pinned-reference':'与对照吻合','fixture-bytes-match':'与对照吻合'}[x.proof]??'待核对';
 const proofGood=x.proof==='fixture-bytes-match'||x.proof==='signed-proof-matches-pinned-reference';
 const bytesGood=x.proof==='fixture-bytes-match';
 const file=x.fileResult, fileGood=file?.status==='verified'&&!x.conflict;
 const files=fileGood?'原版已核':file?.reason==='original-version-missing'?'同名旧版，待核':
  file?.reason==='digest-mismatch'?'字节不符，待核':'待核对';
 const good=x.artifact==='verified-synthetic', reviewed=x.review==='fixture-reviewed';
 return [
  ['原端上次记录',x.previous==='completed'?'执行已结束':'尚无记录',x.previous?'info':'neutral'],
  ['当前查询',val,tone],
  [fileMode||handoffMode?'最终文本':'产物',x.conflict?'隔离中':good?(fileMode||handoffMode?'可读':'内容已匹配'):'待核对',
   x.conflict?'warn':good?'good':'neutral'],
  ...(fileMode?[['原文件',x.conflict?'隔离中':files,x.conflict?'warn':fileGood?'good':file?'warn':'neutral']]:[]),
  ...(handoffMode?[['签名声明',proofLabel,proofGood?'good':'warn'],['原件字节',bytesGood?'原件已核':'待核对',bytesGood?'good':'neutral']]:[]),
  ['独立验收',reviewed?'演练已通过':'待验收',reviewed?'good':'neutral']
 ];
}
$('#prev').addEventListener('click',()=>{if(frame>0){frame--;update();if($('#prev').disabled)$('#next').focus()}});
$('#next').addEventListener('click',()=>{if(frame<data[scene].steps.length-1){frame++;update();if($('#next').disabled)$('#prev').focus()}});
window.addEventListener('hashchange',()=>{readLocator();render()});
readLocator();
render();
