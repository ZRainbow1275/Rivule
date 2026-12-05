import { observeDifyRun } from '../adapter/dify-agent-readback.mjs';
process.stdout.write((()=>{
const binding={installation:"selfhost-a",workspace:"sandbox",application:"fixture",runId:"r1"};
const rep=(poll,status="running",extra={})=>({...binding,poll,http:200,body:{run_id:"r1",status},...extra});
const first=observeDifyRun(null,binding,rep(1));
const missing=observeDifyRun(first,binding,rep(3,"running",{http:404}));
const done=observeDifyRun(missing,binding,rep(4,"succeeded",{body:{run_id:"r1",status:"succeeded",output:"synthetic-private-output"}}));
const checks=[
["running has no liveness claim",first.check==="execution_unconfirmed"&&!first.terminal],
["another installation ignored",observeDifyRun(first,binding,rep(2,"succeeded",{installation:"other"}))===first],
["another workspace ignored",observeDifyRun(first,binding,rep(2,"succeeded",{workspace:"other"}))===first],
["another application ignored",observeDifyRun(first,binding,rep(2,"succeeded",{application:"other"}))===first],
["body must name same native run",observeDifyRun(first,binding,rep(2,"succeeded",{body:{run_id:"r2",status:"succeeded"}})).check==="unverified_reply"],
["missing original record stays unresolved",missing.check==="record_unavailable"&&missing.providerStatus==="running"&&!missing.terminal],
["late response ignored after missing record",observeDifyRun(missing,binding,rep(2,"succeeded"))===missing],
["auth outage not execution failure",observeDifyRun(first,binding,rep(2,"running",{http:401})).check==="read_failed"],
["unexpected status stays unverified",observeDifyRun(first,binding,rep(2,"completed")).check==="unverified_reply"],
["terminal only from matching newer run",done.providerStatus==="succeeded"&&done.terminal],
["no payload or artifact/approval state stored",!JSON.stringify(done).includes("synthetic-private-output")&&!("artifact" in done)&&!("approval" in done)],
["terminal not reopened by a newer 404",observeDifyRun(done,binding,rep(5,"running",{http:404}))===done],
["failure preserved as provider status",observeDifyRun(first,binding,rep(2,"failed")).providerStatus==="failed"],
["cancelled recognized from provider result",observeDifyRun(first,binding,rep(2,"cancelled")).terminal],
["already-bound row cannot change identity",observeDifyRun(first,{...binding,runId:"r2"},rep(2))===first]
];
let pass=0;
const results=checks.map(([name,ok],i)=>{if(ok)pass++;return (ok?"ok ":"not ok ")+(i+1)+" - "+name});
if(pass!==checks.length)throw Error(results.join("\n"));
return "TAP version 13\n1.."+checks.length+"\n"+results.join("\n")+"\n";
})());
