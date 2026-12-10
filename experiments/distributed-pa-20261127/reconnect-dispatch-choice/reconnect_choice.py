"""Read-only synthetic recovery card. No dispatch, approval, or provider I/O."""
from contextlib import closing
from html import escape
from pathlib import Path
from sqlite3 import connect
from urllib.parse import quote

from dependent_board import snapshot
from group_board import OWNER, PARENT

ROUTES = {'/resume': OWNER, '/linked-resume': OWNER, '/other': 'fixture-other'}
STAGE = 'final'
SCHEMA = """
CREATE TABLE fixture_handoff (
    parent TEXT NOT NULL, stage TEXT NOT NULL, subject TEXT NOT NULL, grant_ref TEXT NOT NULL,
    provider TEXT NOT NULL, workspace TEXT NOT NULL, attempt TEXT NOT NULL,
    accessible INTEGER NOT NULL CHECK(accessible IN (0,1)),
    PRIMARY KEY(parent,stage)
);
CREATE TABLE fixture_handoff_observation (
    provider TEXT NOT NULL, workspace TEXT NOT NULL, grant_ref TEXT NOT NULL, attempt TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0),
    kind TEXT NOT NULL CHECK(kind IN ('no-result','search-unavailable','accepted','refused')),
    original TEXT NOT NULL DEFAULT '',
    CHECK((kind='accepted' AND original<>'') OR (kind<>'accepted' AND original='')),
    UNIQUE(provider,workspace,grant_ref,attempt,revision,kind,original)
);
"""
COPY = {
    'upstream': ('尚不能另建草稿', '还有前置待验收。'),
    'new': ('可另建草稿', '尚未提交；新派工需另外确认。'),
    'pending': ('待核对是否受理', '未拿到原任务号，先核对这次提交。'),
    'original': ('只查原单', '这次提交已有原任务号。'),
    'conflict': ('原回执冲突', '需确认这次提交；暂不显示原单号。'),
    'refused': ('可另建草稿', '原提交已明确拒绝；新派工需另外确认。'),
    'unavailable': ('原单状态不可用', '当前入口不显示这次提交详情。'),
}

def recovery(db):
    checked = snapshot(db)
    if checked is None:
        return None
    _, stages = checked
    edges = next(edges for key, _, edges in stages if key == STAGE)
    ready = all(state == 'ready' for state, _ in edges)
    bound = db.execute("""
        SELECT subject,accessible,provider,workspace,grant_ref,attempt FROM fixture_handoff
        WHERE parent=? AND stage=?
    """, (PARENT, STAGE)).fetchone()
    if bound is None:
        return ('new' if ready else 'upstream'), None
    if bound[0] != OWNER or not bound[1]:
        return 'unavailable', None

    # Harness observations are supplied out of band and already classified;
    # the URL, user, or provider UI cannot create one at a read entry.
    # Two workspaces may issue the same display ID or use the same local token.
    rows = db.execute("""
        SELECT revision,kind,original FROM fixture_handoff_observation
        WHERE provider=? AND workspace=? AND grant_ref=? AND attempt=?
        ORDER BY revision
    """, bound[2:]).fetchall()
    originals, terminal, by_revision = set(), set(), {}
    for rev, kind, original in rows:
        if kind in ('accepted','refused'):
            terminal.add(kind)
        if kind == 'accepted':
            originals.add(original)
        by_revision.setdefault(rev, set()).add((kind, original))
    if len(terminal) > 1 or len(originals) > 1 or any(len(v) > 1 for v in by_revision.values()):
        return 'conflict', None
    if originals:
        return 'original', next(iter(originals))
    if terminal == {'refused'}:
        return ('refused' if ready else 'upstream'), None
    # Not found and lookup failure are both inconclusive.
    return 'pending', None

def app_for(path):
    uri = 'file:' + quote(str(Path(path).resolve()), safe='/') + '?mode=ro'

    def app(env, respond):
        status, body = '404 Not Found', '<h1>主单不可见</h1>'
        if (ROUTES.get(env.get('PATH_INFO')) == OWNER and env.get('REQUEST_METHOD') == 'GET'):
            with closing(connect(uri, uri=True, isolation_level=None)) as db:
                db.execute('BEGIN')
                state = recovery(db)
            if state is not None:
                mode, original = state
                heading, hint = COPY[mode]
                body = (f'<h1>定稿校对 · 断线恢复</h1><article data-state="{mode}">'
                        f'<h2>{heading}</h2><p>{hint}</p>')
                if original is not None:
                    body += f'<dl><dt>原任务号</dt><dd>{escape(original)}</dd></dl>'
                body += '</article>'
                status = '200 OK'
        respond(status, [('Content-Type','text/html; charset=utf-8'), ('Cache-Control','no-store'),
                         ('Content-Security-Policy', "default-src 'none'; form-action 'none'; frame-ancestors 'none'")])
        return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                 '<meta name="viewport" content="width=device-width,initial-scale=1">'
                 '<title>Rivule · 断线恢复</title><main>'+body+'</main></html>').encode()]
    return app
