// Dedicated offline bridge. No proof, permit, third-party description or
// provider route is exposed by the visual replay. Never register for egress.
import {createHash} from 'node:crypto';
import {makeMcpSkillFixture,makeMcpSkillBundleFixture} from '../adapter/mcp-skill-fixture.mjs';
import {makeSqlJournal} from './sql-journal.mjs';
import {mcpSkillSlot} from './mcp-skill-authority.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
const {scope,task,worker,subject}=mcpSkillSlot;
export const localSkillCard=Object.freeze({scope,task,worker,subject,capability:'skill.fixture.read',
 inputDigest:sha('{"region":"cn"}')});
const auth=Object.freeze({scope,subject:worker,role:'worker'});
export const localSkillProfile=Object.freeze({worker,provider:'local-synthetic',lane:'offline-mcp-skill',
 dataRegions:Object.freeze(['cn-mainland']),capabilities:Object.freeze([localSkillCard.capability]),ready:true,authorized:true});
const hold=reason=>({phase:'holding',reason});
export const makeMcpSkillBoardFixture=deps=>openBoardFixture(deps,false);
export function makeMcpSkillBundleBoardFixture(deps={}){
 if(typeof deps.resolveBundle!=='function')throw TypeError('bundle registry required');
 return openBoardFixture(deps,true);
}
function openBoardFixture({enabled=false,sql,transactionSync,resolve,resolveApproval,clock,validatorKey,resolveBundle}={},strict){

 if(enabled!==true||![transactionSync,resolve,resolveApproval,clock].every(x=>typeof x==='function'))
  throw TypeError('offline board fixture disabled');
 let enlisted=false;
 // Only fixed synchronous lab code can be enlisted; no remote callback.
 const joined=fn=>enlisted?fn():transactionSync(fn);
 let fixtureCommit;
 const board=makeSqlJournal({sql,transactionSync:joined,enlistMcpSkillFixture:commit=>{fixtureCommit=commit;}});board.prepare();
 const makeLab=strict?makeMcpSkillBundleFixture:makeMcpSkillFixture;
 const lab=makeLab({enabled:true,sql,transactionSync:joined,resolveApproval,clock,validatorKey,resolveBundle,
  resolve(request){
   const p=resolve(request);
   return p?.board===scope&&p?.subject===subject&&p?.job===task?p:null;
  }});
 transactionSync(()=>sql.exec(`CREATE TABLE IF NOT EXISTS lab_mcp_artifact_v1 (
  board TEXT NOT NULL, task TEXT NOT NULL, fence INTEGER NOT NULL, report_v INTEGER NOT NULL,
  epoch TEXT NOT NULL, invocation TEXT NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY(board,task,fence), UNIQUE(board,invocation)
 )`));
 const inspect=args=>lab.inspect({...args,job:task});
 const propose=args=>lab.propose({...args,job:task});
 function run({candidate,expectedVersion,at,fence}){
  return transactionSync(()=>{
   enlisted=true;
   try{
    const initialEpoch=resolve(candidate.request)?.policyEpoch;
    const plan=propose(candidate);
    if(plan.phase!=='awaiting_approval')return plan;
    if(candidate.inputs.region!=='cn')return hold('fixture_card_inputs_changed');
    const snap=board.projectAll(scope),card=snap.cards.find(c=>c.task===task);
    if(snap.asOfVersion!==expectedVersion||card?.state!=='leased'||card.fence!==fence||card.worker!==worker||
      card.capability!==localSkillCard.capability)return hold('board_changed');
    // Verify and spend the exact approval before generating board events.
    // A failed append rolls the receipt and all three board events back.
    const out=lab.run({...candidate,job:task});
    if(out.phase!=='result_for_review')return out;
    const bytes=Buffer.from(JSON.stringify(out.output),'utf8'),artifact=sha(bytes);
    const receipt='fixture-'+sha(out.receipt).slice(0,48);
    let version=expectedVersion;
    for(const [type,fields] of [['begin',{}],['acknowledged',{receipt}],['reported',{receipt,artifact}]]){
     const next=fixtureCommit({auth,at,expectedVersion:version,profile:localSkillProfile,
      command:{type,task,id:'local-skill-'+fence+'-'+type,fence,...fields}});
     if(!next.committed||type==='begin'&&next.permit?.inputDigest!==localSkillCard.inputDigest)
      throw Error('fixture card plan changed');
     version=next.version;
    }
    // Synthetic count bytes only. Sealed to the original reported event and
    // original spent invocation in the same transaction; never replace rows.
    const owner=resolve(candidate.request);
    if(owner?.active!==true||owner.role!=='coordinator'||owner.mode!=='offline-fixture'||owner.board!==scope||
      owner.subject!==subject||owner.job!==task||!owner.rights?.has('skill:fixture:run')||
      owner.policyEpoch!==initialEpoch||typeof initialEpoch!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(initialEpoch))throw Error('fixture binding changed');
    if(strict&&propose(candidate).operation!==out.operation)throw Error('fixture bundle changed');
    sql.exec('INSERT INTO lab_mcp_artifact_v1 (board,task,fence,report_v,epoch,invocation,bytes) VALUES (?,?,?,?,?,?,?)',
      scope,task,fence,version,owner.policyEpoch,out.invocation??out.operation,bytes);
    return {phase:out.phase,output:out.output,artifact,version};
   }finally{enlisted=false}
  });
 }
 // No provider access, schema refresh or rerun occurs here. This examines the
 // immutable copy handed to the host by the original synthetic invocation.
 function reconcile(request,{fence,reportVersion,seenArtifact,expectedVersion}={},accept=false){
  return transactionSync(()=>{
   enlisted=true;
   try{
    const p=resolve(request);
    if(p?.active!==true||p.role!=='coordinator'||p.mode!=='offline-fixture'||p.subject!==subject||
      p.board!==scope||p.job!==task||!(p.rights instanceof Set)||!p.rights.has('skill:fixture:accept'))
     return hold('review_binding_required');
    if(!Number.isSafeInteger(fence)||fence<1||!Number.isSafeInteger(reportVersion)||reportVersion<1)
     return hold('artifact_binding_required');
    const snap=board.projectAll(scope),card=snap.cards.find(c=>c.task===task);
    if(!card||card.fence!==fence||card.worker!==worker||card.capability!==localSkillCard.capability||
      !['reported','accepted'].includes(card.state))return hold('board_changed');
    const row=[...sql.exec('SELECT report_v,epoch,invocation,bytes FROM lab_mcp_artifact_v1 WHERE board=? AND task=? AND fence=?',scope,task,fence)][0];
    if(!row||row.report_v!==reportVersion||row.epoch!==p.policyEpoch||
      !(row.bytes instanceof Uint8Array)||row.bytes.length>80||row.bytes.length<1)
     return hold('artifact_unverified');
    const artifact=sha(row.bytes),run=[...sql.exec('SELECT receipt FROM lab_mcp_skill_once_v1 WHERE invocation=?',row.invocation)][0];
    const event=[...sql.exec('SELECT body FROM lab_coord_event WHERE board=? AND v=?',scope,reportVersion)][0];
    let q,output;try{q=JSON.parse(event?.body);output=JSON.parse(Buffer.from(row.bytes).toString('utf8'));}catch{return hold('artifact_unverified')}
    if(!run||q?.version!==reportVersion||q?.subject!==worker||q?.role!=='worker'||
      q?.command?.type!=='reported'||q.command.task!==task||q.command.fence!==fence||
      q.command.receipt!=='fixture-'+sha(run.receipt).slice(0,48)||q.command.artifact!==artifact||
      !output||!Number.isSafeInteger(output.count)||output.count<0||
      Buffer.from(row.bytes).toString('utf8')!==JSON.stringify({count:output.count}))
     return hold('artifact_unverified');
    if(accept&&(typeof seenArtifact!=='string'||seenArtifact!==artifact))return hold('artifact_review_changed');
    const id='local-skill-'+fence+'-accept';
    if(card.state==='accepted'){
     const old=[...sql.exec('SELECT body FROM lab_coord_event WHERE board=? AND v=?',scope,card.taskVersion)][0],event=JSON.parse(old?.body??'null');
     if(event?.command?.id!==id||event.command.type!=='accept'||event.role!=='coordinator'||event.subject!==subject||
       event.command.task!==task||event.command.fence!==fence||event.command.artifact!==artifact)return hold('board_changed');
     return accept?{phase:'accepted',version:card.taskVersion,duplicate:true}
       :{phase:'accepted',output,artifact,reportVersion,version:snap.asOfVersion};
    }
    if(!accept)return {phase:'artifact_ready_for_review',output,artifact,reportVersion,version:snap.asOfVersion};
    if(expectedVersion!==snap.asOfVersion||card.taskVersion!==reportVersion)return hold('board_changed');
    const result=fixtureCommit({auth:{scope,subject,role:'coordinator'},at:clock(),expectedVersion,
      command:{type:'accept',id,task,fence,artifact}});
    return {phase:'accepted',version:result.version,duplicate:false};
   }finally{enlisted=false}
  });
 }
 return Object.freeze({inspect,propose,run,readArtifact:(r,selection)=>reconcile(r,selection),
   acceptArtifact:(r,selection)=>reconcile(r,selection,true)});
}
