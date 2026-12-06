import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PilotOriginalEvidence} from '../adapter/pilot-original-evidence.mjs';
const dir=mkdtempSync(join(tmpdir(),'rivule-pilot-demo-'));
const p=join(dir,'pilot.sqlite');
const s={mode:'fixture',provider:'bailian-compatible',region:'cn-beijing',slot:'fixture-demo-pilot',owner:'fixture-demo-owner',
 workspace:'fixture-demo-workspace',executor:'fixture-demo-executor',verifier:'fixture-demo-verifier',
 challenge:'fixture-demo-challenge',session:'fixture-demo-session',turn:'fixture-demo-turn',agent:'fixture-demo-agent'};
const root=status=>({http:200,scope:s,record:{object:'agent.session.turn',id:s.turn,session_id:s.session,agent_id:s.agent,subagent_id:null,status,completed_at:['completed','failed'].includes(status)?50:null}});
const snapshot=[];
let e=new PilotOriginalEvidence(p,s);
const remember=(event)=>snapshot.push({event,...e.status()});
try{
 e.ingest(e.plan(),{first:root('waiting')});remember('原端待输入');
 const verify=e.plan();e.close();e=new PilotOriginalEvidence(p,s);remember('关闭再开：等待原单读回');
 if(e.ingest(verify,{first:root('completed')})!=='invalid-observation')throw Error('old process token accepted');
 e.ingest(e.plan(),{first:{...root('completed'),http:404}});remember('原单暂不可读，保留上次记录');
 const original=root('completed');
 e.ingest(e.plan(),{first:original,pages:[],confirm:original});remember('主任务已结束，尚无产物');
 const id='msg_demo_result';
 const item={id,turn_id:s.turn,type:'message',role:'assistant',phase:'final_answer',status:'completed',
 content:[{type:'output_text',text:[s.challenge,'R-07,缺货','R-18,有货'].join('\n')}]};
 const page={scope:s,http:200,order:'asc',after:null,list:{object:'list',data:[item],first_id:id,last_id:id,has_more:false}};
 e.ingest(e.plan(),{first:original,pages:[page],confirm:original});remember('独立规则核对通过');
 if(e.review({verifier:s.verifier,...e.status().receipt})!=='reviewed-in-fixture')throw Error('fixture review failed');
 remember('独立验收模拟通过，渠道未发');
 const full={first:original,pages:[page],confirm:original};
 function ok(got,want){if(got!==want)throw Error('unexpected fixture transition: '+got);}
 ok(e.ingest(e.plan(),{first:root('failed')}),'original-terminal-conflict');
 remember('原单提供互相冲突的终态 · 锁定本轮验收');
 e.close();e=new PilotOriginalEvidence(p,s);remember('关闭再开 · 冲突锁仍在');
 ok(e.ingest(e.plan(),full),'quarantined-original-rematched');
 remember('同一件原单结果重新匹配 · 等待判断');
 const {generation,observation}=e.status().quarantine;
 ok(e.resolveFixtureQuarantine({owner:s.owner,generation,observation}),'fixture-confirmed-recheck-required');
 remember('台架负责人确认 · 重新回读');
 ok(e.ingest(e.plan(),full),'artifact-matched');
 remember('确认后重读通过 · 等待新的独立验收');
 ok(e.review({verifier:s.verifier,...e.status().receipt}),'reviewed-in-fixture');
 remember('新一轮验收模拟通过 · 渠道无发送');
 console.log(JSON.stringify(snapshot,null,2));
}finally{e.close();rmSync(dir,{recursive:true,force:true});}
