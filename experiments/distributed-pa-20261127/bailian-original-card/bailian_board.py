"""Offline, read-only continuation of the synthetic Rivule handoff card."""
from contextlib import closing
from dataclasses import asdict
from html import escape
from pathlib import Path
from sqlite3 import connect
from urllib.parse import quote
import json
import re

from bailian_readback import Original, Scope, get_path, project
from group_board import OWNER, PARENT
from reconnect_choice import ROUTES, STAGE, recovery

SCHEMA = """
CREATE TABLE fixture_bailian_connector (
   parent TEXT NOT NULL, stage TEXT NOT NULL, attempt TEXT NOT NULL,
   scope TEXT NOT NULL, PRIMARY KEY(parent,stage,attempt)
);
CREATE TABLE fixture_bailian_pin (
   parent TEXT NOT NULL, stage TEXT NOT NULL, attempt TEXT NOT NULL,
   scope TEXT NOT NULL, original TEXT NOT NULL, created_at INTEGER NOT NULL,
   PRIMARY KEY(parent,stage,attempt,scope,original,created_at)
);
CREATE TABLE fixture_bailian_projection (
   parent TEXT NOT NULL, stage TEXT NOT NULL, attempt TEXT NOT NULL,
   scope TEXT NOT NULL, original TEXT NOT NULL, created_at INTEGER NOT NULL,
   revision INTEGER NOT NULL CHECK(revision>0),
   state TEXT NOT NULL, execution TEXT NOT NULL, digest TEXT NOT NULL,
   PRIMARY KEY(parent,stage,attempt,scope,original,created_at,revision,state,execution,digest)
);
"""
LABELS = {
  'new': '尚未提交', 'upstream': '等待前置验收', 'pending': '待确认原任务号',
  'refused': '原提交已明确拒绝', 'conflict': '原回执冲突',
  'pinned-incomplete': '已有原号，待校验来源', 'unavailable': '当前入口无权查看原单',
  'original-readback-unconfirmed': '待核对原单状态', 'readback-conflict': '原单状态冲突',
  'artifact-changed': '原件变更，待核对', 'output-needs-check': '执行结束，待核对产物',
  'provider-completed': '执行结束，待验收', 'provider-failed': '原单执行失败',
  'provider-cancelled': '原单已取消', 'queued': '原单排队中', 'running': '原单执行中',
}
ALLOWED_STATES = {'original-readback-unconfirmed', 'readback-conflict', 'artifact-changed',
                  'output-needs-check', 'original-status'}
EXECUTION = {'queued', 'running', 'provider-completed', 'provider-failed', 'provider-cancelled'}
TERMINAL = EXECUTION - {'queued', 'running'}
DIGEST = re.compile(r'[0-9a-f]{64}\Z')
COLUMNS = 'parent,stage,attempt,scope,original,created_at'

def _scope_bytes(scope):
    return json.dumps(asdict(scope),sort_keys=True,separators=(',',':'))

def store_fixture_read(db, attempt, approved_scope, original, captures, revision):
    """Out-of-band fixture-only reducer. No route calls this function.
    The adapter is used before writing, so no response, body, or text is stored.
    Callers supply the capture history of this one approved original only.
    """
    if type(revision) is not int or revision <= 0 or not get_path(approved_scope,original):
        raise ValueError('scope or revision not admitted')
    value = project(approved_scope,original,captures)
    if not value.original or value.state not in ALLOWED_STATES or value.can_resubmit:
        raise ValueError('non-original observation')
    ref = PARENT, STAGE, attempt, _scope_bytes(approved_scope), original.response_id, original.created_at
    if not db.execute('SELECT 1 FROM fixture_bailian_connector WHERE '
                      'parent=? AND stage=? AND attempt=? AND scope=?',ref[:4]).fetchone():
        raise ValueError('scope not selected')
    if not db.execute(f'SELECT 1 FROM fixture_bailian_pin WHERE ({COLUMNS})=(?,?,?,?,?,?)',ref).fetchone():
        raise ValueError('unbound fixture')
    db.execute('INSERT OR IGNORE INTO fixture_bailian_projection VALUES(?,?,?,?,?,?,?,?,?,?)',
               (*ref,revision,value.state,value.execution or '',value.digest or ''))

