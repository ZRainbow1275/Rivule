import test from 'node:test';
import A from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PilotOriginalEvidence,taskFor} from '../adapter/pilot-original-evidence.mjs';
const scope=Object.freeze({mode:'fixture',provider:'bailian-compatible',region:'cn-beijing',slot:'fixture-slot-one',
 owner:'fixture-owner-one',workspace:'fixture-ws-one',executor:'fixture-executor-one',verifier:'fixture-verifier-two',
 challenge:'fixture-audit-20261206',session:'fixture-session-one',turn:'fixture-turn-one',agent:'fixture-agent-one'});
const out='fixture-audit-20261206\nR-07,缺货\nR-18,有货';
const root=(stage='completed',o={})=>({http:200,scope,record:{id:scope.turn,session_id:scope.session,agent_id:scope.agent,subagent_id:null,object:'agent.session.turn',status:stage,completed_at:40,...o}});
const i=(id,t={})=>({id,turn_id:scope.turn,type:'message',role:'assistant',phase:'final_answer',status:'completed',content:[{type:'output_text',text:out}],...t});
const list=(data,after=null,has_more=false)=>({http:200,scope,order:'asc',after,list:{object:'list',data,first_id:data[0]?.id??null,last_id:data.at(-1)?.id??null,has_more}});
const full=()=>({first:root(),pages:[list([i('msg_first',{role:'user',content:[{type:'input_text',text:'RAW-PROMPT-IN-MEMORY-ONLY'}]})],null,true),list([i('msg_last')],'msg_first')],confirm:root()});
function sandbox(fn){
 const dir=mkdtempSync(join(tmpdir(),'rivule-pilot-')),p=join(dir,'witness.sqlite'),all=[];
 const open=(s=scope)=>{const obj=new PilotOriginalEvidence(p,s);all.push(obj);return obj;};
 try{return fn(open,p);}finally{for(const v of all)try{v.close();}catch{}rmSync(dir,{force:true,recursive:true});}
}
const action=(e,v)=>e.ingest(e.plan(),v);

