"""Loopback-only synthetic fixture. No login, notify, dispatch, or provider transport."""
from contextlib import closing
from html import escape
from pathlib import Path
from sqlite3 import connect
from urllib.parse import quote

from board import GRANT, TASK, open_db
from source import SCOPE

# This injected lookup represents fixtures supplied by a trusted test runner, not HTTP
# parameters (and is not a production login implementation).
OWNER = "fixture-owner"
RECEIPT = "SYN-104-ACCEPTED"
OLD_ATTEMPT = "A-1"
BINDINGS = {"/original": OWNER, "/linked/b": OWNER, "/linked/b-other": "fixture-other"}


def setup_channels(path):
    with open_db(path) as ledger, ledger.transaction():
        ledger.db.execute("""CREATE TABLE IF NOT EXISTS continuity_fixture(
            task TEXT PRIMARY KEY, subject TEXT NOT NULL, receipt TEXT NOT NULL,
            attempt TEXT NOT NULL, notification TEXT NOT NULL
            CHECK(notification IN ('awaiting','undelivered','delivered')))""")
        ledger.db.execute("INSERT INTO continuity_fixture VALUES (?,?,?,?,?)",
                          (TASK, OWNER, RECEIPT, OLD_ATTEMPT, "awaiting"))


def disconnect_a(path):
    # A closed attempt is never reopened by reconnect or delayed ack.
    with open_db(path) as ledger, ledger.transaction():
        return ledger.db.execute("""UPDATE continuity_fixture SET notification='undelivered'
           WHERE task=? AND attempt=? AND notification='awaiting'""", (TASK, OLD_ATTEMPT)).rowcount


def receive_fixture_ack(path, attempt):
    with open_db(path) as ledger, ledger.transaction():
        return ledger.db.execute("""UPDATE continuity_fixture SET notification='delivered'
           WHERE task=? AND attempt=? AND notification='awaiting'""", (TASK, attempt)).rowcount


def build_continuity_app(path, bindings=None):
    selected = dict(BINDINGS if bindings is None else bindings)
    db_uri = 'file:' + quote(str(Path(path).resolve()), safe='/') + '?mode=ro'

    def app(env, respond):
        method, route = env.get('REQUEST_METHOD'), env.get('PATH_INFO')
        subject = selected.get(route)
        # Do not distinguish unauthorized links from nonexistent links and do not
        # continue on POST, even for a bound read-only entry.
        def render(status, body):
            html = ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                    '<meta name="viewport" content="width=device-width, initial-scale=1">'
                    '<title>原单回读 · 离线台架</title>'
                    '<style>body{font:1rem/1.6 system-ui;color:#153533;max-width:38rem;'
                    'margin:2rem auto;padding:0 1rem}dl{display:grid;grid-template-columns:'
                    'minmax(5rem,8rem) 1fr;gap:.55rem 1rem}dd{margin:0;overflow-wrap:anywhere}'
                    'dt{font-weight:600}</style><main>' + body + '</main></html>')
            headers = [('Cache-Control', 'no-store'), ('Content-Type', 'text/html; charset=utf-8'),
                       ('X-Content-Type-Options', 'nosniff')]
            respond(status, headers)
            return [html.encode()]
        if subject != OWNER or method != 'GET':
            return render('404 Not Found', '<h1>原单不可见</h1>')
        with closing(connect(db_uri, uri=True, isolation_level=None)) as db:
            db.execute('BEGIN')
            row = db.execute("""SELECT f.receipt,f.notification,o.status,o.observed,
                    e.phase,e.fingerprint,d.decision
                FROM continuity_fixture f JOIN originals o ON o.task=f.task
                JOIN evidence e ON e.task=f.task AND e.grant_key=? AND e.phase!='revoked'
                LEFT JOIN decisions d ON d.task=e.task AND d.grant_key=e.grant_key AND d.epoch=e.epoch
                WHERE f.task=? AND f.subject=?""", (GRANT, TASK, subject)).fetchone()
        if row is None:
            return render('404 Not Found', '<h1>原单不可见</h1>')
        receipt, channel, status, observed, phase, digest, decision = row
        verified = observed == 'verified' and phase == 'verified' and status == 'ended'
        details = [
            ('提供方', SCOPE[0]), ('原任务号', SCOPE[-1]), ('原派工回执', receipt),
            ('入口 A 通知', {'undelivered':'未送达', 'awaiting':'待回执', 'delivered':'已送达'}[channel]),
            ('执行', {'waiting':'等待补充', 'running':'执行中', 'ended':'已结束'}.get(status,'待核对')),
            ('产物摘要', digest if verified else '待核验'),
            ('人工验收', {'accepted':'已通过', 'returned':'已退回'}.get(decision,'待验收')
             if verified else '尚未开放'),
        ]
        body = '<h1>同一原单</h1><dl>' + ''.join(
            f'<dt>{escape(label)}</dt><dd>{escape(value)}</dd>' for label,value in details) + '</dl>'
        return render('200 OK', body)
    return app