def panel(db):
    entry = recovery(db)
    if entry is None:
        return None
    mode, original = entry
    if mode != 'original':
        return mode, None, None
    bound = db.execute(
        'SELECT subject,grant_ref,provider,workspace,attempt FROM fixture_handoff '
        'WHERE parent=? AND stage=? AND accessible=1',(PARENT,STAGE)).fetchone()
    if not bound:
        return 'unavailable', None, None
    subject, grant, family, workspace, attempt = bound
    selected = db.execute(
        'SELECT scope FROM fixture_bailian_connector WHERE parent=? AND stage=? AND attempt=?',
        (PARENT,STAGE,attempt)).fetchone()
    if selected is None:
        return 'pinned-incomplete',None,None
    matches = []
    pins = db.execute(f'SELECT {COLUMNS} FROM fixture_bailian_pin WHERE parent=? AND stage=? '
                      'AND attempt=? AND scope=? AND original=?',(PARENT,STAGE,attempt,selected[0],original))
    for ref in pins:
        _,_,_,raw,_,stamp = ref
        try:
            scope = Scope(**json.loads(raw))
        except (ValueError,TypeError):
            continue
        if ((scope.principal,scope.grant,scope.family,scope.workspace)==(subject,grant,family,workspace)
            and _scope_bytes(scope)==raw and get_path(scope,Original(scope,original,stamp))):
            matches.append(ref)
    if len(matches)!=1:
        # Do not echo an unresolved provider identifier or a candidate from another account.
        return 'pinned-incomplete' if not matches else 'readback-conflict', None, None
    rows = db.execute(
        f'SELECT revision,state,execution,digest FROM fixture_bailian_projection WHERE ({COLUMNS})=(?,?,?,?,?,?) '
        'ORDER BY revision',matches[0]).fetchall()
    if not rows:
        return 'original-readback-unconfirmed',original,None
    seen_revisions, terminals, digests = {}, set(), set()
    for rev, state, exe, dig in rows:
        if (state not in ALLOWED_STATES or exe and exe not in EXECUTION
            or state=='original-status' and not exe
            or dig and (exe!='provider-completed' or state!='original-status' or not DIGEST.fullmatch(dig))):
            return 'readback-conflict',None,None
        seen_revisions.setdefault(rev,set()).add((state,exe,dig))
        if exe in TERMINAL:
            terminals.add(exe)
        if dig:
            digests.add(dig)
    if (len(terminals)>1 or any(len(v)>1 for v in seen_revisions.values())
        or any(row[1]=='readback-conflict' for row in rows)):
        return 'readback-conflict',None,None
    if len(digests)>1 or any(row[1]=='artifact-changed' for row in rows):
        return 'artifact-changed',original,None
    _,state,exe,dig = rows[-1]
    # Even a newer queue frame cannot relabel a settled original as running.
    if terminals and exe not in terminals:
        return 'original-readback-unconfirmed',original,None
    if state=='original-status':
        return ('output-needs-check' if exe=='provider-completed' and not dig else exe),original,dig or None
    return state,original,None

def app_for(path):
    uri = 'file:'+quote(str(Path(path).resolve()),safe='/')+'?mode=ro'
    def app(env, respond):
        result = None
        if ROUTES.get(env.get('PATH_INFO'))==OWNER and env.get('REQUEST_METHOD')=='GET':
            with closing(connect(uri,uri=True,isolation_level=None)) as db:
                db.execute('BEGIN')
                result = panel(db)
        body, status = '<h1>主单不可见</h1>', '404 Not Found'
        if result is not None:
            state, original, digest = result
            status = '200 OK'
            body = f'<article data-state="{state}"><h1>定稿校对</h1><p>{LABELS[state]}</p>'
            if original:
                body+=f'<dl><dt>原单</dt><dd>{escape(original)}</dd></dl>'
            if digest:
                body+=f'<dl><dt>产物指纹</dt><dd>{digest}</dd><dt>人工验收</dt><dd>尚未进行</dd></dl>'
            body+='</article>'
        respond(status,[('Content-Type','text/html; charset=utf-8'),('Cache-Control','no-store'),
                        ('Content-Security-Policy',"default-src 'none'; form-action 'none'; frame-ancestors 'none'")])
        return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rivule · 原单</title>'
                 '<main>'+body+'</main></html>').encode()]
    return app
