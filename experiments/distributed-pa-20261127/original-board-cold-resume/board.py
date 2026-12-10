"""Rivule local demo. One invented record, no provider, real account or external output."""
from argparse import ArgumentParser
from contextlib import contextmanager
from pathlib import Path
import sqlite3
from uuid import uuid4
from urllib.parse import parse_qs
from wsgiref.simple_server import make_server
import os
from review import ReviewLedger

TASK, GRANT = '3' * 32, '9' * 32
STATES = {'pending': '待人工验收', 'accepted': '已通过', 'returned': '已退回',
          'evidence-pending': '待核对新产物', 'unavailable': '当前不可用'}
HINTS = {'recorded': '决定已记录。', 'already-decided': '这份产物已有验收决定，未覆盖。',
         'refresh': '你看的产物已变更，请核对当前版本再决定。',
         'operation-conflict': '这次提交没有覆盖已记录的决定。',
         'unavailable': '当前复核已关闭。'}
PATHS = {'/a': '设备 A', '/b': '设备 B'}
REVIEW_FORM = '<form action="{path}" method="post" class="actions">\n<input type="hidden" name="epoch" value="{epoch}"><input type="hidden" name="operation" value="{operation}">\n<button name="decision" value="accepted">通过</button><button class="alt" name="decision" value="returned">退回</button>\n</form>'
TEMPLATE = Path(__file__).with_name('board.html').read_text(encoding='utf-8')


@contextmanager
def open_db(path):
    ledger = ReviewLedger(path)
    try:
        yield ledger
    finally:
        ledger.close()


def seed(path):
    with open_db(path) as ledger:
        if not ledger._evidence(TASK):
            ledger.sync(TASK, GRANT, 'verified', 'a' * 64, source_seq=1)


def board_view(ledger, bridge):
    if not bridge:
        return ledger.view(TASK, GRANT)
    ledger.db.execute("BEGIN")
    try:
        data = ledger.view(TASK, GRANT)
        row = ledger.db.execute(
            "SELECT status,observed FROM originals WHERE task=?", (TASK,)
        ).fetchone()
        if row and data['review'] != 'unavailable':
            data.update(source_status=row[0], source_evidence=row[1])
        elif not row:
            data = {'review': 'unavailable'}
        return data
    finally:
        ledger.db.rollback()


def view_html(path, readback, outcome, submitted_epoch=None):
    state = readback['review']
    revision = str(readback.get('epoch', ''))
    if outcome and readback.get('epoch') != submitted_epoch and state not in ('unavailable','evidence-pending'):
        outcome = 'refresh'
    can_review = state == 'pending'
    unavailable = state == 'unavailable'
    # The new form is optional even if the view is actionable; stale feedback asks for a fresh GET.
    allow = can_review and outcome not in ('refresh', 'operation-conflict')
    hints = HINTS.get(outcome, '')
    if unavailable:
        hints = HINTS.get('unavailable', '') if outcome else ''
    # Outcome and snapshots refer to different instants. Keep current evidence authoritative.
    if outcome == 'already-decided' and state not in ('accepted', 'returned'):
        hints = HINTS['refresh'] if not unavailable else HINTS['unavailable']
    if outcome == 'recorded' and state not in ('accepted', 'returned'):
        hints = HINTS['refresh'] if not unavailable else HINTS['unavailable']
    source_status = readback.get('source_status')
    source_evidence = readback.get('source_evidence')
    evidence = '待原单核对' if not revision else '版本 ' + revision
    run_state = {'running': '执行中', 'ended': '执行已结束', 'waiting': '等待你补充'}.get(
        source_status, '尚无来源回读' if source_evidence else '执行已结束')
    phase = STATES[state]
    status_style = state
    if state == 'evidence-pending':
        if source_evidence in ('quarantined', 'conflict'):
            phase, evidence, run_state = '需核对来源', '原单证据有冲突', '来源状态待核对'
            status_style = 'conflict'
        elif source_evidence == 'pending' and source_status == 'waiting':
            phase, evidence, status_style = '待补充后继续', '等待后续结果', 'waiting'
            if not hints:
                hints = '请在原平台补充。回到这里刷新原单。'
        elif source_evidence == 'pending' and source_status == 'running':
            phase, evidence, status_style = '执行中', '等待执行结果', 'running'
    form = REVIEW_FORM.format(path=path, epoch=revision, operation=uuid4().hex) if allow else (
        '<div class="actions" hidden></div>'
    )
    return TEMPLATE.format(
        place=PATHS[path], src=path, state=state, status_style=status_style,
        phase=phase,
        evidence='暂不可见' if unavailable else evidence,
        run_state='不展示' if unavailable else run_state,
        delivery='不展示' if unavailable else '未外送',
        ref='暂不可见' if unavailable else '设备协作 · 合成原单 R-104',
        hint=hints, hide_notice='' if hints else 'hidden', form=form,
    )



