"""Read-only, synthetic Rivule experiment: publication and personal review are independent."""
from contextlib import closing
from html import escape
from pathlib import Path
from sqlite3 import connect
from completion_board import DIGEST, DISPLAY, BUSINESS, project as original_projection

# Events are append-only fixtures. seq is a trusted ordering key only inside the
# same (authorization generation, space, original, platform) event stream.
EXTRA_SCHEMA = """
CREATE TABLE evidence_event (
  epoch TEXT, workspace TEXT, original TEXT, platform TEXT,
  seq INTEGER NOT NULL, kind TEXT NOT NULL, digest TEXT NOT NULL,
  actor TEXT NOT NULL, verified INTEGER NOT NULL,
  PRIMARY KEY(epoch,workspace,original,platform,seq,kind,digest,actor,verified)
);
CREATE TABLE review_scope (
  viewer TEXT, entrance TEXT, epoch TEXT, workspace TEXT, original TEXT, platform TEXT,
  active INTEGER NOT NULL,
  PRIMARY KEY(viewer,entrance,epoch,workspace,original,platform)
);
"""
ROUTES = {'/desk/original': ('owner','desk'), '/tablet/original': ('owner','tablet'),
          '/peer/original': ('peer','desk'), '/other/original': ('other','desk')}
EVIDENCE = {'missing':'尚无可验收产物', 'available':'产物可查看', 'withdrawn':'产物已撤回',
            'conflict':'产物待核对'}
REVIEW = {'accepted':'你曾验收通过', 'pending':'待你验收',
          'none':'无个人验收记录'}

def evidence_state(events, review_actor):
    public = {}
    own_review = {}
    for seq, kind, digest, actor in events:
        if type(seq) is not int or seq < 1 or not DIGEST.fullmatch(digest):
            continue
        if kind in {'publish','withdraw'} and actor == 'publisher':
            public.setdefault(seq, set()).add((kind,digest))
        if kind == 'accept' and review_actor is not None and actor == review_actor:
            own_review.setdefault(seq, set()).add(digest)
    if not public:
        return 'missing','none'
    publishes = [(seq,d) for seq, records in public.items() for kind,d in records if kind=='publish']
    withdrawals = [(seq,d) for seq, records in public.items() for kind,d in records if kind=='withdraw']
    if any(len(records)>1 for records in public.values()) or len({d for _,d in publishes})>1:
        return 'conflict','none'
    if not publishes:
        return ('withdrawn' if withdrawals else 'missing'),'none'

    first, published_digest = min(publishes)
    matching = [seq for seq,d in withdrawals if d==published_digest]
    # One final artifact per original in this fixture. A withdrawal for a different
    # digest is unresolved evidence, not permission to keep serving this one.
    if len(matching)!=len(withdrawals):
        return 'conflict','none'
    cutoff = min(matching, default=None)
    own_accepted = any(ds=={published_digest} and first<seq
                       and seq not in public
                       and (cutoff is None or seq<cutoff) for seq,ds in own_review.items())
    if cutoff is not None:
        return 'withdrawn','accepted' if own_accepted else 'none'
    return 'available','accepted' if own_accepted else ('pending' if review_actor else 'none')

def project(db, viewer, entrance):
    base = original_projection(db,viewer,entrance)
    if not base:
        return None
    binding = db.execute(
        'SELECT epoch,workspace,original,platform FROM access '
        'WHERE viewer=? AND entrance=? AND active=1', (viewer,entrance)).fetchone()
    allowed = db.execute(
        'SELECT 1 FROM review_scope WHERE viewer=? AND entrance=? AND '
        '(epoch,workspace,original,platform)=(?,?,?,?) AND active=1',
        (viewer,entrance,*binding)).fetchone()
    orig,display,execution,_,_ = base
    evidence,review='missing','none'
    if execution=='completed':
        events=db.execute(
            'SELECT seq,kind,digest,actor FROM evidence_event WHERE '
            '(epoch,workspace,original,platform)=(?,?,?,?) AND verified=1', binding)
        evidence,review=evidence_state(events, viewer if allowed else None)
    return orig,display,execution,evidence,review

def app_for(path):
    uri=Path(path).resolve().as_uri()+'?mode=ro'
    def app(env,start):
        route=ROUTES.get(env.get('PATH_INFO'))
        method=env.get('REQUEST_METHOD')
        state=None
        if route and method=='GET':
            with closing(connect(uri,uri=True,isolation_level=None)) as db:
                db.execute('BEGIN')
                state=project(db,*route)
        if state:
            orig,display,execution,evidence,review=state
            status='200 OK'
            body=(f'<h1>原单 {escape(orig)}</h1><dl>'
                  f'<dt>平台卡片</dt><dd data-display="{display}">{DISPLAY[display]}</dd>'
                  f'<dt>执行</dt><dd data-execution="{execution}">{BUSINESS[execution]}</dd>'
                  f'<dt>当前产物</dt><dd data-evidence="{evidence}">{EVIDENCE[evidence]}</dd>'
                  f'<dt>个人验收</dt><dd data-review="{review}">{REVIEW[review]}</dd></dl>')
        elif route and method!='GET':
            status,body='405 Method Not Allowed','<h1>仅供核对</h1>'
        else:
            status,body='404 Not Found','<h1>原单不可见</h1>'
        start(status,[('Content-Type','text/html; charset=utf-8'), ('Cache-Control','private, no-store'),
            ('Content-Security-Policy',"default-src 'none'; form-action 'none'; frame-ancestors 'none'")])
        return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rivule · 原单核对</title><main>'
                 +body+'</main></html>').encode()]
    return app
