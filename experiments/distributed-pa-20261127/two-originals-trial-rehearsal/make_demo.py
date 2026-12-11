"""Build an offline, read-only Rivule acceptance rehearsal from pinned synthetic inputs."""
from copy import deepcopy
from dataclasses import replace
from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory

import bailian_readback as ali
import qianfan_readback as qf

HERE = Path(__file__).resolve().parent
S = ali.Scope(ali.FAMILY, ali.REGION, 'fixture-workspace', 'fixture-app', 'fixture-owner', 'fixture-grant')
O = ali.Original(S, 'fixture-ali-01', 42)
A = '初稿合成样本'
B = '改稿合成样本'


def capture(text, code=200, scope=S):
    return ali.Capture(scope, O.response_id, code, {
        'object': 'response', 'id': O.response_id, 'created_at': O.created_at,
        'status': 'completed', 'output': [{'type': 'message', 'role': 'assistant',
        'status': 'completed', 'content': [{'type': 'output_text', 'text': text}]}],
    })


def cases(q_payload):
    bad_q = deepcopy(q_payload)
    bad_q['content'][0]['text']['event'].pop()
    clean_q = deepcopy(bad_q)
    clean_q['content'][0]['text']['node_results'][1]['node_status'] = 'success'
    return [
        ('verified', '断线后刷新', [capture(A)], q_payload),
        ('changed', '百炼产物变更', [capture(A), capture(B)], q_payload),
        ('unseen', '百炼本次查不到', [capture(A), capture(A, 404)], q_payload),
        ('foreign', '回执来自别的工作区', [capture(A, scope=replace(S, workspace='other'))], q_payload),
        ('q-ambiguous', '千帆中断信号不全', [capture(A)], bad_q),
        ('q-ended', '千帆原推进已另行核对', [capture(A)], clean_q),
    ]


ALI_LABELS = {
    'original-status': ('已确认 · 演示 A', '执行已结束', '原件一致', '待人工验收', '正常'),
    'artifact-changed': ('已确认 · 演示 A', '执行已结束', '产物变更，待核对', '暂停验收', '核对'),
    'original-readback-unconfirmed': ('已确认 · 演示 A', '本次状态待核对', '暂不展示', '暂停验收', '核对'),
}


def q_readback(start, sample, name):
    # Exercise the same SQL projector as the prior original-card lab, not a UI-only status mapping.
    interruption = start['content'][0]['text']['event'][1]['text']['id']
    current = qf.Original(qf.SOURCE, 'tenant', 'workspace', 'app', 'principal', 'grant', 'demo-exec-1')
    with TemporaryDirectory() as directory:
        db = Path(directory) / 'trial.sqlite'
        qf.install(db, current)
        if qf.receive(db, qf.issue(db, current), current, start) != 'waiting':
            raise AssertionError('missing previous confirmed interruption')
        if name == 'q-ended':
            nxt = replace(current, execute_id='demo-exec-2')
            if not qf.record_external_resume(db, current, nxt, interruption):
                raise AssertionError('missing explicit continuation evidence')
            current = nxt
        reply = qf.receive(db, qf.issue(db, current), current, sample)
        if reply in ('unchanged', 'waiting') and name != 'q-ended':
            return 'waiting'
        if reply == 'ended' and name == 'q-ended':
            return 'ended'
        if reply == 'unverified' and name == 'q-ambiguous':
            return 'prior-wait'
        raise AssertionError((name, reply))


def rows(case, start):
    name, title, captures, payload = case
    a = ali.project(S, O, captures)
    assert a.original and not a.can_resubmit and a.review == 'not-reviewed'
    arow = ALI_LABELS[a.state]
    if a.state == 'original-status':
        assert a.digest and a.execution == 'provider-completed'
    else:
        assert a.digest is None
    q = q_readback(start, payload, name)
    qrow = {
        'waiting': ('已确认 · 演示 B', '等待你补充', '尚无可审产物', '未开始', '待补充'),
        'ended': ('已确认 · 演示 B', '执行已结束', '尚无可审产物', '未开始', '执行结束'),
        'prior-wait': ('已确认 · 演示 B', '上次等待补充，本次待核对', '暂不展示', '未开始', '核对'),
    }[q]
    return arow, qrow


def card(provider, values):
    number, task, output, review, badge = values
    return ('<article><header><h2>'+escape(provider)+'</h2><span>'+escape(badge)+'</span></header><dl>'+
            ''.join('<div><dt>'+k+'</dt><dd>'+escape(v)+'</dd></div>' for k,v in
            zip(('原任务','执行','产物','验收'),(number,task,output,review)))+'</dl></article>')


def render(template, q_payload):
    content = []
    for i, case in enumerate(cases(q_payload)):
        name, title, *_ = case
        a, q = rows(case, q_payload)
        content.append(f'<details id="{name}" name="trial"'+(' open' if i == 0 else '')+
            f'><summary>{escape(title)}</summary><div class="cards">'+card('百炼',a)+card('千帆',q)+
            '</div><footer>新建派工 0<span>验收写入 0</span>外送 0</footer></details>')
    assert template.count('<!--CASE_CONTENT-->') == 1
    return template.replace('<!--CASE_CONTENT-->', '\n'.join(content))


if __name__ == '__main__':
    import json, sys
    output = render((HERE/'template.html').read_text(), json.loads((HERE/'qianfan_fixture.json').read_text()))
    Path(sys.argv[1]).write_text(output, encoding='utf-8')
