import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const load=p=>readFileSync(p,'utf8');
const js=load('board.mjs'), json=load('traces.json').replace(/</g,'\\u003c');
if(/<\/script/i.test(js))throw Error('script boundary');
const hash=createHash('sha256').update(js).digest('base64');
writeFileSync('index.html',load('base.html').replace('{{HASH}}',()=>hash).replace('{{TRACE}}',()=>json).replace('{{SCRIPT}}',()=>js));
