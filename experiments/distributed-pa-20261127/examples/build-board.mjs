import fs from 'node:fs';
const get=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
const cut=s=>s.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const replayCode=(name,file,scope,count)=>{
 const replay=JSON.parse(get('./verified-'+file+'-replay.json'));
 if(replay.length!==count||replay.some(f=>f.scope!==scope||(file==='access'&&f.access.a.version===null?f.cards.length!==0:f.cards.length!==3)))throw Error('verified replay absent');
 return 'const '+name+'='+JSON.stringify(replay).replaceAll('<','\\u003c')+';\n';
};
const wiro=JSON.parse(get('./verified-wiro-replay.json'));
const wiroCases=[
 ['duplicate','in_progress',1],['platform','non_work_turn',0],['neighbor','awaiting_artifact',0],
 ['disagree','readback_not_settled',0],['original','awaiting_coordinator_review',0]
];
if(wiro.length!==wiroCases.length||wiro.some((f,i)=>
 Object.keys(f).sort().join(',')!=='decision,phase,readRequests'||
 JSON.stringify([f.phase,f.decision,f.readRequests])!==JSON.stringify(wiroCases[i])))
 throw Error('Wiro replay must contain only verified decisions and counts');
const wiroCode='const verifiedWiroReplay='+JSON.stringify(wiro)+';\n';
const postRun=JSON.parse(get('./verified-mcp-postrun-replay.json'));
const expectedPostRun=['submitted','declaration_changed','replacement_rejected','original_verified','accepted'];
if(postRun.length!==5||postRun.some((f,i)=>
 Object.keys(f).sort().join(',')!=='asOfVersion,cards,postRun,schema,scope'||f.scope!=='skill-rehearsal'||
 f.asOfVersion!==(i===4?8:7)||f.cards.length!==3||Object.keys(f.postRun).sort().join(',')!=='phase,runs'||
 f.postRun.phase!==expectedPostRun[i]||f.postRun.runs!==1||
 f.cards.find(c=>c.task==='merge')?.state!==(i===4?'ready':'blocked')))
 throw Error('Post-run replay must preserve the original approved result');
const mcpFence=JSON.parse(get('./verified-mcp-review-fence-replay.json'));
const expectedMcpFence=[
 ['generic_held',7,'reported','ready','blocked'],
 ['peer_accepted',12,'reported','accepted','blocked'],
 ['original_preview',12,'reported','accepted','blocked'],
 ['original_accepted',13,'accepted','accepted','ready']
];
if(mcpFence.length!==4||mcpFence.some((f,i)=>
 Object.keys(f).sort().join(',')!=='asOfVersion,cards,reviewFence,schema,scope'||f.scope!=='skill-rehearsal'||
 f.cards.length!==3||Object.keys(f.reviewFence).sort().join(',')!=='phase,runs'||f.reviewFence.runs!==1||
 !expectedMcpFence[i].every((x,j)=>x===[f.reviewFence.phase,f.asOfVersion,
 ...['registry-summary','peer','merge'].map(task=>f.cards.find(c=>c.task===task)?.state)][j])))
 throw Error('MCP acceptance replay must preserve dedicated original review');
const queue=JSON.parse(get('./verified-review-queue-replay.json'));
const qKeys=(v,keys)=>v&&Object.keys(v).sort().join(',')===keys;
const qName=new Set(['source','independent']);
if(queue.length!==4||queue.some((f,i)=>!qKeys(f,'phase,queue')||
 f.phase!==['priority','revoked','peer','accepted'][i]||
 (i===1?f.queue!==null:
  !qKeys(f.queue,'briefing,deliveryUnknown,merge,pending')||f.queue.deliveryUnknown!==1||f.queue.merge!=='blocked'||
  f.queue.briefing!==(i===3?'ready':'blocked')||f.queue.pending.length!==(i===3?1:2)||
  f.queue.pending.some((item,j)=>!qKeys(item,'task,waitingDirectTasks')||!qName.has(item.task)||
   item.task!==(i!==3&&j===0?'source':'independent')||item.waitingDirectTasks!==(item.task==='source'?2:0)))))
 throw Error('Review queue replay must use the authorized worklist and expose no data in the revoked frame');
