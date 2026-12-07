import fs from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateCatalog} from './capability-gates.mjs';
const entries=JSON.parse(fs.readFileSync(new URL('./evidence/make-agentcore-20261207.json',import.meta.url),'utf8'));
export function addDocumentedRuntimeRoutes(rows){
 const byId=validateCatalog(rows);
 for(const item of validateCatalog(entries).values()){
   const prior=byId.get(item.id);
   if(prior&&JSON.stringify(prior)!==JSON.stringify(item))throw Error('runtime route conflict: '+item.id);
   if(!prior)byId.set(item.id,item);
 }
 return [...byId.values()];
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [input,output]=process.argv.slice(2);
 const rows=JSON.parse(fs.readFileSync(input,'utf8'));
 fs.writeFileSync(output,JSON.stringify(addDocumentedRuntimeRoutes(rows),null,2)+'\n');
}
