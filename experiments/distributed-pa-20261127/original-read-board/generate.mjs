import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
if (!process.argv[2]) throw Error('pass a path to the assembled composed.mjs fixture');
const fileFixture=resolve(process.argv[3]??'../bailian-artifact-readback');
const fileSignals=JSON.parse(execFileSync('python3',['file_replay.py',fileFixture],{encoding:'utf8',timeout:5000}));
assert.deepEqual(fileSignals,{
 'same-path-old':{status:'pending',reason:'original-version-missing'},
 'wrong-bytes':{status:'pending',reason:'digest-mismatch'},
 'pinned-version':{status:'verified',reason:'exact-version-and-bytes'}
});
const {pinFixtureReference,exportFixture,verifyPinnedProof,verifyFixture}=await import(pathToFileURL(resolve(process.argv[4]??'../portable-file-proof/proof.mjs')).href);
import { generateKeyPairSync, randomBytes } from 'node:crypto';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const fixtureId=randomBytes(16).toString('hex'), secret=randomBytes(32);
const referenceBytes=Buffer.from('fixture: R10=3');
const reference=pinFixtureReference({id:fixtureId,referenceBytes,secret});
const issue=verifiedBytes=>exportFixture({id:fixtureId,verifiedBytes,secret,signer:privateKey});
const packet=issue(referenceBytes);
const compare=(p,ref=reference)=>verifyPinnedProof(p,{reference:ref,signer:publicKey});
const audit=()=>verifyFixture(packet,{expectedId:fixtureId,expectedBytes:referenceBytes,secret,signer:publicKey});
const checks=[compare(packet,{}),compare(issue(Buffer.from('fixture: R10=8'))),compare(packet),audit()];
assert.deepEqual(checks,['pairing-unavailable','proof-mismatch','signed-proof-matches-pinned-reference','fixture-bytes-match']);
const {ComposedFixture}=await import(pathToFileURL(resolve(process.argv[2])).href);
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const scope={mode:'fixture',provider:'bailian-compatible',region:'cn-beijing',slot:'fixture-slot-demo',
 owner:'fixture-owner-demo',workspace:'fixture-ws-demo',executor:'fixture-executor-demo',verifier:'fixture-verifier-demo',
 challenge:'fixture-audit-demo',session:'fixture-session-demo',turn:'fixture-turn-demo',agent:'fixture-agent-demo'};
const bucket='fixture-demo', policy={leaseMs:100,gapMs:10,maxAttempts:10};
const root=(status='completed')=>({http:200,scope,record:{id:scope.turn,session_id:scope.session,agent_id:scope.agent,
 subagent_id:null,object:'agent.session.turn',status,completed_at:40}});
const result={kind:'observed',evidence:{first:root(),confirm:root(),pages:[{http:200,scope,order:'asc',after:null,
 list:{object:'list',has_more:false,first_id:'msg_a',last_id:'msg_a',data:[{id:'msg_a',turn_id:scope.turn,type:'message',
 role:'assistant',phase:'final_answer',status:'completed',content:[{type:'output_text',text:scope.challenge+'\nR-07,缺货\nR-18,有货'}]}]}}]}};
const owner={owner:scope.owner,generation:1};

function scenario(id,title,desc,fn){
 const d=mkdtempSync(join(tmpdir(),'rivule-demo-')), opened=[], steps=[];
 function open(t=0){const v=new ComposedFixture(join(d,'demo.db'),{scope,bucket,policy,expires:250000},t);opened.push(v);return v}
 function step(v,now,label,hint,act=()=>null){
   const got=act(), x=v.status(now);
   steps.push({label,hint,signal:got?.reason??got?.observation??null,previous:x.lastOriginalStage,
     readback:x.readback,artifact:x.artifact,review:x.manualReview,conflict:x.quarantine?.generation??null,delivery:x.externalDelivery,
     ...(id==='file'?{fileResult:got?.fileResult??null}:{}),
     ...(id==='handoff'?{proof:got?.proof??null}:{})});
   return got;
 }
 try {fn(open,step);return {id,title,desc,steps}}
 finally {for(const p of opened)try{p.close()}catch{}rmSync(d,{recursive:true,force:true})}
}