const qCode='const verifiedReviewQueueReplay='+JSON.stringify(queue)+';\n';
const trace=JSON.parse(get('./verified-deliverable-trace-replay.json'));
const traceCases=[
 ['publish',[['source','verify_artifact'],['unknown','reconcile_delivery']],['digest','merge','publish']],
 ['publish',[['digest','ready_for_planning'],['unknown','reconcile_delivery']],['merge','publish']],
 ['alternate',[['digest','ready_for_planning']],['alternate']]
];
if(trace.length!==3||trace.some((f,i)=>{
 const [task,frontier,waiting]=traceCases[i];
 return !qKeys(f,'frontier,target,waiting')||!qKeys(f.target,'state,task')||
  f.target.task!==task||f.target.state!=='blocked'||f.frontier.some(c=>!qKeys(c,'next,task'))||
  JSON.stringify(f.frontier.map(c=>[c.task,c.next]))!==JSON.stringify(frontier)||
  JSON.stringify(f.waiting)!==JSON.stringify(waiting);
}))throw Error('Deliverable trace must only export verified target, waiting steps and blockers');
const traceCode='const verifiedDeliverableTraceReplay='+JSON.stringify(trace)+';\n';
const wait=JSON.parse(get('./verified-wait-compare-replay.json'));
const waitStatuses=['waiting_local','expired_wait_review','delivery_unknown','receipt_available'];
if(wait.length!==waitStatuses.length||wait.some((f,i)=>!qKeys(f,'merge,status')||
 f.status!==waitStatuses[i]||f.merge!=='blocked'))throw Error('Wait replay must export only the observed states');
const waitCode='const verifiedWaitCompareReplay='+JSON.stringify(wait)+';\n';
const zero=JSON.parse(get('./verified-bounded-zero-replay.json'));
const zeroCases=[['missing','artifact_unavailable'],['truncated','search_incomplete'],['reported','awaiting_coordinator_review'],['accepted','accepted_bounded_zero']];
if(zero.length!==4||zero.some((f,i)=>!qKeys(f,'brief,case,coverageCount,matchCount,merge,state')||
 !zeroCases[i].every((v,j)=>v===[f.case,f.state][j])||f.merge!=='blocked'||
 f.brief!==(i===3?'ready':'blocked')||f.coverageCount!==(i>=2?3:null)||f.matchCount!==(i>=2?0:null)))
 throw Error('Bounded-zero replay must distinguish evidence states and lock scope');
const zeroCode='const verifiedBoundedZeroReplay='+JSON.stringify(zero)+';\n';
const media=JSON.parse(get('./verified-wiro-media-replay.json'));
const mediaCases=[['unavailable','artifact_unavailable'],['replaced','media_scope_unproven'],
 ['restored','awaiting_coordinator_review'],['revoked','scope_unproven']];
if(media.length!==4||media.some((f,i)=>!qKeys(f,'decision,phase')||
 !mediaCases[i].every((v,j)=>v===[f.phase,f.decision][j])))
 throw Error('Wiro media replay must contain only the original fixture observations');
const mediaCode='const verifiedWiroMediaReplay='+JSON.stringify(media)+';\n';
const dify=JSON.parse(get('./verified-dify-replay.json'));
const difyCases=[
 ['original_received','running','ready','blocked'],
 ['owner_input','owner_input_required','ready','blocked'],
 ['peer_accepted','owner_input_required','accepted','blocked'],
 ['original_reported','reported','accepted','blocked'],
 ['original_accepted','accepted','accepted','ready']
];
if(dify.length!==5||dify.some((f,i)=>!qKeys(f,'main,merge,peer,phase')||
 !difyCases[i].every((v,j)=>v===[f.phase,f.main,f.peer,f.merge][j])))
 throw Error('Dify replay must preserve the separate hold, readback and acceptance');
const difyCode='const verifiedDifyReplay='+JSON.stringify(dify)+';\n';
const langflow=JSON.parse(get('./verified-langflow-isolation-replay.json'));
const langflowCases=[
 ['preview','awaiting_coordinator_review','ready'],['discarded','isolation_preflight_held','ready'],
 ['peer_ready','isolation_preflight_held','accepted'],['fresh_other','isolation_preflight_held','accepted']
];
if(langflow.length!==4||langflow.some((f,i)=>!qKeys(f,'begins,decision,merge,peer,phase')||
 f.begins!==1||f.merge!=='blocked'||!langflowCases[i].every((v,j)=>v===[f.phase,f.decision,f.peer][j])))
 throw Error('Langflow replay must keep the original result held during a deployment shift and let independent work advance');
const langflowCode='const verifiedLangflowIsolationReplay='+JSON.stringify(langflow)+';\n';
const gumloop=JSON.parse(get('./verified-gumloop-queue-replay.json'));
const gumloopCases=[
 ['queued','original_message_waiting_in_queue','ready'],
 ['missing','original_message_location_unknown','ready'],
 ['recorded','original_message_recorded_execution_unproven','accepted'],
 ['overlap','observations_overlap_recheck_original','accepted']
];
if(gumloop.length!==4||gumloop.some((f,i)=>!qKeys(f,'begins,decision,merge,peer,phase')||
 f.begins!==1||f.merge!=='blocked'||!gumloopCases[i].every((v,j)=>v===[f.phase,f.decision,f.peer][j])))
 throw Error('Gumloop replay must never export raw text or clear the original receipt fence');