test('one bound fixture slot may have one executor; separate local verifier',()=>sandbox(open=>{
 const a=open();
 for(const s of [{...scope,provider:'dsh-squad'},{...scope,mode:'live'},{...scope,region:'us-west-2'},{...scope,verifier:scope.executor},{...scope,slot:'slot-production'},{...scope,executor:'fixture-replacement'},{...scope,turn:'fixture-turn-two'}])A.throws(()=>open(s));
 for(const k of ['dispatch','send','resume','approve','notify','fetch','acceptLive'])A.equal(typeof a[k],'undefined');
 A.deepEqual(taskFor(scope).input.rows,[['R-07',0],['R-18',3]]);
}));
test('completion, independent evidence, review and external delivery stay separate',()=>sandbox(open=>{
 const a=open();A.equal(action(a,full()),'artifact-matched');
 const status=a.status();
 A.equal(status.lastOriginalStage,'completed');A.equal(status.manualReview,'pending');
 A.equal(status.realTrial,'awaiting-owner');A.equal(status.externalDelivery,'not-sent');
 for(const verifier of [scope.owner,scope.executor,'fixture-third-party'])A.equal(a.review({verifier,...status.receipt}),false);
 A.equal(a.review({verifier:scope.verifier,...status.receipt,digest:'wrong'}),false);
 const witness={verifier:scope.verifier,...status.receipt};
 A.equal(a.review(witness),'reviewed-in-fixture');
 A.equal(a.review(witness),'already-reviewed');
 A.equal(a.status().manualReview,'fixture-reviewed');A.equal(a.status().externalDelivery,'not-sent');
}));
test('one currently issued read across two connections, old reply cannot overwrite',()=>sandbox(open=>{
 const a=open(),b=open(),ta=a.plan(),tb=b.plan();
 A.equal(a.ingest(ta,full()),'stale-observation');
 A.equal(b.ingest(tb,full()),'artifact-matched');
 A.equal(a.ingest(ta,full()),'invalid-observation');
 A.equal(a.ingest({kind:tb.kind,seq:tb.seq},full()),'invalid-observation');
 A.equal(a.status().artifact,'verified-synthetic');
}));
test('cold reopen preserves the historical pin and hides pending/failing confirmations',()=>sandbox(open=>{
 const a=open();A.equal(action(a,full()),'artifact-matched');
 const witness={verifier:scope.verifier,...a.status().receipt};
 A.equal(a.review(witness),'reviewed-in-fixture');
 a.close();
 const b=open();A.equal(b.status().manualReview,'fixture-reviewed');
 const n=b.plan();A.equal(b.status().receipt,null);A.equal(b.review(witness),false);
 const gone={first:{...root(),http:404}};
 A.equal(b.ingest(n,gone),'root-read-unconfirmed');A.equal(b.status().lastOriginalStage,'completed');
 A.equal(b.status().manualReview,'pending');A.equal(b.status().receipt,null);
 A.equal(action(b,full()),'artifact-matched');A.equal(b.status().manualReview,'fixture-reviewed');
}));
for(const stage of ['waiting','in_progress','failed','cancelled'])test(stage+' never creates a verified artifact',()=>sandbox(open=>{
 const a=open();A.equal(action(a,{...full(),first:root(stage)}),'original-'+stage);A.equal(a.status().artifact,'unverified');
}));
const mutations=[
 ['wrong-scope',x=>x.first.scope={...scope,workspace:'fixture-other'},'root-read-unconfirmed'],
 ['wrong-subagent',x=>x.first.record.subagent_id='fixture-subagent','original-root-unverified'],
 ['changed-completion-clock',x=>x.confirm.record.completed_at+=1,'root-changed-during-items'],
 ['missing-completion-clock',x=>x.first.record.completed_at=null,'terminal-clock-unverified'],
 ['wrong-cursor',x=>x.pages[1].after='msg_other','item-page-lineage'],
 ['missing-page',x=>x.pages.pop(),'item-pages-unfinished'],
 ['extra-page',x=>x.pages.push(list([])),'item-page-lineage'],
 ['reversed-page',x=>x.pages[0].order='desc','item-page-lineage'],
 ['bad-envelope',x=>x.pages[0].list.last_id='forged','item-page-envelope'],
 ['missing-page-object',x=>x.pages[0]=null,'item-page-lineage'],
 ['second-page-http-error',x=>x.pages[1].http=502,'item-page-lineage'],
 ['item-from-child',x=>x.pages[1].list.data[0].turn_id='fixture-child','item-id-or-turn-conflict'],
 ['duplicate-item',x=>{const y=x.pages[0].list.data[0];x.pages[1]=list([y],'msg_first');},'item-id-or-turn-conflict'],
 ['two-final-items',x=>x.pages[1]=list([i('msg_second'),i('msg_last')],'msg_first'),'final-message-ambiguous'],
 ['none-final-items',x=>x.pages[1].list.data[0].phase='commentary','final-message-ambiguous'],
 ['unfinished-final',x=>x.pages[1].list.data[0].status='in_progress','final-message-invalid'],
 ['wrong-answer',x=>x.pages[1].list.data[0].content[0].text=out.replace('缺货','有货'),'inventory-result-mismatch'],
 ['previous-proof',x=>x.pages[1].list.data[0].content[0].text=out.replace(scope.challenge,'fixture-previous-run'),'inventory-result-mismatch'],
 ['extra-text',x=>x.pages[1].list.data[0].content[0].text='解释：'+out,'inventory-result-mismatch'],
 ['paging-budget',x=>x.pages=Array(6).fill(x.pages[0]),'item-page-budget'],
 ['confirmation-not-200',x=>x.confirm.http=403,'root-changed-during-items'],
 ['changed-terminal',x=>x.confirm.record.status='failed','root-changed-during-items'],
];
for(const [title,mut,expected] of mutations)test(title,()=>sandbox(open=>{
 const a=open(),x=full();mut(x);
 A.equal(action(a,x),expected);A.equal(a.status().receipt,null);
 A.equal(a.review({verifier:scope.verifier}),false);
}));
test('later different root terminal or replaced matching answer ID quarantines success',()=>sandbox(open=>{
 const a=open();A.equal(action(a,full()),'artifact-matched');
 A.equal(action(a,{...full(),first:root('failed')}),'original-terminal-conflict');
 A.equal(a.status().lastOriginalStage,'completed');A.equal(a.status().receipt,null);
 const alt=full();alt.pages[1]=list([i('msg_replaced')],'msg_first');
 A.equal(action(a,alt),'original-artifact-conflict');A.equal(a.status().receipt,null);
}));
test('disk and card contain no prompt, final text, actor IDs or approval data',()=>sandbox((open,path)=>{
 const a=open(),f=full();
 f.first.record.reason='HIDDEN-PROVIDER-DETAIL';
 f.pages[1].list.data[0].credential='NEVER-STORE-A-CREDENTIAL';
 A.equal(action(a,f),'artifact-matched');a.close();
 const dumps=[readFileSync(path).toString('utf8'),JSON.stringify(open().status())];
 for(const b of dumps)for(const secret of ['RAW-PROMPT-IN-MEMORY-ONLY',scope.executor,scope.verifier,scope.turn,'msg_last',out,'HIDDEN-PROVIDER-DETAIL','NEVER-STORE-A-CREDENTIAL'])A(!b.includes(secret),secret);
}));
test('challenge or original may not be attached to a second slot in the same ledger',()=>sandbox(open=>{
 const a=open();A.equal(action(a,full()),'artifact-matched');
 const n={...scope,slot:'fixture-second-slot',challenge:'fixture-new-challenge',turn:'fixture-other-turn'};
 A.throws(()=>open({...n,challenge:scope.challenge}));
 A.throws(()=>open({...n,turn:scope.turn}));
 const second=open(n);A.equal(second.status().observation,'not-read');
 A.equal(a.status().artifact,'verified-synthetic');
}));
test('waiting points only to the original; a missing fresh read removes the action',()=>sandbox(open=>{
 const a=open();A.equal(action(a,{first:root('waiting')}),'original-waiting');
 A.equal(a.status().providerAction,'inspect-original');
 A.equal(action(a,{first:{...root(),http:404}}),'root-read-unconfirmed');
 A.equal(a.status().lastOriginalStage,'waiting');
 A.equal(a.status().providerAction,'none');A.equal(a.status().manualReview,'pending');
}));
