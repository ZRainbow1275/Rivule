import test from 'node:test';
import assert from 'node:assert/strict';
import {pauseCards,channelSummary} from '../examples/pause-view.mjs';
import {replay} from '../examples/build-native-pause-preview.mjs';
test('old pause stays visible but loses the actionable direction after a failed read',()=>{
 const c=replay[1].cards.at(-1);
 assert.equal(c.execution,'流程已暂停');assert.equal(c.stale,true);assert.equal(c.instruction,'—');
 assert.match(replay[1].summary,/上次：流程已暂停/);
 assert.match(replay[1].summary,/A2A.+独立核验产物/);
});
test('revocation suppresses prior execution and next steps only for that provider',()=>{
 assert.deepEqual(replay[1].cards.slice(0,2),replay[2].cards.slice(0,2));
 const c=replay[2].cards.at(-1);assert.equal(c.execution,'未展示');assert.equal(c.instruction,'—');
 assert.equal(replay[2].summary.split('\n').at(-1),'CrewAI AMP｜未授权查看');
});
test('source display and channel summary use exact allowlisted fields',()=>{
 const x=pauseCards([{source:'<example>'},{source:'crewai-amp',execution:'succeeded',connection:'current',next:'artifact_review',work:'fixture-secret',result:'fixture-raw'}]);
 assert.equal(x.length,1);assert.doesNotMatch(JSON.stringify(x),/fixture-|example/);
 assert.doesNotMatch(channelSummary(x),/fixture-|example/);
 assert.match(channelSummary(x),/独立核验产物/);
});
test('completed playback needs independent review, not a handoff or notification',()=>{
 assert.equal(replay.length,5);
 assert.match(replay[4].summary,/DSH Squad｜执行中断/);
 assert.match(replay[4].summary,/CrewAI AMP｜执行结束｜本轮已查｜独立核验产物/);
 assert.doesNotMatch(JSON.stringify(replay),/550e8400|\/status\/|https?:|已发送|已验收/);
});
