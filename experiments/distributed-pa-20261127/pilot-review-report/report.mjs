import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const hasShape=(x,fields)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const evidence=['unknown','matched','mismatch'];
const human=['pending','approved','rejected'];
const tally=x=>x===null||Number.isSafeInteger(x)&&x>=0;
const names={bailian:'百炼现有原单',dsh:'DSH 跨设备',claude:'Claude Managed Agents'};
const label=(value,dict)=>dict[value];
const observed={unknown:'待核',matched:'吻合',mismatch:'不符'};
const check={pending:'待验收',approved:'通过',rejected:'退回'};
const definitions=['case','route','observation','original','file','review','duplicateRuns','outbound','operatorSteps'];

export function renderFixtureReport(row){
 if(!hasShape(row,definitions)||typeof row.case!=='string'||!/^fixture-[a-z0-9-]{2,40}$/.test(row.case)||
    !Object.hasOwn(names,row.route)||row.observation!=='offline-rehearsal'||
    !evidence.includes(row.original)||!evidence.includes(row.file)||!human.includes(row.review)||
    ![row.duplicateRuns,row.outbound,row.operatorSteps].every(tally))throw Error('unsupported fixture evidence');
 if(row.review==='approved'&&(row.original!=='matched'||row.file!=='matched'))throw Error('approval without both evidence sources');
 const numbers=n=>n===null?'未观测':n;
 let result='待核';
 if(row.original==='mismatch'||row.file==='mismatch'||row.review==='rejected'||row.duplicateRuns>0||row.outbound>0)result='有异常';
 else if(row.review==='approved'&&row.duplicateRuns===0&&row.outbound===0&&row.operatorSteps!==null)result='演练通过';
 return `# Rivule 验收单 · 离线演练

编号：${row.case}　　路线：${label(row.route,names)}　　结果：${result}

| 核对项 | 观测 |
|---|---|
| 追回同一张原单 | ${label(row.original,observed)} |
| 原件核验 | ${label(row.file,observed)} |
| 人工验收 | ${label(row.review,check)} |
| 额外执行数 | ${numbers(row.duplicateRuns)} |
| 非计划外送数 | ${numbers(row.outbound)} |
| 参与者操作次数 | ${numbers(row.operatorSteps)} |

此单为合成演练的记录格式。不包含任务正文、账号、会话号或文件路径。已确认的数值和未观测的空项分别记录。
`;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const raw=readFileSync(0,'utf8');
 if(Buffer.byteLength(raw)>8192)throw Error('evidence input too large');
 process.stdout.write(renderFixtureReport(JSON.parse(raw)));
}
