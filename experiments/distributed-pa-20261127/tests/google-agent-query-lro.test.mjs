import {validQueryBinding,projectGoogleQuery} from '../adapter/google-agent-query-lro.mjs';
const RESPONSE="type.googleapis.com/google.cloud.aiplatform.v1.AsyncQueryReasoningEngineResponse";
process.stdout.write((()=>{
const b={workspace:"lab",project:"synthetic",location:"us-central1",engine:"fake-engine",
  operationName:"projects/synthetic/locations/us-central1/operations/query-2",generation:7,expectedOutput:"gs://unused-lab/out.json"};
const R=(poll,o={},extra={})=>({...b,poll,http:200,operation:{name:b.operationName,...o},...extra});
const open=projectGoogleQuery(null,b,R(1));
const exact={"@type":RESPONSE,outputGcsUri:b.expectedOutput,result:"do-not-copy"};
const ok=projectGoogleQuery(open,b,R(2,{done:true,response:exact}));
const unavailable=projectGoogleQuery(open,b,R(3,{}, {http:404}));
const checks=[
["canonical provider operation",validQueryBinding(b)],
["untrusted path rejected",!validQueryBinding({...b,operationName:b.operationName+"/../5"})],
["decoder handles omitted protobuf false",open.execution==="open"&&!open.terminal],
["operation name echoed by provider",projectGoogleQuery(open,b,R(2,{name:b.operationName+"x"})).observation==="unverified_reply"],
["old grants cannot supply replies",projectGoogleQuery(open,b,R(2,{}, {generation:6}))===open],
["unrelated engine cannot supply reply",projectGoogleQuery(open,b,R(2,{}, {engine:"elsewhere"}))===open],
["foreign storage locator not trusted",projectGoogleQuery(open,b,R(2,{done:true,response:{...exact,outputGcsUri:"gs://other/object"}})).output==="unverified"],
["success separates pointer from verified file",ok.execution==="finished"&&ok.output==="pointer_matches"&&!JSON.stringify(ok).includes("unused-lab")&&!JSON.stringify(ok).includes("do-not-copy")],
["deployment LRO does not pass as execution",projectGoogleQuery(open,b,R(2,{done:true,response:{"@type":"other"}})).observation==="unverified_reply"],
["contradictory pending data rejected",projectGoogleQuery(open,b,R(2,{response:exact})).observation==="unverified_reply"],
["contradictory terminal data rejected",projectGoogleQuery(open,b,R(2,{done:true,response:exact,error:{code:1}})).observation==="unverified_reply"],
["cancellation only from terminal provider code",projectGoogleQuery(open,b,R(2,{done:true,error:{code:1,message:"private"}})).execution==="cancelled"],
["non-cancellation errors fail invocation",projectGoogleQuery(open,b,R(2,{done:true,error:{code:13}})).execution==="failed"],
["404 preserves known open record without resubmitting",unavailable.observation==="record_unavailable"&&unavailable.execution==="open"&&!unavailable.terminal],
["late poll ignored after 404",projectGoogleQuery(unavailable,b,R(2,{done:true,response:exact}))===unavailable],
["terminal cannot be overwritten by stale running",projectGoogleQuery(ok,b,R(4,{done:false}))===ok],
["authorization outage is not execution failure",projectGoogleQuery(open,b,R(2,{}, {http:403})).observation==="read_failed"]
];
const lines=checks.map(([name,ok],i)=>(ok?"ok ":"not ok ")+(i+1)+" - "+name);
if(checks.some(([,ok])=>!ok))throw Error(lines.join("\n"));
return "TAP version 13\n1.."+checks.length+"\n"+lines.join("\n")+"\n";
})());
