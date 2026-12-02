import A from 'node:assert/strict';
import {writeFileSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

for(const [file,pattern,marker,target,count] of [
 ['coordinator-catchup','R14 deliverable dependency trace','RIVULE_TRACE_REPLAY','deliverable-trace',3],
 ['muse-scoped-fixture','Muse pool durable replay','RIVULE_MUSE_POOL_REPLAY','muse-pool',5],
 ['gumloop-queue-readback-fixture','Gumloop queue-to-transcript replay','RIVULE_GUMLOOP_REPLAY','gumloop-queue',4],
 ['board-provider-policy-replay','a broad status credential blocks','RIVULE_PROVIDER_PREFLIGHT_REPLAY','provider-preflight',4],
 ['region-status-mirror','region mirror replay','RIVULE_REGION_REPLAY','region-status',5],
 ['nod-task-session-fixture','Nod correction-to-result replay','RIVULE_NOD_BOARD_REPLAY','nod-correction',5],
 ['langflow-isolated-readback','Langflow deployment changed replay','RIVULE_LANGFLOW_BOARD_REPLAY','langflow-isolation',4],
 ['agno-a2a-checkpoint-receipt','same-name Agno account replacement','RIVULE_AGNO_STATUS_REPLAY','agno-status',4],
 ['cross-seat-claims','cross-seat contradiction','RIVULE_CROSS_SEAT_REPLAY','cross-seat-claims',4],
 ['cross-seat-claims','with verified field lineage','RIVULE_FIELD_REPLAY','field-claims',4],
 ['coze-deployment-board-replay','Coze lifecycle board replay','RIVULE_COZE_DEPLOYMENT_REPLAY','coze-deployment',4],
 ['windmill-board-fixture','Windmill read visibility replay','RIVULE_WINDMILL_BOARD_REPLAY','windmill-board',4],
 ['dify-board-fixture','original Dify pause','RIVULE_DIFY_REPLAY','dify',5],
 ['qwenpaw-board-fixture','QwenPaw loses response','RIVULE_BOARD_REPLAY','qwenpaw',6],
 ['viktor-board-fixture','A question survives cold restart','RIVULE_VIKTOR_REPLAY','viktor',4],
 ['coordinator-catchup','R06 offline board','RIVULE_COORDINATOR_REPLAY','coordinator',5],
 ['reviewed-dispatch','reviewed dispatch budget change board replay','RIVULE_REVIEWED_REPLAY','reviewed',5],
 ['reviewed-mock-egress','mock egress offline board','RIVULE_MOCK_EGRESS_REPLAY','egress',4],
 ['reviewed-mock-egress','mock closure offline board','RIVULE_MOCK_CLOSURE_REPLAY','closure',4],
 ['reviewed-mock-egress','mock receipt offline board','RIVULE_MOCK_RECEIPT_REPLAY','receipt',4],
 ['reviewed-mock-egress','R17 cold wait comparison','RIVULE_WAIT_COMPARE_REPLAY','wait-compare',4],
 ['reviewed-mock-egress','expired mock result reads only','RIVULE_MOCK_ARTIFACT_REPLAY','artifact',4],
 ['dispatch-preview','offline seat preview','RIVULE_DISPATCH_PREVIEW','dispatch',4],
 ['settled-delivery','settled offline board','RIVULE_SETTLED_REPLAY','settled',4],
 ['coordinator-catchup','R08 offline revoked view','RIVULE_ACCESS_REPLAY','access',5],
 ['coordinator-catchup','R13 review queue offline replay','RIVULE_REVIEW_QUEUE_REPLAY','review-queue',4],
 ['bounded-search-review-fixture','only explicit main-agent','RIVULE_BOUNDED_ZERO_REPLAY','bounded-zero',4],
 ['wiro-readback-fixture','Wiro offline evidence replay','RIVULE_WIRO_REPLAY','wiro',5],
 ['wiro-readback-fixture','Wiro media can disappear','RIVULE_WIRO_MEDIA_REPLAY','wiro-media',4],
 ['mcp-skill-board-fixture','MCP offline board replay','RIVULE_SKILL_REPLAY','skill',5],
 ['mcp-skill-board-fixture','MCP post-run artifact board replay','RIVULE_MCP_POSTRUN_REPLAY','mcp-postrun',5],
 ['mcp-skill-board-fixture','MCP reserved acceptance replay','RIVULE_MCP_FENCE_REPLAY','mcp-review-fence',4],
]){
 const source=fileURLToPath(new URL('../tests/'+file+'.test.mjs',import.meta.url));
 const t=spawnSync(process.execPath,['--no-warnings','--test','--test-name-pattern='+pattern,source],
  {encoding:'utf8',env:{...process.env,[marker]:'1'},timeout:10000});
 A.equal(t.status,0,t.stderr);
 const prefix=marker+':',lines=t.stdout.split('\n').filter(x=>x.includes(prefix));
 A.equal(lines.length,1);
 const frames=JSON.parse(lines[0].split(prefix)[1]);
 A.equal(frames.length,count);
 const path=new URL('./verified-'+target+'-replay.json',import.meta.url),json=JSON.stringify(frames,null,2)+'\n';
 if(process.argv.includes('--check'))A.equal(readFileSync(path,'utf8'),json);
 else writeFileSync(path,json);
 process.stdout.write('verified '+frames.length+' '+target+' board frames\n');
}
