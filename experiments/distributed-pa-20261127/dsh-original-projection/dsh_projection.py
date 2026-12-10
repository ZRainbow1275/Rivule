"""Offline-only adapter for a synthetic DSH public-status export."""
from contextlib import closing
from html import escape
from pathlib import Path
import re
from sqlite3 import connect
from urllib.parse import quote

SCHEMA = """
CREATE TABLE dsh_fixture_grant (
 viewer TEXT NOT NULL, entrance TEXT NOT NULL, epoch TEXT NOT NULL, transport TEXT NOT NULL,
 organization TEXT NOT NULL, sender TEXT NOT NULL, receiver TEXT NOT NULL, delegation TEXT NOT NULL,
 visible INTEGER NOT NULL, PRIMARY KEY(viewer,entrance));
CREATE TABLE dsh_fixture_event (
 epoch TEXT NOT NULL, transport TEXT NOT NULL, organization TEXT NOT NULL, sender TEXT NOT NULL,
 receiver TEXT NOT NULL, delegation TEXT NOT NULL, layer TEXT NOT NULL, sequence INTEGER NOT NULL,
 phase TEXT NOT NULL, fingerprint TEXT NOT NULL,
 PRIMARY KEY(epoch,transport,organization,sender,receiver,delegation,layer,sequence,phase,fingerprint));
"""
LABEL = {
 'none':'尚无回读', 'queued':'本机排队', 'relay-stored':'中继已代存',
 'node-received':'接收节点已收件', 'pending':'等待接收方接受', 'running':'接收方执行中',
 'human':'等待接收方处理', 'interrupted':'执行中断，回原节点核对',
 'completed':'接收方报告完成', 'failed':'接收方报告失败', 'cancelled':'接收方报告取消',
 'conflict':'回读记录待核对', 'not-published':'尚无已发布产物', 'published':'接收方已发布产物',
}
ACCESS = {'/original':('synthetic-viewer','desk'), '/linked-original':('synthetic-viewer','tablet'),
          '/other':('synthetic-other','desk')}
RULE = {
 'delivery': {'queued', 'relay-stored', 'node-received'},
 'execution': {'pending','running','human','interrupted','completed','failed','cancelled'},
 'outcome': {'published'},
}
TERMINAL = {'completed','failed','cancelled'}
FINGERPRINT = re.compile(r'[0-9a-f]{64}\Z')

def project(db, viewer, entry):
    key = db.execute('SELECT epoch,transport,organization,sender,receiver,delegation '
                     'FROM dsh_fixture_grant WHERE viewer=? AND entrance=? AND visible=1',
                     (viewer,entry)).fetchone()
    if not key:
        return None
    epoch, transport, org, sender, receiver, delegation = key
    if not all((epoch,sender,receiver,delegation)) or sender==receiver or not (
            transport=='relay' and bool(org) or transport=='direct' and not org):
        return None
    rows = db.execute('SELECT layer,sequence,phase,fingerprint FROM dsh_fixture_event '
                      'WHERE (epoch,transport,organization,sender,receiver,delegation)=(?,?,?,?,?,?) '
                      'ORDER BY layer,sequence',key).fetchall()
    lanes = {k:{} for k in RULE}
    failed = (delegation,'conflict','conflict','conflict',None)
    for layer,seq,phase,digest in rows:
        if (layer not in RULE or type(seq)!=int or seq<1 or phase not in RULE[layer]
            or transport=='direct' and phase=='relay-stored'
            or (not FINGERPRINT.fullmatch(digest) if layer=='outcome' else bool(digest))):
            return failed
        if seq in lanes[layer]:
            return failed   # Exact repeats deduplicate at the fixture ledger key.
        lanes[layer][seq]=(phase,digest)
    delivery, execution, outcome = (list(lanes[x].values()) for x in RULE)
    order = {'queued':0,'relay-stored':1,'node-received':2}
    if any(order[a[0]]>order[b[0]] for a,b in zip(delivery,delivery[1:])):
        return failed
    phases = [p for p,_ in execution]
    terminal_index = next((i for i,p in enumerate(phases) if p in TERMINAL),None)
    if terminal_index is not None and any(p!=phases[terminal_index] for p in phases[terminal_index:]):
        return failed
    if len({digest for _,digest in outcome})>1:
        return failed
    d = delivery[-1][0] if delivery else 'none'
    e = phases[-1] if phases else 'none'
    # Independent stream: late delivery information never pretends to be task progress.
    if outcome and e in {'failed','cancelled'}:
        return failed
    published = bool(outcome and e=='completed')
    return delegation,d,e,'published' if published else 'not-published',(
        outcome[-1][1] if published else None)

def app_for(path):
    uri='file:'+quote(str(Path(path).resolve()),safe='/')+'?mode=ro'
    def app(env, respond):
        result=None
        entry=ACCESS.get(env.get('PATH_INFO'))
        if entry and env.get('REQUEST_METHOD')=='GET':
            with closing(connect(uri,uri=True,isolation_level=None)) as db:
                db.execute('BEGIN')
                result=project(db,*entry)
        if not result:
            body,status='<h1>原单不可见</h1>','404 Not Found'
        else:
            original,d,e,a,digest=result
            body=(f'<h1>DSH 原单 {escape(original)}</h1><dl>'
                  f'<dt>投递</dt><dd data-delivery="{d}">{LABEL[d]}</dd>'
                  f'<dt>执行</dt><dd data-execution="{e}">{LABEL[e]}</dd>'
                  f'<dt>产物</dt><dd data-outcome="{a}">{LABEL[a]}</dd>'
                  '<dt>执行控制</dt><dd>由原节点处理</dd>')
            if digest:
                body+=f'<dt>产物指纹</dt><dd>{digest}</dd><dt>Rivule 验收</dt><dd>尚未进行</dd>'
            body+='</dl>'
            status='200 OK'
        respond(status,[('Content-Type','text/html; charset=utf-8'),('Cache-Control','no-store'),
                        ('Content-Security-Policy',"default-src 'none'; form-action 'none'; frame-ancestors 'none'")])
        return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rivule · 跨端回读</title>'
                 '<main>'+body+'</main></html>').encode()]
    return app
