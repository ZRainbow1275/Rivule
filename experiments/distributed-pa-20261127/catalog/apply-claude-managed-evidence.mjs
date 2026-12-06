import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const evidence=JSON.parse(fs.readFileSync(new URL('./evidence/claude-managed-20261206.json',import.meta.url),'utf8'));
export function enrichClaudeManagedRows(matrix){
 return matrix.map(r=>r.id!==evidence.id?r:{
  ...r,
  reviewed:evidence.reviewed,
  routes:[...r.routes.filter(x=>x.mode!=='read'),structuredClone(evidence.route)],
  official:[...new Set([...r.official,...evidence.official])],
  limits:[...new Set([...r.limits,...evidence.limits])]
 });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [input,output]=process.argv.slice(2);
 const rows=JSON.parse(fs.readFileSync(input,'utf8'));
 fs.writeFileSync(output,JSON.stringify(enrichClaudeManagedRows(rows),null,2)+'\n');
}
