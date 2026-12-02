import test from 'node:test';
import A from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {createNativeReadbackLab} from '../adapter/dsh-native-readback-lab.mjs';
const node='fixture-sender',peer='fixture-receiver',delegation='fixture-original';
const bind={node,peer,delegation,route:'RELAY'};
const packet=(deliveryStatus,status='QUEUED',revision=0)=>({
 found:true,direction:'OUTGOING',peerNodeId:peer,delegationId:delegation,deliveryStatus,status,revision});
test('DSH native status projection at pinned source emits independent transport and execution',async()=>{
 const src=readFileSync(process.env.DSH_TOOLS_SOURCE??new URL('../upstream/tools.ts',import.meta.url),'utf8');
 A.equal(createHash('sha256').update(src).digest('hex'),'faea5218861830731200bc79bdc5fa84505c4ab029989ed89818b6ba910845c1');
 const start=src.indexOf('    defineTool({\n      name: "get_delegation_status"');
 const end=src.indexOf('\n  const revise =',start);
 A.ok(start>=0&&end>start);
 const body=src.slice(start,end).slice(0,src.slice(start,end).lastIndexOf('\n    }),')+7);
 let rec;const reads=[];
 const def=vm.runInNewContext(body,{defineTool:x=>x,squad:{getDelegation:async id=>{reads.push(id);return rec;}}},{timeout:250});
 A.equal(def.name,'get_delegation_status');
 const lab=createNativeReadbackLab(bind);
 rec={id:delegation,direction:'OUTGOING',peerNodeId:peer,revision:0,updatedAt:'fixture',
    status:'QUEUED',deliveryStatus:'STORED_BY_RELAY',outputs:[]};
 A.deepEqual(lab.observe(1,node,await def.execute({delegationId:delegation})),{connection:'current',delivery:'STORED_BY_RELAY',execution:'QUEUED',decision:null});
 A.equal(lab.observe(2,node,undefined).connection,'unavailable');
 rec={...rec,status:'WAITING_HUMAN',revision:1};
 A.deepEqual(lab.observe(3,node,await def.execute({delegationId:delegation})),{connection:'current',delivery:'STORED_BY_RELAY',execution:'WAITING_HUMAN',decision:'receiver_decides'});
 rec={...rec,status:'COMPLETED',revision:2,summary:'fixture private text',outputs:[{type:'text',content:'fixture output'}]};
 const raw=await def.execute({delegationId:delegation});
 A.ok(raw.summary&&raw.outputs.length===1,'the native tool returns data that should stay on the node');
 const board=lab.observe(4,node,raw);
 A.deepEqual(board,{connection:'current',delivery:'STORED_BY_RELAY',execution:'COMPLETED',decision:'artifact_review_pending'});
 A.deepEqual(reads,[delegation,delegation,delegation]);
});
test('wrong peer, delegation, source node, or incoming task cannot upgrade the board',()=>{
 const lab=createNativeReadbackLab(bind);
 A.equal(lab.observe(1,node,packet('STORED_BY_RELAY')).connection,'current');
 for(const [i,p] of [{peerNodeId:'fixture-other'},{delegationId:'fixture-other'},{direction:'INCOMING'}].entries()){
  A.equal(lab.observe(i+2,node,{...packet('RECEIVED_BY_NODE','COMPLETED',3),...p}).connection,'unavailable');
 }
 A.equal(lab.observe(5,'fixture-other',packet('RECEIVED_BY_NODE','COMPLETED',3)).delivery,'STORED_BY_RELAY');
 A.equal(lab.observe(6,node,{found:false,code:'NOT_FOUND'}).execution,'QUEUED');
});
test('separate polling and execution watermarks; terminal conflicts and regressions held',()=>{
 const lab=createNativeReadbackLab(bind);
 A.equal(lab.observe(1,node,packet('RECEIVED_BY_NODE','RUNNING',1)).execution,'RUNNING');
 A.equal(lab.observe(3,node,packet('RECEIVED_BY_NODE','COMPLETED',2)).execution,'COMPLETED');
 A.equal(lab.observe(2,node,packet('RECEIVED_BY_NODE','RUNNING',1)).connection,'older_poll');
 A.equal(lab.observe(4,node,packet('RECEIVED_BY_NODE','FAILED',3)).connection,'conflict');
 A.equal(lab.observe(5,node,packet('STORED_BY_RELAY','COMPLETED',2)).connection,'conflict');
 A.equal(lab.observe(6,node,packet('DELIVERY_EXPIRED','FAILED',3)).connection,'conflict');
 A.equal(lab.observe(7,node,packet('RECEIVED_BY_NODE','COMPLETED',2)).decision,'artifact_review_pending');
});
test('snapshots are metadata-only; no body, URLs, or automatic actions',()=>{
 const lab=createNativeReadbackLab({...bind,route:'DIRECT'});
 const raw={...packet('RECEIVED_BY_NODE','COMPLETED',2),get summary(){throw Error('do not read');},get outputs(){throw Error('do not read');}};
 A.equal(lab.observe(1,node,packet('STORED_BY_RELAY')).connection,'unavailable');
 A.deepEqual(Object.keys(lab.observe(2,node,raw)),['connection','delivery','execution','decision']);
 A.deepEqual(Object.keys(lab),['observe']);
});

test('Direct signed receipt can advance delivery while execution revision remains unchanged',()=>{
 const lab=createNativeReadbackLab({...bind,route:'DIRECT'});
 A.equal(lab.observe(1,node,packet('WAITING_FOR_PEER')).delivery,'WAITING_FOR_PEER');
 A.deepEqual(lab.observe(2,node,packet('RECEIVED_BY_NODE')),
  {connection:'current',delivery:'RECEIVED_BY_NODE',execution:'QUEUED',decision:null});
 A.equal(lab.observe(3,node,packet('RECEIVED_BY_NODE','RUNNING',0)).connection,'conflict');
 A.equal(lab.observe(4,node,packet('RECEIVED_BY_NODE','RUNNING',1)).execution,'RUNNING');
});
