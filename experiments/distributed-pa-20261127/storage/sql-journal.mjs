// Isolated SQL adapter for the coordination experiment. Host provides its own
// serialized, all-or-nothing transaction implementation. No credentials, body,
// notifications or network requests are persisted here.
import {createHash} from 'node:crypto';
import {compareAcceptedClaims} from './compare-accepted-claims.mjs';
import {buildClaimLineageVerifier} from './verify-claim-lineage.mjs';
import {attemptKey,BoardConflict,createJournal,decide,mockWaitingPhase,projectBoard,projectDispatchPreview,reviewedDispatchFacts,reviewedSubmissionFacts} from '../src/sdk/coordination-board.mjs';
import {classifyWindmillPinnedFlowFixture} from '../adapter/windmill-pinned-flow-fixture.mjs';
import {classifyDifyWorkflowFixture} from '../adapter/dify-workflow-readback-fixture.mjs';
import {makeReviewedMockEgress,isRegisteredMockEgress} from './reviewed-mock-egress.mjs';
import {makeScopedValidator} from '../src/sdk/scoped-validator.mjs';
import {isMcpSkillSlot,needsMcpSkillCommit,isExpectedMcpSkillWriter} from './mcp-skill-authority.mjs';
const valid=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(x);
export function makeSqlJournal({sql,transactionSync,reviewedDispatch,difyFixture,windmillFixture,enlistMcpSkillFixture,claimComparisonFixture}) {
 if(typeof sql?.exec!=='function'||typeof transactionSync!=='function')throw new TypeError('transactional SQL required');
 if(enlistMcpSkillFixture!==undefined&&typeof enlistMcpSkillFixture!=='function')
  throw TypeError('host fixture enlistment must be a function');
 // Opt-in for this lab only: exact board and adjudication task, resolved by
 // the same trusted host and serialized transaction; not a generic permit.
 if(claimComparisonFixture!==undefined&&(!valid(claimComparisonFixture?.scope)||
    !valid(claimComparisonFixture?.task)||typeof claimComparisonFixture.resolve!=='function'))
  throw new TypeError('pinned claim comparison fixture required');
 const verifyLineage=claimComparisonFixture?.issuerRegistry===undefined?undefined:buildClaimLineageVerifier(claimComparisonFixture.issuerRegistry,{requireFieldGraph:claimComparisonFixture.requireFieldGraph===true});
 if(claimComparisonFixture?.requireFieldGraph===true&&!verifyLineage)throw new TypeError('field graph requires review issuers');
 const mcpSkillAuthority=Symbol('offline-mcp-skill-host');
 const resolver=reviewedDispatch?.resolve;
 const resultResolver=reviewedDispatch?.resolveMockResult;
 if(resultResolver!==undefined&&typeof resultResolver!=='function')throw new TypeError('host mock result resolver must be a function');
 if(reviewedDispatch!==undefined&&typeof resolver!=='function')throw TypeError('host dispatch resolver required');
 const mark=reviewedDispatch===undefined?null:makeScopedValidator(reviewedDispatch.validatorKey);
 const mock=makeReviewedMockEgress(sql,mark,reviewedDispatch?.mockEgress);
 // Explicit setup only in a sandbox or by a separately reviewed migration.
 function prepare(){
  return transactionSync(()=>{
   sql.exec('CREATE TABLE IF NOT EXISTS lab_coord_event (board TEXT NOT NULL, v INTEGER NOT NULL, event_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(board,v), UNIQUE(board,event_id))');
   sql.exec('CREATE TABLE IF NOT EXISTS lab_coord_outbox (board TEXT NOT NULL, v INTEGER NOT NULL, phase TEXT NOT NULL, task TEXT NOT NULL, PRIMARY KEY(board,v))');
   mock?.prepare();
  });
 }
 function read(board){
  if(!valid(board))throw new TypeError('invalid authority');
  const rows=[...sql.exec('SELECT v, body FROM lab_coord_event WHERE board = ? ORDER BY v ASC LIMIT 4097',board)];
  if(rows.length>4096)throw new Error('lab journal ceiling passed');
  const j=createJournal(board);
  for (let i=0;i<rows.length;i++){
   const o=JSON.parse(rows[i].body);
   if(rows[i].v!==i+1||o.version!==i+1)throw new Error('journal sequence corrupt');
   j.events.push(o);
  }
  return j;
 }
 function commit(decision,journal=read(decision.auth?.scope),internalAuthority){
  const command=decision.command;
  if(isMcpSkillSlot(journal.scope,command?.task)&&needsMcpSkillCommit(command.type)
    &&(internalAuthority!==mcpSkillAuthority||!isExpectedMcpSkillWriter(decision)))
   throw new BoardConflict('mcp_skill_host_commit_required');
  const scope=journal.scope;
  if(claimComparisonFixture?.scope===scope&&claimComparisonFixture.task===command?.task&&command.type==='accept'){
   const binding=claimComparisonFixture.resolve(journal);
   const comparison=compareAcceptedClaims({...binding,pin:verifyLineage?{...binding?.pin,scope}:binding?.pin,verifyLineage:verifyLineage&&((pin,items)=>verifyLineage(pin,items,binding?.fieldGraph))});
   const expected=comparison.proof&&createHash('sha256').update(comparison.proof.digestInput).digest('hex');
   if(!expected||expected!==command.artifact)throw new BoardConflict('claim_comparison_not_certified');
   if(verifyLineage&&comparison.decision==='adjudicated_preview'){
    const report=journal.events.findLast(x=>x.command?.task===command.task&&x.command.type==='reported'&&
      x.command.fence===command.fence&&x.command.artifact===command.artifact);
    if(!report||report.subject!==binding.decision.worker||report.command.receipt!==binding.decision.receipt)
     throw new BoardConflict('claim_comparison_not_certified');
   }
  }
  const result=decide(journal,decision);
  if(!result.event)return {...result,committed:false};
  const e=result.event;
  sql.exec('INSERT INTO lab_coord_event (board, v, event_id, body) VALUES (?,?,?,?)',scope,e.version,e.command.id,JSON.stringify(e));
  // This outbox is a projection/wakeup metadata queue, not a second sender.
  // A recovery process may reconcile an already committed begin but never
  // manufactures a new post permission from this row.
  sql.exec('INSERT INTO lab_coord_outbox (board, v, phase, task) VALUES (?,?,?,?)',scope,e.version,e.command.type,e.command.task);
  return {...result,committed:true};
 }
 // A bare journal writer cannot supply the extra review for a pinned lease.
 const append=({review:ignored,mockClose:untrustedClose,mockReceived:untrustedReceipt,...decision})=>transactionSync(()=>{
  const scope=decision.auth?.scope, c=decision.command;
  if(c?.type==='dify_checkpoint')throw new BoardConflict('dify_host_readback_required');
  if(c?.type==='mock_received')throw new BoardConflict('mock_outcome_requires_local_evidence');
  if(valid(scope)&&valid(c?.task)&&Number.isSafeInteger(c.fence)&&c.fence>0&&
    ['acknowledged','reconcile'].includes(c.type)&&isRegisteredMockEgress(sql,scope,c.task,c.fence))
   throw new BoardConflict('mock_outcome_requires_local_evidence');
  return commit(decision);
 });

 function identity(request,{scope,task,alias,phase}){
  if(!mark)throw new BoardConflict('reviewed_dispatch_disabled');
  if(![scope,task,alias].every(valid))throw new BoardConflict('not_authorized');
  // The resolver belongs to the host and must use the same transactional
  // authority as this journal, not an HTTP cache or client-supplied profile.
  const a=resolver(request,{scope,task,alias,phase});
  if(a?.auth?.scope!==scope||a.auth.role!=='coordinator'||!valid(a.auth.subject)||
     !Array.isArray(a.readable)||!a.readable.includes(task)||a.alias!==alias)
   throw new BoardConflict('not_authorized');
  return a;
 }
 function current(a,alias){
  if(a.budgetReviewed!==true)throw new BoardConflict('budget_unreviewed');
  const review={alias,reviewer:a.auth.subject,authorityEpoch:a.authorityEpoch,budgetEpoch:a.budgetEpoch,inputDigest:a.inputDigest};
  return {a,review};
 }
 function reviewPin(journal,task,a,review){
  const facts=reviewedDispatchFacts(journal,{auth:a.auth,task,readable:a.readable,profile:a.profile,review});
  return mark('dispatch-choice',[journal.scope,a.auth.subject],facts);
 }
 const inspectChoice=(request,{scope,task,alias})=>transactionSync(()=>{
  const {a,review}=current(identity(request,{scope,task,alias,phase:'inspect'}),alias);
  return {task,alias,selection:reviewPin(read(scope),task,a,review)};
 });
 const claimChoice=(request,{scope,task,alias,selection,id,at,expectedVersion,leaseMs})=>transactionSync(()=>{
  const {a,review}=current(identity(request,{scope,task,alias,phase:'claim'}),alias),j=read(scope);
  if(reviewPin(j,task,a,review)!==selection)throw new BoardConflict('dispatch_review_changed');
  const auth={scope,role:'worker',subject:a.profile.worker};
  return commit({auth,command:{type:'claim',id,task,worker:auth.subject,leaseMs},at,expectedVersion,profile:a.profile,review},j);
 });
 const beginChoice=(request,{scope,task,alias,id,at,expectedVersion,fence})=>transactionSync(()=>{
  const {a,review}=current(identity(request,{scope,task,alias,phase:'begin'}),alias);
  const result=commit({auth:{scope,role:'worker',subject:a.profile?.worker},command:{type:'begin',id,task,fence},
   at,expectedVersion,profile:a.profile,review});
  if(!mock||!result.committed)return result;
  mock.arm({scope,task,fence,alias,reviewer:a.auth.subject,beginVersion:result.version});
  return {...result,permit:null,simulation:'pending'};
 });
 function mockSlot(request,{scope,task,alias,fence},phase){
  if(!mock)throw new BoardConflict('mock_egress_disabled');
  const a=identity(request,{scope,task,alias,phase});
  const slot={scope,task,alias,fence,reviewer:a.auth.subject};
  return {a,slot,row:mock.read(slot)};
 }
 const inspectMockEgress=(request,input)=>transactionSync(()=>{
  const {row}=mockSlot(request,input,'mock-readback');
  return mock.project(row);
 });
 // No provider IO, polling timer, release, or replay. Query only the
 // original local record and, if needed, its exact point in the journal.
 const inspectMockWait=(request,input)=>transactionSync(()=>{
  if(!mock)throw new BoardConflict('mock_egress_disabled');
  const {scope,task,alias,fence}=input;
  const grant=()=>{
   const a=identity(request,{scope,task,alias,phase:'mock-wait'});
   if(a.canInspectMockWait!==true||!valid(a.authorityEpoch))throw new BoardConflict('mock_wait_not_authorized');
   return a;
  };
  const a=grant();
  const reviewer=a.auth.subject,epoch=a.authorityEpoch;
  const row=mock.read({scope,task,alias,fence,reviewer});
  let status='no_local_record';
  if(row){
   const j=read(scope),begin=j.events[row.begin_v-1];
   if(begin?.command.type!=='begin'||begin.command.task!==task||begin.command.fence!==fence)
    throw new BoardConflict('mock_wait_corrupt');
   const recorded=j.events.find(e=>e.version>row.begin_v&&e.command.type==='mock_received'&&e.command.task===task&&e.command.fence===fence);
   if(recorded&&(row.state!=='accepted'||recorded.subject!==reviewer||recorded.command.receipt!==row.receipt))
    throw new BoardConflict('mock_wait_corrupt');
   if(row.state==='closed_no_send'){
    const close=j.events[row.close_v-1];
    if(close?.command.type!=='mock_close'||close.command.task!==task||close.command.fence!==fence||close.subject!==reviewer)
     throw new BoardConflict('mock_wait_corrupt');
    status='closed_original';
   }else if(row.state==='accepted')status=recorded?'receipt_recorded':'receipt_available';
   else if(row.state==='unknown')status='delivery_unknown';
   else if(row.state==='pending')status=mockWaitingPhase(j,{auth:a.auth,task,fence,at:mock.clock()});
   else throw new BoardConflict('mock_wait_corrupt');
  }
  const current=grant();
  if(current.auth.subject!==reviewer||current.authorityEpoch!==epoch)throw new BoardConflict('mock_wait_grant_changed');
  return {status,simulation:true};
 });
 const consumeMockEgress=(request,input)=>transactionSync(()=>{
  const {a,slot,row}=mockSlot(request,input,'mock-consume');
  if(!row)throw new BoardConflict('mock_egress_not_armed');
  if(row.state!=='pending')return {...mock.project(row),duplicate:true};
  const {review}=current(a,slot.alias);
  const facts=reviewedSubmissionFacts(read(slot.scope),{auth:a.auth,task:slot.task,
   readable:a.readable,profile:a.profile,review,fence:slot.fence,at:mock.clock()});
  return mock.consume(slot,row,facts);
 });
 // Close only the original pending LOCAL record. The trusted resolver's
 // close entitlement is separate from the now possibly revoked send budget.
 const closeMockEgress=(request,input)=>transactionSync(()=>{
  const {a,slot,row}=mockSlot(request,input,'mock-close');
  if(a.canCloseMock!==true)throw new BoardConflict('mock_close_not_authorized');
  if(!row)throw new BoardConflict('mock_egress_not_armed');
  if(row.state==='closed_no_send')return {...mock.project(row),duplicate:true,closeVersion:row.close_v};
  if(row.state!=='pending')throw new BoardConflict('mock_not_closable');
  const j=read(slot.scope),begun=j.events[row.begin_v-1];
  if(begun?.command.type!=='begin'||begun.command.task!==slot.task||begun.command.fence!==slot.fence)
   throw new BoardConflict('mock_closure_corrupt');
  const result=commit({auth:a.auth,command:{type:'mock_close',id:input.id,task:slot.task,fence:slot.fence},
   at:mock.clock(),expectedVersion:input.expectedVersion,mockClose:true},j);
  if(!result.committed)throw new BoardConflict('mock_closure_corrupt');
  return {...mock.close(slot,row,result.version),duplicate:false,closeVersion:result.version};
 });
 // Bind only an already accepted local row into its original coordinator
 // attempt. This is receipt readback, never a new send or artifact acceptance.
 const recordMockReceipt=(request,input)=>transactionSync(()=>{
  const {a,slot,row}=mockSlot(request,input,'mock-record');
  if(a.canRecordMockReceipt!==true)throw new BoardConflict('mock_record_not_authorized');
  if(row?.state!=='accepted'||typeof row.receipt!=='string')throw new BoardConflict('mock_receipt_unconfirmed');
  const j=read(slot.scope),begun=j.events[row.begin_v-1];
  if(begun?.command.type!=='begin'||begun.command.task!==slot.task||begun.command.fence!==slot.fence)
   throw new BoardConflict('mock_receipt_corrupt');
  const prior=j.events.find(e=>e.command.type==='mock_received'&&e.command.task===slot.task&&e.command.fence===slot.fence);
  if(prior){
   if(prior.subject!==slot.reviewer||prior.command.receipt!==row.receipt)throw new BoardConflict('mock_receipt_corrupt');
   return {recorded:false,duplicate:true,version:prior.version,simulation:true};
  }
  const id=mark('mock-board-readback',[slot.scope,slot.reviewer],[slot.task,slot.fence,row.begin_v]);
  const result=commit({auth:a.auth,command:{type:'mock_received',id,task:slot.task,fence:slot.fence,receipt:row.receipt},
   at:mock.clock(),expectedVersion:input.expectedVersion,mockReceived:true},j);
  return {recorded:result.committed,duplicate:result.duplicate,version:result.version,simulation:true};
 });
 // Expired mock attempts can return a local artifact for review, not restart
 // a lease. Only a separately configured host resolver can attest same-store
 // evidence; request input supplies neither the artifact nor its receipt.
 const recordMockResult=(request,input)=>transactionSync(()=>{
  if(!resultResolver)throw new BoardConflict('mock_result_disabled');
  const {a,slot,row}=mockSlot(request,input,'mock-local-result');
  if(a.canRecordMockResult!==true)throw new BoardConflict('mock_result_not_authorized');
  if(row?.state!=='accepted'||typeof row.receipt!=='string')throw new BoardConflict('mock_receipt_unconfirmed');
  const j=read(slot.scope),begun=j.events[row.begin_v-1];
  const original=j.events.find(e=>e.version>row.begin_v&&e.command.type==='mock_received'&&e.command.task===slot.task&&e.command.fence===slot.fence);
  if(!original)throw new BoardConflict('mock_receipt_not_recorded');
  if(begun?.command.type!=='begin'||begun.command.task!==slot.task||begun.command.fence!==slot.fence||
    original.subject!==slot.reviewer||original.command.receipt!==row.receipt)throw new BoardConflict('mock_receipt_corrupt');
  const claim=j.events.slice(0,row.begin_v-1).findLast(e=>e.command.type==='claim'&&e.command.task===slot.task);
  const route=claim?.meta.route;
  if(!route||route.worker!==begun.subject||claim.meta.review?.reviewer!==slot.reviewer)throw new BoardConflict('mock_result_corrupt');
  const proof=resultResolver(request,{scope:slot.scope,task:slot.task,fence:slot.fence,beginVersion:row.begin_v,reviewer:slot.reviewer});
  if(proof?.scope!==slot.scope||proof.task!==slot.task||proof.fence!==slot.fence||proof.beginVersion!==row.begin_v||
   proof.receipt!==row.receipt||!(proof.bytes instanceof Uint8Array)||proof.bytes.length===0||proof.bytes.length>1048576)
   throw new BoardConflict('mock_result_unconfirmed');
  const artifact=createHash('sha256').update(proof.bytes).digest('hex');
  const key=attemptKey(slot.scope,slot.task,slot.fence);
  const id=mark('mock-local-result',[slot.scope,slot.reviewer],[slot.task,slot.fence,row.begin_v]);
  const attest=createHash('sha256').update(mark('mock-local-artifact',[slot.scope,slot.reviewer],[key,row.begin_v,row.receipt,artifact])).digest('hex');
  const result=commit({auth:a.auth,command:{type:'reconcile',id,task:slot.task,fence:slot.fence,attestation:attest},
   attestation:{verified:true,scope:slot.scope,task:slot.task,fence:slot.fence,key,worker:route.worker,provider:route.provider,lane:route.lane,
    digest:attest,receipt:row.receipt,verdict:'result_verified',artifact},
   at:mock.clock(),expectedVersion:input.expectedVersion},j);
  return {recorded:result.committed,duplicate:result.duplicate,version:result.version,simulation:true};
 });
 // Only a host-installed offline resolver supplies evidence. The request never
 // carries a response body, receipt, attestation, or human-input decision.
 const recordDifyFixture=(request,{scope,task,fence,expectedVersion,at,id})=>transactionSync(()=>{
  if(difyFixture?.enabled!==true||typeof difyFixture.resolve!=='function')throw new BoardConflict('dify_fixture_disabled');
  const key=attemptKey(scope,task,fence), target=Object.freeze({scope,task,fence,key});
  const grant=()=>{
   const g=difyFixture.resolve(request,target);
   if(g?.auth?.scope!==scope||g.auth.role!=='coordinator'||!valid(g.auth.subject)||!valid(g.epoch)||
      g.scope!==scope||g.task!==task||g.fence!==fence||g.key!==key||!valid(g.worker)||!valid(g.lane))
    throw new BoardConflict('dify_fixture_not_authorized');
   return g;
  };
  const g=grant(),j=read(scope);
  const p=projectBoard(j,{scope,selected:[task],readable:[task]});const c=p.cards[0];
  if(p.asOfVersion!==expectedVersion||c?.fence!==fence||c.worker!==g.worker||!['running','needs_review'].includes(c.state))
   return {state:'stale_or_closed',recorded:false};
  // One frozen host snapshot may be reclassified, but a changed grant or binding
  // invalidates it before any mutation. No network from this evidence reader.
  const seal=x=>JSON.stringify([x.auth.subject,x.epoch,x.worker,x.lane,x.binding?.source,
    x.binding?.instanceKey,x.binding?.appKey,x.binding?.runId,x.binding?.workflowId,
    x.binding?.version,x.binding?.attemptTag,x.binding?.inputDigest]);
  const fixed=seal(g);
  const {runId,version,inputDigest}=g.binding??{};
  const x=classifyDifyWorkflowFixture({enabled:true,binding:g.binding,read:g.read});
  const current=grant();
  if(seal(current)!==fixed)throw new BoardConflict('dify_fixture_grant_changed');
  const pause=x.state==='waiting_for_human_input';
  if((pause&&c.deliveryState==='owner_input_required')||(!pause&&x.state!=='awaiting_coordinator_review'))
   return {state:c.deliveryState==='owner_input_required'?'waiting_for_human_input':x.state,recorded:false};
  const verdict=pause?'owner_input_required':'result_verified',artifact=x.artifactDigest??null;
  const digest=createHash('sha256').update(JSON.stringify(['dify-offline-v1',key,runId,version,inputDigest,verdict,artifact])).digest('hex');
  const out=commit({auth:current.auth,expectedVersion,at,command:{type:'dify_checkpoint',id,task,fence,attestation:digest},
   attestation:{verified:true,scope,task,fence,key,worker:current.worker,lane:current.lane,digest,receipt:runId,inputDigest,verdict,artifact}},j);
  return {state:x.state,recorded:out.committed};
 });
 // Read-only and fixture-only. A missing remote read never releases the
 // original lease, creates another begin or changes downstream dependencies.
 const inspectWindmillFixture=(request,{scope,task,fence,expectedVersion})=>transactionSync(()=>{
  if(windmillFixture?.enabled!==true||typeof windmillFixture.resolve!=='function')throw new BoardConflict('windmill_fixture_disabled');
  const key=attemptKey(scope,task,fence),target=Object.freeze({scope,task,fence,key});
  const grant=()=>{
   const g=windmillFixture.resolve(request,target);
   if(g?.auth?.scope!==scope||g.auth.role!=='coordinator'||!valid(g.auth.subject)||!valid(g.epoch)||
      g.scope!==scope||g.task!==task||g.fence!==fence||g.key!==key||g.mayReadTask!==true||
      !valid(g.worker)||!valid(g.lane))
    throw new BoardConflict('windmill_fixture_not_authorized');
   return g;
  };
  const g=grant(),j=read(scope);
  const p=projectBoard(j,{scope,selected:[task],readable:[task]});
  const c=p.cards[0],state=x=>Object.freeze({state:x});
  if(p.asOfVersion!==expectedVersion||c?.fence!==fence||c.worker!==g.worker||c.state!=='running')return state('stale_or_closed');
  const matching=j.events.filter(e=>e.command.task===task&&e.command.fence===fence);
  const add=j.events.find(e=>e.command.task===task&&e.command.type==='add');
  const claim=j.events.filter(e=>e.command.task===task&&e.command.type==='claim')[fence-1];
  const starts=matching.filter(e=>e.command.type==='begin'&&e.subject===g.worker);
  const receipts=matching.filter(e=>e.command.type==='acknowledged'&&e.subject===g.worker);
  const {binding}=g;
  if(starts.length!==1||receipts.length!==1||receipts[0].version<=starts[0].version||
     claim?.meta?.route?.provider!=='windmill-pinned-flow'||claim.meta.route.lane!==g.lane||
     claim.meta.route.worker!==g.worker||receipts[0].command.receipt!==binding?.jobId||
     add?.command.inputDigest!==binding?.inputDigest) return state('original_binding_unproven');
  const seal=x=>JSON.stringify([x.auth.subject,x.epoch,x.worker,x.lane,x.binding?.instance,x.binding?.workspace,
    x.binding?.flowPath,x.binding?.versionId,x.binding?.attemptTag,x.binding?.inputDigest,x.binding?.jobId]);
  const frozen=seal(g);
  const result=classifyWindmillPinnedFlowFixture({enabled:true,binding,read:g.read});
  if(seal(grant())!==frozen)throw new BoardConflict('windmill_fixture_grant_changed');
  return state(result.state);
 });
 const project=input=>transactionSync(()=>projectBoard(read(input.scope),input));
 // Host-only complete projection; wrappers must explicitly authorize the
 // board and choose which (if any) readers can receive this snapshot.
 const projectAll=scope=>transactionSync(()=>{
  const j=read(scope),all=j.events.filter(e=>e.command.type==='add').map(e=>e.command.task);
  return projectBoard(j,{scope,selected:all,readable:all});
 });
 // Host code must derive approved active user, task scope and seat aliases
 // before this call. Do not expose these arguments as a client payload.
 const preview=input=>transactionSync(()=>projectDispatchPreview(read(input.auth?.scope),input));
 const outboxAfter=(board,after=0,limit=40)=>transactionSync(()=>{
  if(!valid(board)||!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new TypeError('invalid projection cursor');
  return [...sql.exec('SELECT v, phase, task FROM lab_coord_outbox WHERE board=? AND v>? ORDER BY v LIMIT ?',board,after,limit)]
   .map(row=>({version:row.v,phase:row.phase,task:row.task}));
 });
 // Host assembly only. The function is not returned in the journal facade, and
 // its authority is passed positionally inside this closure, never in a command.
 if(enlistMcpSkillFixture)enlistMcpSkillFixture(decision=>transactionSync(()=>{
  if(!isExpectedMcpSkillWriter(decision))throw new BoardConflict('mcp_skill_host_commit_required');
  return commit(decision,undefined,mcpSkillAuthority);
 }));
 return Object.freeze({prepare,append,project,projectAll,preview,outboxAfter,inspectChoice,claimChoice,beginChoice,inspectMockEgress,inspectMockWait,consumeMockEgress,closeMockEgress,recordMockReceipt,recordMockResult,recordDifyFixture,inspectWindmillFixture});
}
