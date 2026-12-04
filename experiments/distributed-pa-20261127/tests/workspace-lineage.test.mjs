import test from 'node:test';
import A from 'node:assert/strict';
import {projectWorkspaceLineage as projection} from '../workspace/workspace-lineage.mjs';
const auth={project:'fixture-project',region:'fixture-domestic',seat:'fixture-owner',scope:'fixture-qq',grant:3};
const bind=(key,over={})=>({...auth,work:'fixture-work-'+key,session:'fixture-session-'+key,...over});
const row=(key,kind,workspace,over={})=>({project:auth.project,region:auth.region,session:'fixture-session-'+key,kind,workspace:'fixture-files-'+workspace,verified:true,...over});
const a=bind('a'), b=bind('b'), c=bind('c');
const root=row('a','root','main');
const shared=row('b','shared','main',{parent:a.session});
const fork=row('c','fork','branch',{parent:b.session,checkpoint:'fixture-save-one',checkpointWorkspace:'fixture-files-main'});
const checkpoint={project:auth.project,region:auth.region,checkpoint:fork.checkpoint,workspace:fork.checkpointWorkspace,state:'saved'};
const view=(target,bindings,observations,reads=[checkpoint])=>projection(target,bindings,observations,reads);
const verified=relation=>({status:'verified',relation});
const unauthorized={status:'not_authorized'}, hold={status:'lineage_unconfirmed'};
test('parent, same-workspace child, and fork from an explicit saved checkpoint remain separate',()=>{
 for(const [who,relation] of [[a,'project_workspace'],[b,'shared_workspace'],[c,'from_checkpoint']])
  A.deepEqual(view(who,[a,b,c],[root,shared,fork]),verified(relation));
});
test('same workspace does not confer sibling, channel, current grant, or region authorization',()=>{
 for(const edit of [{seat:'fixture-other'},{scope:'fixture-discord'},{grant:2},{region:'fixture-intl'}])
  A.deepEqual(view({...b,...edit},[a,b,c],[root,shared,fork]),unauthorized);
 A.deepEqual(view(b,[a,c],[root,shared,fork]),unauthorized);
 A.deepEqual(view(b,[a,b,b,c],[root,shared,fork]),unauthorized);
});
test('missing checkpoint or parent, wrong backing workspace, and same-workspace fork never inherit evidence',()=>{
 for(const edit of [{checkpoint:undefined},{checkpointWorkspace:'fixture-files-other'},{workspace:'fixture-files-main'}])
  A.deepEqual(view(c,[a,b,c],[root,shared,{...fork,...edit}]),hold);
 A.deepEqual(view(c,[a,b,c],[root,fork]),hold);
 A.deepEqual(view(c,[a,b,c],[root,{...shared,region:'fixture-intl'},fork]),hold);
});
test('duplicates and ancestry cycles fail closed rather than borrowing a sibling’s branch',()=>{
 A.deepEqual(view(c,[a,b,c],[root,shared,fork,{...fork,verified:false}]),hold);
 A.deepEqual(view(c,[a,b,c],[root,{...shared,parent:c.session},fork]),hold);
 A.deepEqual(view(b,[a,b,c],[root,{...shared,workspace:'fixture-files-other'},fork]),hold);
});
test('workspace annotation has no writer, task state, receipt, path, or credential side effect',()=>{
 const row=Object.freeze({...shared,execution:'completed',receipt:'delivered',path:'/private-data'});
 const out=view(Object.freeze(b),Object.freeze([a,b,c]),Object.freeze([root,row,fork]));
 A.deepEqual(out,verified('shared_workspace'));
 A.doesNotMatch(JSON.stringify(out),/fixture-|private|receipt|execution/);
 const data={...shared,get workspace(){throw Error('unexpected getter');}};
 A.deepEqual(view(b,[a,b,c],[root,data,fork]),hold);
});

test('a reported fork needs a separate saved checkpoint read in the exact project and region',()=>{
 for(const reads of [[],[{...checkpoint,state:'working'}],[{...checkpoint,workspace:'fixture-files-else'}],
  [{...checkpoint,region:'fixture-intl'}],[checkpoint,{...checkpoint,state:'working'}]])
  A.deepEqual(view(c,[a,b,c],[root,shared,fork],reads),hold);
 A.deepEqual(view(b,[a,b,c],[root,shared,fork],[]),verified('shared_workspace'));
});