const traces=[
scenario('concurrency','两页同时查询','两个标签页盯同一张单，只有一次查询拿到许可。',(open,s)=>{
 const a=open(), b=open();
 const t=s(a,0,'甲页开始查询','本次获准读取原单。',()=>a.start(0));
 s(b,1,'乙页也点了查询','乙页只看到甲页正在查。',()=>b.start(1));
 s(a,2,'执行结果读回','原产物吻合，等待独立验收。',()=>a.finish(t,2,result));
 s(b,3,'独立验收','验收方只核查原产物。',()=>b.review({verifier:scope.verifier,...b.status(2).receipt}));
}),
scenario('restart','断线后重开','先看旧记录，再确认当前查询；迟到的数据不会盖住新结果。',(open,s)=>{
 let a=open();
 const t=s(a,0,'首次查询','等待原端回包。',()=>a.start(0));
 const b=open(100);
 s(b,100,'重开看板','旧查询已过期，尚无结果。');
 const t1=s(b,100,'查原单','重新读取这张原单。',()=>b.start(100));
 s(b,101,'旧回包此时到达','看板仍在等新查询，不展示旧回包。',()=>a.finish(t,101,result));
 s(b,102,'新回包到达','找到原产物，留给验收者。',()=>b.finish(t1,102,result));
}),
scenario('rate','上游限流','保留原端上次完成记录，单独呈现当前读回失败。',(open,s)=>{
 const a=open(), t=a.start(0);
 s(a,5,'完成记录已找到','原产物已匹配。',()=>a.finish(t,5,result));
 const t1=a.start(10005);
 s(a,10006,'暂缓读回','上游限流，看板保留上次执行记录。',()=>a.finish(t1,10006,{kind:'rate-limited',retryMs:5000}));
 const b=open(10007);
 s(b,10007,'关闭再打开','等待退避截止，原单未重派。',()=>b.start(10007));
 const t2=b.start(15006);
 s(b,15007,'限流结束后复读','重新读到同一原产物。',()=>b.finish(t2,15007,result));
}),
scenario('dispute','原单证据冲突','同一原单的执行终态前后矛盾时，之前的验收不能自行回来。',(open,s)=>{
 const a=open(),t=a.start(0);a.finish(t,5,result);
 s(a,6,'原产物曾经通过验收','此时尚无冲突。',()=>a.review({verifier:scope.verifier,...a.status(5).receipt}));
 const t1=a.start(10005);
 s(a,10006,'原端改报失败','保留历史完成记录，撤下旧验收，等待复核。',()=>a.finish(t1,10006,{kind:'observed',evidence:{first:root('failed')}}));
 s(a,20006,'普通查询暂停','只有当前隔离代的模拟负责人可以发起复核。',()=>a.start(20006));
 const t2=a.start(20006,owner);
 s(a,20008,'复核找回同一份产物','匹配的产物可供负责人判断，旧验收仍未恢复。',()=>a.finish(t2,20008,result));
 const {observation}=a.status(20008).quarantine;
 s(a,20009,'负责人确认只重读原单','还需要新查询和新验收。',()=>a.reconcile({...owner,observation},20009));
 const t3=a.start(30008);
 s(a,30010,'原单重读后','产物匹配，验收仍待处理。',()=>a.finish(t3,30010,result));
 s(a,30011,'独立验收重新完成','原执行与验收分别确认，未发送到外部渠道。',()=>a.review({verifier:scope.verifier,...a.status(30010).receipt}));
}),
scenario('file','同名文件核验','同一路径写了两版。先在原单找文本，再按原版本验文件。',(open,s)=>{
 const a=open(), t=a.start(0);
 s(a,2,'执行结束，文本可读','原单最终文本已读回，文件单独核对。',()=>a.finish(t,2,result));
 s(a,3,'找到同名旧版','路径一样，但版本不同。不拿旧文件交付。',()=>({fileResult:fileSignals['same-path-old']}));
 s(a,4,'原版本的字节不符','大小相同，内容摘要不同。保留原单，不重派。',()=>({fileResult:fileSignals['wrong-bytes']}));
 s(a,5,'验中原版文件','版本和字节都对上。接下来才是独立验收。',()=>({fileResult:fileSignals['pinned-version']}));
}),
scenario('handoff','跨设备文件核验','接收端先核对签名声明。有权读取原件时，再单独核字节。',(open,s)=>{
 const a=open(),t=a.start(0);a.finish(t,2,result);
 s(a,3,'只收到签名包','先由授权方固定对照校验码，不能从收到的包取值。',()=>({proof:checks[0]}));
 s(a,4,'声明与对照不符','签名正确，内容校验码不同。保留原单，原件仍待核。',()=>({proof:checks[1]}));
 s(a,5,'签名声明与对照吻合','移交编号、公钥与对照校验码匹配。接收端此时没有读取原件。',()=>({proof:checks[2]}));
 s(a,6,'独立核得原件字节','切到有权读取原件的验收端，按对照原件检查字节。人工验收仍待处理。',()=>({proof:checks[3]}));
}),
];
writeFileSync('traces.json',JSON.stringify(traces,null,2)+'\n');
