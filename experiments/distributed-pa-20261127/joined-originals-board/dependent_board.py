"""Read-only synthetic relation view. No executor, provider, dispatch or release is mounted."""
from contextlib import closing
from html import escape
from pathlib import Path
from sqlite3 import connect
from urllib.parse import quote

from group_board import OWNER, PARENT, overview

# The fixture plan is server-defined. An edge refers to an exact internal slot,
# never a provider's human-facing original number. Here both originals share it.
STAGES = (
    ('assemble', '汇编交付稿', (1,)),
    ('glossary', '核对术语表', (2,)),
    ('layout', '版式准备', ()),
    ('final', '定稿校对', (1,2)),
)
ROUTES = {'/plan': OWNER, '/linked-plan': OWNER}
TEXT = {
    'ready': '前置已通过', 'standalone': '无前置依赖', 'returned': '待上游修订',
    'review': '待上游验收', 'waiting': '待上游补充', 'running': '待上游执行',
    'artifact': '待上游核验产物', 'conflict': '待确认上游原单', 'unavailable': '前置状态不可用',
}


def snapshot(db):
    """Caller opens one readonly SQLite snapshot across overview and edges."""
    view = overview(db, OWNER)
    if view is None:
        return None
    rows = db.execute("""
        SELECT m.slot,m.receipt,o.status,o.seq,o.expected,o.observed,
               e.phase,e.fingerprint,e.source_seq,d.decision
          FROM fixture_members m
          JOIN originals o ON o.task=m.task AND o.status!='revoked'
          JOIN evidence e ON e.task=m.task AND e.grant_key=m.grant_key AND e.phase!='revoked'
          LEFT JOIN decisions d ON d.task=e.task AND d.grant_key=e.grant_key AND d.epoch=e.epoch
         WHERE m.parent=?
    """, (PARENT,)).fetchall()
    current = {}
    for slot, receipt, run, seq, wanted, observed, phase, fingerprint, source_seq, decision in rows:
        if (seq != source_seq or run not in ('waiting','running','ended') or
                observed in ('quarantined','conflict') or phase == 'conflict'):
            state = 'conflict'
        elif run != 'ended':
            state = run
        elif observed != 'verified' or phase != 'verified' or not wanted or fingerprint != wanted:
            state = 'artifact'
        else:
            state = {'accepted':'ready','returned':'returned',None:'review'}[decision]
        current[slot] = (state,receipt)
    stages = [(key,label,tuple(current.get(slot,('unavailable',None)) for slot in prerequisites))
              for key,label,prerequisites in STAGES]
    return view, stages


def app_for(path):
    uri='file:'+quote(str(Path(path).resolve()),safe='/')+'?mode=ro'
    def app(env,respond):
        status,body='404 Not Found','<h1>主单不可见</h1>'
        if ROUTES.get(env.get('PATH_INFO')) == OWNER and env.get('REQUEST_METHOD') == 'GET':
            with closing(connect(uri,uri=True,isolation_level=None)) as db:
                db.execute('BEGIN')
                value=snapshot(db)
            if value is not None:
                (summary,cards),stages=value
                status='200 OK'
                body=f'<h1>主任务 · 依赖</h1><p>{escape(summary)}</p><ul aria-label="后续步骤">'
                for key,label,edges in stages:
                    mark='standalone' if not edges else 'ready' if all(state=='ready' for state,_ in edges) else 'blocked'
                    desc=escape(TEXT[mark]) if mark!='blocked' else ''
                    detail=''.join(
                        '<li>'+escape(TEXT[state])+(f' · <a href="#{escape(receipt,quote=True)}">{escape(receipt)}</a>'
                                                     if receipt is not None else '')+'</li>'
                        for state,receipt in edges if state!='ready')
                    if key == 'final' and mark == 'ready':
                        desc='两份原件已验收 · 尚未开始'
                    if detail:
                        desc='<ul aria-label="前置状态">'+detail+'</ul>'
                    body+=f'<li data-step="{key}" data-state="{mark}"><strong>{label}</strong> {desc}</li>'
                body+='</ul><h2>原单与验收</h2>'
                for src,origin,receipt,run,artifact,review,notice in cards:
                    body+=(f'<section id="{escape(receipt,quote=True)}" aria-label="助手原单"><h3>{escape(receipt)}</h3>'
                           f'<p>{escape(src)} · {escape(origin)}</p>'
                           '<dl>'+''.join(f'<dt>{k}</dt><dd>{escape(v)}</dd>' for k,v in
                           zip(('执行','产物核验','人工验收','原通知'),(run,artifact,review,notice)))+'</dl></section>')
        respond(status,[('Content-Type','text/html; charset=utf-8'),('Cache-Control','no-store'),
                        ('Content-Security-Policy', "default-src 'none'; form-action 'none'; frame-ancestors 'none'")])
        return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                 '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Rivule · 依赖</title>'
                 '<main>'+body+'</main></html>').encode()]
    return app
