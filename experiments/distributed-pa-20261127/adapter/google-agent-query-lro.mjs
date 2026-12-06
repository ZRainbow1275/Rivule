// Google Agent Platform query LRO only. No dispatch, object reads, or networking.
const RESPONSE="type.googleapis.com/google.cloud.aiplatform.v1.AsyncQueryReasoningEngineResponse";
const scope=["workspace","project","location","engine","operationName","generation"];
const segment=/^[A-Za-z0-9_-]+$/;
export function validQueryBinding(b) {
  return !!b && ["workspace","project","location","engine"].every(k =>
    typeof b[k]==="string" && segment.test(b[k])) &&
    Number.isSafeInteger(b.generation) && b.generation>0 &&
    typeof b.operationName==="string" && b.operationName.startsWith(
      "projects/"+b.project+"/locations/"+b.location+"/operations/") &&
    b.operationName.split("/").length===6 && segment.test(b.operationName.split("/").at(-1));
}
export function projectGoogleQuery(previous,b,receipt) {
  if (!validQueryBinding(b) || !receipt || !scope.every(k => b[k]===receipt[k] &&
        (!previous || b[k]===previous[k])) || previous?.terminal ||
      !Number.isSafeInteger(receipt.poll) || receipt.poll<1 || receipt.poll<=(previous?.poll??0)) return previous;
  const next={...Object.fromEntries(scope.map(k=>[k,b[k]])),poll:receipt.poll,
    execution:previous?.execution??"unknown",terminal:false,output:"unverified"};
  if(receipt.http===404)return {...next,observation:"record_unavailable"};
  if(receipt.http!==200)return {...next,observation:"read_failed"};
  const o=receipt.operation;
  if(!o||o.name!==b.operationName||(o.done!==undefined&&typeof o.done!=="boolean"))
    return {...next,observation:"unverified_reply"};
  if(o.done!==true)
    return o.error!==undefined||o.response!==undefined
      ? {...next,observation:"unverified_reply"}:{...next,observation:"pending",execution:"open"};
  if((o.error===undefined)===(o.response===undefined))
    return {...next,observation:"unverified_reply"};
  if(o.error!==undefined){
    const code=o.error?.code;
    if(!Number.isInteger(code)||code<1||code>16)return {...next,observation:"unverified_reply"};
    return {...next,observation:"terminal",terminal:true,execution:code===1?"cancelled":"failed"};
  }
  if(o.response?.["@type"]!==RESPONSE)return {...next,observation:"unverified_reply"};
  const uri=o.response.outputGcsUri;
  return {...next,observation:"terminal",terminal:true,execution:"finished",
    output:typeof b.expectedOutput==="string"&&b.expectedOutput.startsWith("gs://")&&uri===b.expectedOutput
      ?"pointer_matches":"unverified"};
}
