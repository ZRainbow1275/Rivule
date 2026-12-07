import test from 'node:test';
import a from 'node:assert/strict';
import {renderFixtureReport} from './report.mjs';
const done={case:'fixture-a01',route:'bailian',observation:'offline-rehearsal',original:'matched',
 file:'matched',review:'approved',duplicateRuns:0,outbound:0,operatorSteps:3};
test('fully observed fixture is clearly labelled offline',()=>{
 const s=renderFixtureReport(done);
 a.match(s,/结果：演练通过/);a.match(s,/额外执行数 \| 0/);a.match(s,/操作次数 \| 3/);
});
test('missing counters never masquerade as zero',()=>{
 for(const k of ['duplicateRuns','outbound','operatorSteps']){
  const s=renderFixtureReport({...done,[k]:null});a.match(s,/结果：待核/);a.match(s,/未观测/);
 }
});
test('anomaly overrides a successful original even with approval',()=>{
 for(const k of ['duplicateRuns','outbound'])a.match(renderFixtureReport({...done,[k]:1}),/结果：有异常/);
});
test('successful original alone does not set file or review',()=>{
 const s=renderFixtureReport({...done,file:'unknown',review:'pending'});a.match(s,/结果：待核/);a.match(s,/原件核验 \| 待核/);
 a.throws(()=>renderFixtureReport({...done,file:'unknown'}));
});
test('prevents raw sensitive labels, live mode and undeclared inputs',()=>{
 for(const o of [{case:'账号123'},{session:'raw'},{observation:'live'},{operatorSteps:-2},{route:'constructor'}])
  a.throws(()=>renderFixtureReport({...done,...o}));
});
