import { selectReadRoute } from "./preflight.mjs";
const base = {surface:"rest",exactOriginal:true,workspaceApproved:true,metadataOnly:true,projectBound:true,scopes:["execution:read"]};
const cases = [
 [{}, "rest-metadata-candidate"],
 [{surface:"instance-mcp",name:"get_workflow_execution"}, "reference-only"],
 [{surface:"instance-mcp",name:"get_execution"}, "reference-only"],
 [{surface:"instance-mcp",clientToolFilter:true}, "reference-only"],
 [{projectBound:false}, "manual"],
 [{metadataOnly:false}, "manual"],
 [{scopes:["execution:read","execution:retry"]}, "manual"],
 [{exactOriginal:false}, "manual"],
 [{workspaceApproved:false}, "manual"],
 [{surface:"workflow-trigger"}, "manual"]
];
for (const [changes,want] of cases) {
  const got=selectReadRoute({...base,...changes});
  if (got !== want) throw new Error(JSON.stringify({changes,want,got}));
}