const gumloopCode='const verifiedGumloopQueueReplay='+JSON.stringify(gumloop)+';\n';
const nod=JSON.parse(get('./verified-nod-correction-replay.json'));
const nodCases=[
 ['native_wait','owner_approval_in_native_session','ready'],
 ['revision_queued','owner_update_queued','ready'],
 ['old_wait_retired','superseded_wait','accepted'],
 ['turn_only','turn_succeeded_task_still_open','accepted'],
 ['result_read','original_result_pending_rivule_review','accepted'],
];
if(nod.length!==5||nod.some((f,i)=>!qKeys(f,'begins,decision,merge,peer,phase')||
 f.begins!==1||f.merge!=='blocked'||!nodCases[i].every((v,j)=>v===[f.phase,f.decision,f.peer][j])))
 throw Error('Nod replay must preserve native-session wait and coordinator acceptance boundaries');
const nodCode='const verifiedNodCorrectionReplay='+JSON.stringify(nod)+';\n';
const preflight=JSON.parse(get('./verified-provider-preflight-replay.json'));
const preflightCases=[
 ['broad_project','provider_key_broader_than_read','ready'],
 ['independent_peer_done','provider_key_broader_than_read','accepted'],
 ['new_binding_extra_write','provider_scope_not_verified','accepted'],
 ['exact_scope_demo','scope_matches_rehearsal_only','accepted']
];
if(preflight.length!==4||preflight.some((f,i)=>!qKeys(f,'begins,merge,peer,phase,preflight')||
 f.begins!==1||f.merge!=='blocked'||!preflightCases[i].every((v,j)=>v===[f.phase,f.preflight,f.peer][j])))
 throw Error('Provider scope replay must never move the original task or unlock review');
const preflightCode='const verifiedProviderPreflightReplay='+JSON.stringify(preflight)+';\n';
const regionMirror=JSON.parse(get('./verified-region-status-replay.json'));
const regionCases=[
 ['private','status_not_visible','ready'],['origin_wait','owner_input_at_origin','ready'],
 ['peer_accepted','owner_input_at_origin','accepted'],['revoked','status_not_visible','accepted'],
 ['origin_reported','origin_review_pending','accepted']
];
if(regionMirror.length!==5||regionMirror.some((f,i)=>!qKeys(f,'begins,merge,peer,phase,status')||
 f.begins!==1||f.merge!=='blocked'||!regionCases[i].every((v,j)=>v===[f.phase,f.status,f.peer][j])))
 throw Error('Regional mirror exports only enum states with the original review boundary');
const regionCode='const verifiedRegionStatusReplay='+JSON.stringify(regionMirror)+';\n';
const agno=JSON.parse(get('./verified-agno-status-replay.json'));
const agnoCases=[
 ['original_needs_input','provider_waits_for_input','ready'],
 ['peer_accepted_lookup_pending','lookup_in_progress','accepted'],
 ['retired_account_result_discarded','not_visible','accepted'],
 ['original_done_still_requires_acceptance','provider_done_review_required','accepted']
];
if(agno.length!==4||agno.some((f,i)=>!qKeys(f,'begins,merge,peer,phase,state')||
 f.begins!==1||f.merge!=='blocked'||!agnoCases[i].every((v,j)=>v===[f.phase,f.state,f.peer][j])))
 throw Error('Agno status must be enum-only, read-only and bound to one original dispatch');
const agnoCode='const verifiedAgnoStatusReplay='+JSON.stringify(agno)+';\n';
const coze=JSON.parse(get('./verified-coze-deployment-replay.json'));
const cozeCases=[
 ['refresh_no_remote_probe','blocked_automatic_keepalive','ready',0],
 ['one_query_peer_accepted','lookup_grant_already_used','accepted',1],
 ['same_address_old_response_discarded','old_deployment_not_verified','accepted',1],
 ['cold_reload_deadline_unknown','local_deadline_elapsed_unverified','accepted',1]
];
if(coze.length!==4||coze.some((f,i)=>!qKeys(f,'begins,calls,merge,peer,phase,state')||
 f.begins!==1||f.merge!=='blocked'||!cozeCases[i].every((v,j)=>v===[f.phase,f.state,f.peer,f.calls][j])))
 throw Error('Coze lifecycle projection must not operate the provider or retry any one-use lookup');
