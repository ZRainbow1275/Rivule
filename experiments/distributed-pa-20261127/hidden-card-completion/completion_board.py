"""Local fixture projection. No provider adapter, token validation, or dispatch."""
from contextlib import closing
from html import escape
from pathlib import Path
from sqlite3 import connect
import re

SCHEMA = """
CREATE TABLE access (
 viewer TEXT NOT NULL, entrance TEXT NOT NULL,
 epoch TEXT NOT NULL, workspace TEXT NOT NULL, original TEXT NOT NULL, platform TEXT NOT NULL,
 active INTEGER NOT NULL, PRIMARY KEY(viewer,entrance)
);
CREATE TABLE observation (
 epoch TEXT NOT NULL, workspace TEXT NOT NULL, original TEXT NOT NULL, platform TEXT NOT NULL,
 channel TEXT NOT NULL, seq INTEGER NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL,
 verified INTEGER NOT NULL,
 PRIMARY KEY(epoch,workspace,original,platform,channel,seq,state,detail,verified)
);
"""
# Fixed test identities. A production caller would derive these from authenticated context.
ENTRANCES = {'/desk/original': ('local-owner','desk'), '/tablet/original': ('local-owner','tablet'),
             '/other/original': ('local-other','desk')}
CHANNELS = {'display': {'running','full','hidden'}, 'business': {'running','completed'},
            'artifact': {'published'}}
BUSINESS = {'unconfirmed':'等待原单回执', 'running':'原单仍在处理', 'completed':'执行已完成'}
DISPLAY = {'unknown':'没有展示记录', 'visible':'原平台卡片可见', 'hidden':'原平台卡片已隐藏'}
OUTCOME = {'not-available':'尚无可验收产物', 'pending-review':'待人工验收', 'conflict':'产物待核对'}
DIGEST = re.compile(r'[0-9a-f]{64}\Z')

def project(db, viewer, entrance):
    binding = db.execute(
        'SELECT epoch,workspace,original,platform FROM access WHERE viewer=? AND entrance=? AND active=1',
        (viewer,entrance)).fetchone()
    if not binding or not all(binding):
        return None
    rows = db.execute(
        'SELECT channel,seq,state,detail FROM observation WHERE '
        '(epoch,workspace,original,platform)=(?,?,?,?) AND verified=1 ORDER BY channel,seq',
        binding).fetchall()
    lanes = {lane:{} for lane in CHANNELS}
    conflict = {lane:False for lane in CHANNELS}
    for lane,seq,state,detail in rows:
        if lane not in CHANNELS:
            continue
        if type(seq) is not int or seq < 1 or state not in CHANNELS[lane]:
            continue
        # The provider's inline display detail is NEVER accepted as an artifact.
        if lane=='artifact' and not DIGEST.fullmatch(detail):
            continue
        old = lanes[lane].setdefault(seq,set())
        old.add(detail if lane=='artifact' else state)
        if len(old)>1:
            conflict[lane]=True
    states={k:{item for outcomes in v.values() for item in outcomes} for k,v in lanes.items()}
    # Hidden is sticky presentation state for this original platform card, not task state.
    d='hidden' if 'hidden' in states['display'] and not conflict['display'] else (
        'visible' if states['display'] and not conflict['display'] else 'unknown')
    e='completed' if 'completed' in states['business'] and not conflict['business'] else (
        'running' if 'running' in states['business'] and not conflict['business'] else 'unconfirmed')
    # This fixture models one final artifact per original. No conflict auto-selection.
    a='not-available'
    h=None
    if e=='completed':
        if conflict['artifact'] or len(states['artifact'])>1:
            a='conflict'
        elif states['artifact']:
            a,h='pending-review',next(iter(states['artifact']))
    return binding[2],d,e,a,h

def app_for(path):
    uri=Path(path).resolve().as_uri()+'?mode=ro'
    def app(env,start):
        result=None
        route=ENTRANCES.get(env.get('PATH_INFO'))
        method=env.get('REQUEST_METHOD')
        if route and method=='GET':
            with closing(connect(uri,uri=True,isolation_level=None)) as db:
                db.execute('BEGIN')
                result=project(db,*route)
        if result:
            original,d,b,a,digest=result
            status='200 OK'
            page=(f'<h1>原单 {escape(original)}</h1><dl>'
                  f'<dt>平台卡片</dt><dd data-display="{d}">{DISPLAY[d]}</dd>'
                  f'<dt>执行</dt><dd data-execution="{b}">{BUSINESS[b]}</dd>'
                  f'<dt>产物</dt><dd data-evidence="{a}">{OUTCOME[a]}</dd>')
            if digest:
                page+=f'<dt>指纹</dt><dd>{digest}</dd>'
            page+='</dl>'
        elif route and method!='GET':
            status,page='405 Method Not Allowed','<h1>原单仅供核对</h1>'
        else:
            status,page='404 Not Found','<h1>原单不可见</h1>'
        start(status,[('Content-Type','text/html; charset=utf-8'),('Cache-Control','no-store'),
            ('Content-Security-Policy',"default-src 'none'; form-action 'none'; frame-ancestors 'none'")])
        return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rivule · 原单核对</title><main>'
                  +page+'</main></html>').encode()]
    return app
