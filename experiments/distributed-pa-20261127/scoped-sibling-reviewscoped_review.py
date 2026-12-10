"""Synthetic local lab. Roles come from a fixed in-process fixture, not HTTP auth."""
from contextlib import closing
from hashlib import sha256
from hmac import compare_digest, digest
from html import escape
import json
from pathlib import Path
import re
from secrets import token_bytes, token_hex
from sqlite3 import connect, IntegrityError, OperationalError
from urllib.parse import quote, parse_qs

from board import open_db
from group_board import OWNER, PARENT, overview
from review import OPAQUE
from source import tx_bridge

SCHEMA = """
CREATE TABLE fixture_review_access(
 subject TEXT NOT NULL, parent TEXT NOT NULL, task TEXT NOT NULL,
 provider TEXT NOT NULL, workspace TEXT NOT NULL, original TEXT NOT NULL,
 grant_key TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>0),
 active INTEGER NOT NULL CHECK(active IN (0,1)),
 PRIMARY KEY(subject,parent,task)
);
"""
ROUTES = {'/view': 'case-viewer', '/review-a':'case-a', '/review-b':'case-b'}
HEX64 = re.compile('[0-9a-f]{64}')
OPTIONS = {'accepted':'通过', 'returned':'退回'}
EMPTY = '<h1>复核入口不可用</h1>'
LABELS = ('助手来源','原单号','原回执','执行','产物核验','人工验收','原通知')


def eligible(db, subject):
    return db.execute("""
      SELECT m.slot,m.task,m.grant_key,m.provider,m.workspace,m.original,
             a.generation,e.epoch,e.fingerprint,m.receipt,d.decision
      FROM fixture_parent p JOIN fixture_members m ON p.parent=m.parent
      JOIN fixture_review_access a ON a.subject=? AND a.parent=m.parent AND a.task=m.task
        AND a.active=1 AND a.grant_key=m.grant_key AND a.provider=m.provider
        AND a.workspace=m.workspace AND a.original=m.original
      JOIN originals o ON o.task=m.task AND o.status='ended' AND o.observed='verified'
      JOIN evidence e ON e.task=m.task AND e.grant_key=m.grant_key AND e.phase='verified'
        AND o.seq=e.source_seq AND o.expected=e.fingerprint AND e.fingerprint IS NOT NULL
      LEFT JOIN decisions d ON d.task=m.task AND d.epoch=e.epoch AND d.grant_key=e.grant_key
      WHERE p.parent=? AND p.subject=? AND p.enabled=1
      ORDER BY m.slot
    """,(subject,PARENT,OWNER)).fetchall()


def issue(key, subject, op, row):
    # Existing decision is excluded, so the exact accepted request can be retried.
    body = json.dumps([PARENT,subject,op,*row[:-1]],ensure_ascii=True,separators=(',',':')).encode()
    return digest(key,body,sha256).hex()


def form(path, key, subject, row):
    op=token_hex(16)
    tok=issue(key,subject,op,row)
    return (f'<form action="{escape(path,quote=True)}" method="post" '
            f'aria-label="验收此原单"><input type="hidden" name="operation" value="{op}">'
            f'<input type="hidden" name="ticket" value="{tok}">'+''.join(
                f'<button name="decision" value="{k}">{v}</button>' for k,v in OPTIONS.items())+'</form>')


def app_for(path, secret=None):
    # Fixture key is local and ephemeral unless injected by the cold-restart test.
    key=token_bytes(32) if secret is None else secret
    if not isinstance(key,bytes) or len(key)<32:
        raise ValueError('fixture expects a local signing key')
    uri='file:'+quote(str(Path(path).resolve()),safe='/')+'?mode=ro'
    def app(env,respond):
        def send(code,body):
            headers=[('Content-Type','text/html; charset=utf-8'),('Cache-Control','no-store'),
                     ('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'"),
                     ('X-Content-Type-Options','nosniff')]
            respond(code,headers)
            return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                    '<meta name="viewport" content="width=device-width,initial-scale=1">'
                    '<title>Rivule · 原单复核</title><main>'+body+'</main></html>').encode()]
        page=env.get('PATH_INFO')
        subject=ROUTES.get(page)
        if not subject:
            return send('404 Not Found',EMPTY)
        if env.get('REQUEST_METHOD')=='GET':
            with closing(connect(uri,uri=True,isolation_level=None)) as db:
                db.execute('BEGIN')
                view=overview(db,OWNER)
                access={(r[3],r[5],r[9]):r for r in eligible(db,subject) if r[-1] is None}
            if view is None:
                return send('404 Not Found',EMPTY)
            status,cards=view
            body='<h1>两助手 · 同一主任务</h1><p>'+escape(status)+'</p>'
            for card in cards:
                auth=access.get((card[0],card[1],card[2]))
                body+='<section aria-label="助手原单"><dl>'+''.join(
                    f'<dt>{escape(k)}</dt><dd>{escape(v)}</dd>' for k,v in zip(LABELS,card))+'</dl>'
                if auth is not None:
                    body+=form(page,key,subject,auth)
                elif card[5]=='待验收':
                    body+='<p>由指定验收人处理</p>'
                body+='</section>'
            return send('200 OK',body)
        if env.get('REQUEST_METHOD')!='POST':
            return send('405 Method Not Allowed',EMPTY)
        try:
            size=int(env.get('CONTENT_LENGTH') or '0')
            if not 0<size<=256 or env.get('CONTENT_TYPE')!='application/x-www-form-urlencoded':
                raise ValueError()
            raw=env['wsgi.input'].read(size)
            if len(raw)!=size:
                raise ValueError()
            supplied=parse_qs(raw.decode('ascii'),strict_parsing=True,keep_blank_values=True,max_num_fields=3)
            if set(supplied)!={'ticket','operation','decision'} or any(len(v)!=1 for v in supplied.values()):
                raise ValueError()
            ticket,op,decision=(supplied[k][0] for k in ('ticket','operation','decision'))
            if not HEX64.fullmatch(ticket) or not OPAQUE.fullmatch(op) or decision not in OPTIONS:
                raise ValueError()
        except (ValueError,UnicodeError):
            return send('400 Bad Request','<h1>提交内容无效</h1>')
        try:
            with open_db(path) as ledger,tx_bridge(ledger):
                # Permission, current original receipt and evidence are checked under
                # the same write transaction as the existing decision/idempotency gate.
                matches=[r for r in eligible(ledger.db,subject)
                         if compare_digest(ticket,issue(key,subject,op,r))]
                if len(matches)!=1:
                    return send('409 Conflict','<h1>当前不能提交，请刷新看板</h1>')
                row=matches[0]
                outcome=ledger.decide(row[1],row[2],row[7],op,decision)
        except (IntegrityError,OperationalError):
            return send('503 Service Unavailable','<h1>保存待确认，请刷新或重试原提交</h1>')
        answers={'recorded':('200 OK','验收决定已记录'),
                 'already-decided':('409 Conflict','已有验收决定'),
                 'operation-conflict':('409 Conflict','已有验收决定')}
        code,message=answers.get(outcome,('409 Conflict','当前不能提交，请刷新看板'))
        return send(code,f'<h1>{message}</h1><a href="{escape(page,quote=True)}">返回看板</a>')
    return app