const cozeCode='const verifiedCozeDeploymentReplay='+JSON.stringify(coze)+';\n';
const conflict=JSON.parse(get('./verified-cross-seat-claims-replay.json'));
const conflictCases=[
 ['contradictory_hold','blocked','ready','ready'],
 ['contradictory_hold','blocked','ready','accepted'],
 ['stale_adjudication_discarded','blocked','ready','accepted'],
 ['adjudication_accepted','ready','accepted','accepted']
];
if(conflict.length!==4||conflict.some((f,i)=>!qKeys(f,'decision,independent,merge,originalRuns,review')||
 f.originalRuns!==2||!conflictCases[i].every((v,j)=>v===[f.decision,f.merge,f.review,f.independent][j])))
 throw Error('Cross-seat replay must only unlock after independent adjudication');
const conflictCode='const verifiedCrossSeatClaimsReplay='+JSON.stringify(conflict)+';\n';
const field=JSON.parse(get('./verified-field-claims-replay.json'));
const fieldCases=[
 ['two_originals_compared','blocked','ready','ready'],
 ['independent_task_accepted','blocked','ready','accepted'],
 ['shared_field_rejected','blocked','reported','accepted'],
 ['independent_field_accepted','ready','accepted','accepted']
];
if(field.length!==4||field.some((f,i)=>!qKeys(f,'decision,independent,merge,originalRuns,review')||
 f.originalRuns!==2||!fieldCases[i].every((v,j)=>v===[f.decision,f.merge,f.review,f.independent][j])))
 throw Error('Claim-specific evidence replay must use the current original pair and independent same-field support');
const fieldCode='const verifiedFieldClaimsReplay='+JSON.stringify(field)+';\n';
const windmill=JSON.parse(get('./verified-windmill-board-replay.json'));
const windmillCases=[
 ['denied','read_not_authorized','ready'],['missing','original_job_unavailable','ready'],
 ['peer_ready','original_job_unavailable','accepted'],['review_only','awaiting_coordinator_review','accepted']
];
if(windmill.length!==4||windmill.some((f,i)=>!qKeys(f,'begins,decision,merge,peer,phase')||
 f.begins!==1||f.merge!=='blocked'||!windmillCases[i].every((v,j)=>v===[f.phase,f.decision,f.peer][j])))
 throw Error('Windmill replay must show read-only original lookup and independent work without a resend');
const windmillCode='const verifiedWindmillBoardReplay='+JSON.stringify(windmill)+';\n';
const pool=JSON.parse(get('./verified-muse-pool-replay.json'));
const poolCases=[
 ['first_seat',1,'ready'],['region_denied',1,'ready'],['seat_limit',1,'ready'],
 ['peer_claimed',2,'leased'],['shared_limit',2,'accepted']
];
if(pool.length!==5||pool.some((f,i)=>!qKeys(f,'other,phase,slots')||
 !poolCases[i].every((v,j)=>v===[f.phase,f.slots,f.other][j])))
 throw Error('Muse replay must match the committed assignment capacity receipts');
const poolCode='const verifiedMusePoolReplay='+JSON.stringify(pool)+';\n';
const code=replayCode('verifiedMcpFenceReplay','mcp-review-fence','skill-rehearsal',4)+poolCode+traceCode+langflowCode+gumloopCode+nodCode+preflightCode+regionCode+agnoCode+cozeCode+conflictCode+fieldCode+windmillCode+difyCode+mediaCode+zeroCode+waitCode+qCode+wiroCode+replayCode('verifiedMcpPostRunReplay','mcp-postrun','skill-rehearsal',5)+replayCode('verifiedQwenReplay','qwenpaw','lab-room',6)+
 replayCode('verifiedViktorReplay','viktor','rivule-lab-us',4)+
 replayCode('verifiedCoordinatorReplay','coordinator','authority',5)+
 replayCode('verifiedReviewedReplay','reviewed','review-sandbox',5)+
 replayCode('verifiedEgressReplay','egress','boundary-fixture',4)+
 replayCode('verifiedClosureReplay','closure','boundary-fixture',4)+
 replayCode('verifiedReceiptReplay','receipt','boundary-fixture',4)+
 replayCode('verifiedArtifactReplay','artifact','boundary-fixture',4)+
 replayCode('verifiedDispatchReplay','dispatch','seat-preview',4)+
 replayCode('verifiedSettledReplay','settled','delivery-order',4)+
 replayCode('verifiedAccessReplay','access','authority',5)+
 replayCode('verifiedSkillReplay','skill','skill-rehearsal',5)+
 cut(get('../src/sdk/coordination-board.mjs').split('\n// Historical facts are scoped')[0])+'\n'+cut(get('./coordination-board-demo.mjs'));
if(/<\/script/i.test(code))throw new Error('unsafe inline literal');
process.stdout.write(get('./board-shell.html').replace('{{CODE}}',()=>code));
