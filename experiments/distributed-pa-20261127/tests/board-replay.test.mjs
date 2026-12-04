import test from 'node:test';
import A from 'node:assert/strict';
import { collectReplay, renderReplay } from '../workspace/board-replay.mjs';

test('offline replay follows the real adapters and fence across different sources and receipts',()=>{
 const rows = collectReplay();
 A.deepEqual(rows.map(r=>r.cards.map(c=>[c.status,c.receipt])),[
  [['observed','prepared'],['observed','awaiting_receipt']],
  [['observed','prepared'],['source_unconfirmed','awaiting_receipt']],
  [['observed','prepared'],['source_authorization_required','awaiting_receipt']],
  [['observed',null],['source_authorization_required',null]]
 ]);
 A.equal(rows[1].cards[1].previous.stage,'provider_done_review_required');
 A.equal(rows[2].cards[1].previous,undefined);
 A.deepEqual(collectReplay(),rows);
});
test('static view shows historical proof only in the uncertain step and carries no fixture identifiers',()=>{
 const html=renderReplay();
 const [initial,missing,forbidden,closed]=html.split('<details').slice(1);
 A.match(initial,/执行结束 · 待验收/);
 A.match(missing,/当前未核实[\s\S]+上次核对[\s\S]+执行结束 · 待验收/);
 A.match(forbidden,/原单读取需要授权[\s\S]+等待原回执/);
 A.doesNotMatch(forbidden,/上次核对|执行结束/);
 A.match(closed,/无待处理回执/);
 A.doesNotMatch(html,/fixture-|<script|<form|\shref=|\ssrc=|<(?:button|iframe)/);
});
test('unauthorized and explicit-denial cards do not render stale or injected raw content',()=>{
 const injected = '<img src=test onerror=oops>';
 const cards=[{status:'not_authorized',label:injected,text:injected,receipt:'prepared'},
  {status:'source_authorization_required',label:'复核',text:injected,previous:{stage:'provider_done_review_required'}}];
 const html=renderReplay([{label:injected,cards}]);
 A.match(html,/&lt;img/);
 A.doesNotMatch(html,/<img|上次核对|执行结束|尚未交给发送方/);
});
test('workspace lineage becomes its own displayed row and clears only on the affected channel',()=>{
 const [first,second,third,last]=renderReplay().split('<details').slice(1);
 for(const html of [first,second]) {
  A.match(html,/工作区来源[\s\S]+共用工作区/);
  A.match(html,/工作区来源[\s\S]+从存档创建分支/);
 }
 for(const html of [third,last]){
  A.equal((html.match(/工作区来源/g)||[]).length,1);
  A.match(html,/共用工作区/);
  A.doesNotMatch(html,/从存档创建分支/);
 }
 A.match(third,/原单读取需要授权[\s\S]+等待原回执/);
});
