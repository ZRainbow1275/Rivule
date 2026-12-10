"""Synthetic, read-only aggregate of independent original records."""
from contextlib import closing
from html import escape
from pathlib import Path
from sqlite3 import connect
from urllib.parse import quote

PARENT = 'plan-demo-81'
OWNER = 'fixture-owner'
PARENT_ROUTES = {'/board': OWNER, '/linked': OWNER, '/other': 'fixture-other'}
SCHEMA = """
CREATE TABLE fixture_parent (
  parent TEXT PRIMARY KEY, subject TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN(0,1))
);
CREATE TABLE fixture_members (
  parent TEXT NOT NULL REFERENCES fixture_parent(parent), slot INTEGER NOT NULL CHECK(slot IN (1,2)),
  task TEXT NOT NULL UNIQUE, grant_key TEXT NOT NULL, provider TEXT NOT NULL,
  workspace TEXT NOT NULL, original TEXT NOT NULL, receipt TEXT NOT NULL UNIQUE,
  notice TEXT NOT NULL CHECK(notice IN('undelivered','delivered','none')),
  PRIMARY KEY(parent,slot), UNIQUE(provider,workspace,original)
);
"""
RUN = {'waiting':'等待补充', 'running':'执行中', 'ended':'执行已结束'}
NOTICE = {'undelivered':'未送达', 'delivered':'已送达', 'none':'未发送'}
REVIEW = {'accepted':'已通过', 'returned':'已退回', None:'待验收'}


def overview(db, subject):
    if not db.execute("SELECT 1 FROM fixture_parent WHERE parent=? AND subject=? AND enabled=1",
                      (PARENT,subject)).fetchone():
        return None
    rows = db.execute("""
        SELECT m.provider,m.original,m.receipt,m.notice,o.status,o.expected,o.observed,o.seq,
               e.phase,e.fingerprint,e.source_seq,d.decision
        FROM fixture_members m
        JOIN originals o ON m.task=o.task AND o.status!='revoked'
        JOIN evidence e ON e.task=m.task AND e.grant_key=m.grant_key AND e.phase!='revoked'
        LEFT JOIN decisions d ON d.task=e.task AND d.epoch=e.epoch AND d.grant_key=e.grant_key
        WHERE m.parent=? ORDER BY m.slot
    """, (PARENT,)).fetchall()
    cards, blockers = [], set()
    for src,orig,receipt,notice,run,expected,observed,oseq,phase,fingerprint,eseq,decision in rows:
        if run not in RUN or oseq != eseq or phase == 'conflict' or observed in ('conflict', 'quarantined'):
            run_label, reviewed, proof = '来源待核对', '未开放', '原件需核对'
            blockers.add('source')
        elif run == 'ended' and observed == phase == 'verified' and expected and expected == fingerprint:
            run_label, reviewed, proof = RUN[run], REVIEW[decision], fingerprint
            if decision != 'accepted':
                blockers.add('review')
        else:
            run_label, reviewed, proof = RUN[run], '未开放', '待核验'
            blockers.add(run if run != 'ended' else 'artifact')
        cards.append((src,orig,receipt,run_label,proof,reviewed,NOTICE[notice]))
    priority = [('source','有原单需核对'), ('waiting','有原单等待补充'), ('running','有原单执行中'),
                ('artifact','有产物待核验'), ('review','有产物待验收或已退回')]
    status = next((label for key,label in priority if key in blockers), '两条原单均已验收')
    # Revocation must not turn a partially visible parent into an all-clear.
    if len(cards) != 2:
        status = '仅显示已授权原单'
    return status, cards


def make_app(path, routes=None):
    # The fixture gives an identity mapping; no URL or form parameter is a grant.
    identity = dict(PARENT_ROUTES if routes is None else routes)
    uri = 'file:'+quote(str(Path(path).resolve()),safe='/')+'?mode=ro'
    labels = ('助手来源','原单号','原回执','执行','产物核验','人工验收','原通知')
    style = ('body{max-width:54rem;margin:2rem auto;padding:0 1rem;font:1rem/1.55 system-ui;color:#153038;background:#edf2ec}'
             'section{background:#fffefa;border:1px solid #c6d8cc;border-radius:1rem;padding:1rem;margin:.65rem 0}'
             'dl{display:grid;grid-template-columns:minmax(5em,8em) 1fr;gap:.3rem .5rem}'
             'dt{font-weight:600}dd{margin:0;overflow-wrap:anywhere}')
    def app(env, respond):
        subject = identity.get(env.get('PATH_INFO'))
        if subject is None or env.get('REQUEST_METHOD') != 'GET':
            value = None
        else:
            with closing(connect(uri, uri=True, isolation_level=None)) as db:
                db.execute('BEGIN')  # Same SQLite snapshot across both branches and parent grant.
                value = overview(db,subject)
        if value is None:
            status,body = '404 Not Found','<h1>主单不可见</h1>'
        else:
            summary,cards = value
            status = '200 OK'
            body = '<h1>主任务 · 离线回读</h1><p>'+escape(summary)+'</p>'
            for card in cards:
                body += '<section aria-label="助手原单"><dl>'+''.join(
                    f'<dt>{escape(k)}</dt><dd>{escape(v)}</dd>' for k,v in zip(labels,card))+'</dl></section>'
        header = ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                  '<meta name="viewport" content="width=device-width, initial-scale=1">'
                  '<title>Rivule · 主任务</title><style>'+style+'</style><main>')
        respond(status,[('Content-Type','text/html; charset=utf-8'),('Cache-Control','no-store'),
                        ('X-Content-Type-Options','nosniff')])
        return [(header+body+'</main></html>').encode()]
    return app
