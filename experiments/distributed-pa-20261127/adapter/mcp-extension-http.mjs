// Prepare a single modern MCP task read for an authorized HTTP transport.
// No endpoint resolution, credential, network, task creation or mutation here.
const version = '2026-07-28';
const extension = 'io.modelcontextprotocol/tasks';
const ns = 'io.modelcontextprotocol/';
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const label = x => typeof x === 'string' && x.length > 0 && x.length <= 128 &&
  x === x.trim() && !/[\u0000-\u001f\u007f]/u.test(x);
const taskHeader = x => typeof x === 'string' && x.length <= 512 &&
  /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/u.test(x) && !x.includes(',');
const id = x => (typeof x === 'string' && x.length > 0 && x.length <= 512 &&
  !/[\u0000-\u001f\u007f]/u.test(x)) || Number.isSafeInteger(x);

export function prepareTaskHttpRead(descriptor, clientInfo) {
  const {headers,request} = descriptor ?? {};
  const task = request?.params?.taskId;
  if (!obj(headers) || !obj(request) || !obj(request.params) ||
      request.jsonrpc !== '2.0' || !id(request.id) ||
      request.method !== 'tasks/get' || headers['Mcp-Method'] !== request.method ||
      !taskHeader(task) || headers['Mcp-Name'] !== task ||
      (Object.hasOwn(headers, 'MCP-Protocol-Version') && headers['MCP-Protocol-Version'] !== version) ||
      !label(clientInfo?.name) || !label(clientInfo?.version)) return null;

  // Rebuild the body. Native input, optional capabilities, overrides and
  // credentials supplied in arbitrary header/body fields are never forwarded.
  return {
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      Accept:'application/json, text/event-stream',
      'MCP-Protocol-Version':version,
      'Mcp-Method':'tasks/get',
      'Mcp-Name':task
    },
    body:JSON.stringify({
      jsonrpc:'2.0', id:request.id, method:'tasks/get', params:{
        taskId:task, _meta:{
          [ns+'protocolVersion']:version,
          [ns+'clientInfo']:{name:clientInfo.name,version:clientInfo.version},
          [ns+'clientCapabilities']:{extensions:{[extension]:{}}}
        }
      }
    })
  };
}
