import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {openObserverLab} from '../workspace/dsh-a2a-observer-lab.mjs';
const project='fixture-stop-replay';
const d={project,work:'fixture-draft',seat:'fixture-dsh-seat',attempt:'fixture-draft-attempt',epoch:1,ref:'fixture-delegation',source:'dsh',region:'fixture-cn',node:'fixture-sender',peer:'fixture-receiver',route:'RELAY'};
const a={project,work:'fixture-review',seat:'fixture-a2a-seat',attempt:'fixture-review-attempt',epoch:1,ref:'fixture-review-task',source:'a2a',region:'fixture-intl'};
const scratch=mkdtempSync(join(tmpdir(),'rivule-stop-demo-')),file=join(scratch,'fixture-provider.sqlite'),children=[];
const db=new DatabaseSync(':memory:'), board=openObserverLab(db,[d,a]),trace=[];
const start=async mode=>{
 const proc=fork(fileURLToPath(new URL('../tests/isolated-executor-process.mjs',import.meta.url)),[file,mode],{stdio:['ignore','ignore','inherit','ipc'],execArgv:[]});children.push(proc);
 const [reply]=await Promise.race([once(proc,'message'), once(proc,'exit').then(()=>{throw Error('fixture startup failed');})]);
 assert.equal(reply.ready,true);return proc;
};
const stop=async proc=>{const ended=once(proc,'exit');assert(proc.kill('SIGTERM'));const [,signal]=await ended;assert.equal(signal,'SIGTERM');};
const read=()=>{
 const local=new DatabaseSync(file,{readOnly:true});
 try{return local.prepare('SELECT * FROM fixture_task ORDER BY provider DESC').all();}finally{local.close();}
};
const getD=row=>board.readDsh(project,d.work,board.start(project,d.work),d.node,row&&{found:true,direction:'OUTGOING',delegationId:row.ref,peerNodeId:d.peer,deliveryStatus:'STORED_BY_RELAY',status:row.state,revision:row.revision,errorCode:row.reason});
const getA=row=>board.readA2a(project,a.work,board.start(project,a.work),row.ref,{state:row.state==='TASK_STATE_WORKING'?'running':'provider_done_review_required'});
const take=(key,title,detail)=>{
 const rows=board.board(project).map(({provider,connection,delivery,execution,executor})=>({provider,connection,delivery,execution,executor:executor??null}));
 const submissions=read().map(({sends})=>sends);
 assert.deepEqual(submissions,[1,1]);
 trace.push({key,title,detail,rows,submissions});
};
try{
 const dProc=await start('initial-dsh'),aProc=await start('initial-a2a');
 let [dsh,a2a]=read();assert.equal(getD(dsh),'current');assert.equal(getA(a2a),'current');
 take('baseline','两条任务都能查到','两端返回各自的执行记录。状态显示为「上次记录」，不当作实时心跳。');
 assert.equal(getD(null),'unavailable');
 assert.equal(dProc.exitCode,null);assert.equal(aProc.exitCode,null);
 take('disconnected','失去 DSH 回读','DSH 暂时查不到。草稿继续保留最后一次运行记录；复核任务的状态独立。');
 await stop(dProc);await start('restart-dsh');[dsh,a2a]=read();
 assert.equal(getD(dsh),'current');assert.equal(getA(a2a),'current');
 take('interrupted','原 DSH 任务确认中断','回到原任务读到了明确的中断原因。中继曾收存这份任务，与接收端中断并不冲突。');
 await stop(aProc);await start('restart-a2a');[,a2a]=read();assert.equal(getA(a2a),'current');
 take('persisted','A2A 仍返回「运行中」','测试中的 A2A 执行进程已退出，持久记录仍是运行中。看板只显示最后记录，执行器在线状态未知。');
 assert.deepEqual(trace.map(x=>x.rows.map(r=>[r.connection,r.execution,r.executor])),[
  [['current','RUNNING','unknown'],['current','running','unknown']],
  [['unavailable','RUNNING','unknown'],['current','running','unknown']],
  [['current','FAILED','interrupted'],['current','running','unknown']],
  [['current','FAILED','interrupted'],['current','running','unknown']]]);
 const template=readFileSync(new URL('./stop-replay.template.html',import.meta.url),'utf8');
 assert.equal(template.split('@@TRACE@@').length,2);
 writeFileSync(new URL('./rivule-stop-replay.html',import.meta.url),template.replace('@@TRACE@@',JSON.stringify(trace).replace(/</g,'\\u003c')));
 console.log('4 snapshots and 2 independent executor processes verified; original submissions 1 + 1; no provider calls');
}finally{
 for(const p of children)if(p.exitCode===null&&p.signalCode===null){const ended=once(p,'exit');p.kill();await ended;}
 db.close();rmSync(scratch,{force:true,recursive:true});
}