def build_app(db_path, *, bridge=False):
    def app(env, start_response):
        method, path = env.get('REQUEST_METHOD'), env.get('PATH_INFO')
        if path == '/' and method == 'GET':
            start_response('303 See Other', [('Location', '/a'), ('Cache-Control', 'no-store')])
            return [b'']
        if path not in PATHS:
            start_response('404 Not Found', [('Cache-Control', 'no-store')])
            return [b'']
        def respond(status, body):
            raw = body.encode('utf-8')
            start_response(status, [('Content-Type', 'text/html; charset=utf-8'),
                                     ('Cache-Control', 'no-store'), ('X-Content-Type-Options','nosniff'),
                                     ('Content-Length',str(len(raw)))])
            return [raw]
        if method == 'GET':
            with open_db(db_path) as ledger:
                return respond('200 OK', view_html(path, board_view(ledger, bridge), None))
        if method != 'POST':
            return respond('405 Method Not Allowed', '')
        try:
            size = int(env.get('CONTENT_LENGTH') or '0')
            if not 0 < size <= 256 or env.get('CONTENT_TYPE') != 'application/x-www-form-urlencoded':
                raise ValueError()
            payload = parse_qs(env['wsgi.input'].read(size).decode('ascii'),
                               strict_parsing=True, keep_blank_values=True, max_num_fields=3)
            if set(payload) != {'epoch','operation','decision'} or any(len(v)!=1 for v in payload.values()):
                raise ValueError()
            with open_db(db_path) as ledger:
                epoch = int(payload['epoch'][0])
                result = ledger.decide(TASK, GRANT, epoch, payload['operation'][0], payload['decision'][0])
                current = board_view(ledger, bridge)
        except (ValueError, UnicodeError):
            return respond('400 Bad Request', '表单无效。')
        except sqlite3.OperationalError:
            return respond('503 Service Unavailable', '决定待确认。请重试同一次提交或刷新查看。')
        return respond('200 OK', view_html(path, current, result, epoch))
    return app


if __name__ == '__main__':
    # Loopback only, synthetic data under the nominated lab directory.
    cli = ArgumentParser()
    cli.add_argument('--host', choices=('127.0.0.1',), default='127.0.0.1')
    cli.add_argument('--port', type=int, default=int(os.environ.get('PORT', '4173')))
    cli.add_argument('--strictPort', action='store_true', help='bind the nominated port without fallback')
    options = cli.parse_args()
    path = Path(os.environ.get('RIVULE_LAB_DB', '.local-review.sqlite')).resolve()
    from source import SCOPE, init, observe
    with open_db(path) as ledger:
        init(ledger)
        new = ledger._evidence(TASK) is None
    if new:
        observe(path, SCOPE, GRANT, 1, 'ended')
    with make_server(options.host, options.port, build_app(path, bridge=True)) as http:
        http.serve_forever()
