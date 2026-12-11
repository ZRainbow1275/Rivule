"""Synthetic, offline proof: a historical human decision is not current source evidence."""
from contextlib import closing, contextmanager
from dataclasses import dataclass
from html import escape
import json
from pathlib import Path
from secrets import token_hex
from sqlite3 import OperationalError, Row, connect
from urllib.parse import quote

import bailian_readback as ali
import qianfan_readback as qf
from board import TASK

# These paths model two views of the same previously selected fixture.
# They are not authentication or a production authorization mechanism.
VIEWS = {"/desk": "reference-person", "/tablet": "reference-person"}
MAX_SEQ = 2**63 - 1
SCHEMA = """
CREATE TABLE fresh_pilot(
 k INTEGER PRIMARY KEY CHECK(k=1), owner TEXT NOT NULL, binding TEXT NOT NULL, q_binding TEXT NOT NULL,
 active INTEGER NOT NULL CHECK(active IN (0,1)), issued INTEGER NOT NULL,
 nonce TEXT NOT NULL, observed_fact TEXT, issue_result TEXT NOT NULL,
 last_execution TEXT, anchor_digest TEXT, blocked_artifact INTEGER NOT NULL DEFAULT 0,
 historical_pass_seq INTEGER
);
"""
EXECUTION = {
    "queued": "排队中", "running": "执行中", "provider-completed": "执行已结束",
    "provider-failed": "执行失败", "provider-cancelled": "执行已取消",
}
READ = {
    "not-checked": "未核对", "pending": "正在核对", "permission": "本次来源拒绝读取",
    "missing": "本次未找到原单", "unconfirmed": "本次未核实",
    "fresh": "本次已核实", "output-missing": "执行已核实，产物待核对",
    "artifact-changed": "产物已变更，待核对", "disputed": "来源证据有冲突",
}
TERMINAL = {"provider-completed", "provider-failed", "provider-cancelled"}


@dataclass(frozen=True)
class Ticket:
    original: ali.Original
    sequence: int
    nonce: str


def _canon(values):
    return json.dumps(values, ensure_ascii=True, separators=(",", ":"))


def _binding(original):
    if type(original) is not ali.Original or ali.get_path(original.scope, original) is None:
        return None
    s = original.scope
    return _canon((s.family, s.region, s.workspace, s.app, s.principal, s.grant,
                   original.response_id, original.created_at))


def _uri(path):
    return "file:" + quote(str(Path(path).resolve()), safe="/") + "?mode=ro"


def _session():
    return {"timeout": 4, "isolation_level": None}


@contextmanager
def _write(path):
    with closing(connect(path, **_session())) as db:
        db.row_factory = Row
        db.execute("BEGIN IMMEDIATE")
        try:
            yield db
        except BaseException:
            db.rollback()
            raise
        else:
            db.commit()


def _row(db):
    return db.execute("SELECT * FROM fresh_pilot WHERE k=1").fetchone()


def install(path, original, q_original):
    """Attach an independently selected synthetic Bailian original to the same local fixture."""
    origin = _binding(original)
    if origin is None or original.scope.principal != VIEWS["/desk"]:
        raise ValueError("selected fixture owner and source required")
    if (type(q_original) is not qf.Original or q_original.source != qf.SOURCE
        or q_original.principal != original.scope.principal):
        raise ValueError("independently selected Qianfan original required")
    qbind = _canon(q_original.fields())
    with _write(path) as db:
        if _q_scope(db) != qbind:
            raise ValueError("Qianfan receipt outside the board")
        db.execute(SCHEMA)
        db.execute("""INSERT INTO fresh_pilot
             (k,owner,binding,q_binding,active,issued,nonce,issue_result)
             VALUES (1,?,?,?,1,0,'','not-checked')""", (original.scope.principal, origin, qbind))


def issue(path, original):
    """Trusted fixture bridge only. Creating a read ticket never submits another task."""
    b = _binding(original)
    if b is None:
        return None
    with _write(path) as db:
        r = _row(db)
        if r["binding"] != b or not r["active"] or r["issued"] >= MAX_SEQ:
            return None
        seq, nonce = r["issued"] + 1, token_hex(16)
        db.execute("""UPDATE fresh_pilot SET issued=?,nonce=?,observed_fact=NULL,issue_result='pending'
                      WHERE k=1""", (seq, nonce))
        return Ticket(original, seq, nonce)


def _reduce(original, cap):
    # Use the established shape/fingerprint parser before any persistence.
    # HTTP failure and timeout are about this read, not provider execution.
    code = cap.http_status if type(cap.http_status) is int else None
    if code in (401,403):
        return ("permission", None, None)
    if code == 404:
        return ("missing", None, None)
    if code != 200:
        return ("unconfirmed",None,None)
    value = ali.project(original.scope, original, (cap,))
    if value.can_resubmit or not value.original or value.execution not in EXECUTION:
        return ("unconfirmed",None,None)
    if value.state == "output-needs-check" and value.execution == "provider-completed":
        return ("output-missing",value.execution,None)
    if value.state != "original-status":
        return ("unconfirmed",None,None)
    if value.execution == "provider-completed" and not value.digest:
        return ("output-missing",value.execution,None)
    return ("fresh",value.execution,value.digest)


def receive(path, ticket, cap):
    """A bound outcome closes the newest read; old or foreign arrivals write nothing."""
    if type(ticket) is not Ticket or type(cap) is not ali.Capture:
        return "wrong-original"
    b = _binding(ticket.original)
    if (b is None or cap.scope != ticket.original.scope
        or cap.response_id != ticket.original.response_id
        or type(ticket.sequence) is not int or type(ticket.nonce) is not str):
        return "wrong-original"
    with _write(path) as db:
        r = _row(db)
        if r["binding"] != b:
            return "wrong-original"
        if not r["active"]:
            return "revoked"
        if (r["issued"], r["nonce"]) != (ticket.sequence, ticket.nonce):
            return "superseded"
        status, execution, digest = _reduce(ticket.original, cap)
        fact = _canon((status, execution, digest))
        if r["observed_fact"] is not None:
            if r["observed_fact"] == fact:
                return "unchanged"
            # An outcome already recorded for this issue cannot be overwritten,
            # including a delayed 200 after a denial. Quarantine proven-response
            # equivocation; a denial never upgrades even when replayed.
            if r["issue_result"] in ("fresh","output-missing","artifact-changed"):
                changed = r["blocked_artifact"] or (
                    digest is not None and r["anchor_digest"] and digest != r["anchor_digest"])
                db.execute("UPDATE fresh_pilot SET issue_result='disputed',blocked_artifact=? WHERE k=1",
                           (int(bool(changed)),))
                return "disputed"
            return "closed"
        if execution and r["last_execution"] and ali.RANK[execution] < ali.RANK[r["last_execution"]]:
            status, execution, digest = "unconfirmed", None, None
        elif execution in TERMINAL and r["last_execution"] in TERMINAL and execution != r["last_execution"]:
            status, execution, digest = "disputed", None, None
        # The first independently confirmed artifact is the anchor. Seeing another
        # hash is a new evidence problem, even if a later response reverts to A.
        anchor = r["anchor_digest"] or digest
        changed = r["blocked_artifact"] or (digest is not None and anchor != digest)
        if changed and status in ("fresh","output-missing"):
            status = "artifact-changed"
        db.execute("""UPDATE fresh_pilot SET issue_result=?,observed_fact=?,last_execution=?,
                         anchor_digest=?,blocked_artifact=? WHERE k=1""",
                   (status, fact, execution or r["last_execution"], anchor, int(changed)))
        return status


def fixture_prior_pass(path, original):
    """Seed an earlier explicit human decision for this test, never a UI operation."""
    b = _binding(original)
    with _write(path) as db:
        r = _row(db)
        if (not b or b != r["binding"] or not r["active"] or r["issue_result"] != "fresh"
            or not r["anchor_digest"] or r["historical_pass_seq"] is not None):
            return False
        db.execute("UPDATE fresh_pilot SET historical_pass_seq=? WHERE k=1", (r["issued"],))
        return True


def revoke(path, original):
    """Test-only explicit revocation, distinct from an upstream GET returning 403."""
    b = _binding(original)
    with _write(path) as db:
        return db.execute("UPDATE fresh_pilot SET active=0 WHERE binding=? AND active=1", (b,)).rowcount == 1


def _q_scope(db):
    # The root receipt remains the binding even after a verified external continuation.
    row = db.execute("""SELECT r.source,r.tenant,r.workspace,r.app,r.principal,r.grant_epoch,root.execute_id
        FROM qianfan_reads r
        JOIN qianfan_slices root ON root.task=r.task AND root.generation=0
        JOIN qianfan_slices current ON current.task=r.task AND current.generation=r.generation
                AND current.execute_id=r.execute_id
        WHERE r.task=?""", (TASK,)).fetchone()
    return _canon(tuple(row)) if row else None


def view(path, subject):
    """Read one snapshot for both cards. No route performs a refresh/write."""
    if subject != VIEWS["/desk"]:
        return None
    with closing(connect(_uri(path),uri=True,**_session())) as db:
        db.row_factory = Row
        db.execute("BEGIN")
        r = _row(db)
        if r is None or r["owner"] != subject:
            return None
        q = (db.execute("SELECT status FROM originals WHERE task=?", (TASK,)).fetchone()
             if _q_scope(db) == r["q_binding"] else None)
        qstate = {"waiting":"等待你补充","running":"执行中","ended":"执行已结束"}.get(q[0] if q else None)
        qcard = {"执行":qstate,"验收":"未开始"} if qstate else None
        a = None
        if r["active"]:
            latest, exe, prior = r["issue_result"], r["last_execution"], r["historical_pass_seq"]
            observed = latest in ("fresh","output-missing","artifact-changed")
            historical = "曾验收通过" if prior is not None else "无记录"
            current = "待核对"
            if latest=="fresh" and r["anchor_digest"] and exe=="provider-completed":
                current = "原件一致，已有验收" if prior is not None else "原件一致，待人工验收"
            if latest=="fresh" and exe!="provider-completed":
                current = "未进入验收"
            a = {"本次核验":READ[latest], "当前执行":EXECUTION[exe] if observed else "本次未确认",
                 "上次确认":EXECUTION.get(exe,"无记录"), "当前验收":current, "历史验收":historical}
        return {"百炼":a,"千帆":qcard}


def app_for(path):
    """Only fixed lab routes; caller-supplied IDs/auth do not select a principal."""
    def app(env, respond):
        route, method=env.get("PATH_INFO"),env.get("REQUEST_METHOD")
        who=VIEWS.get(route) if not env.get("QUERY_STRING") else None
        result=None
        if not who:
            status="404 Not Found"
        elif method!="GET":
            status="405 Method Not Allowed"
        else:
            try:
                result=view(path,who)
                status="200 OK" if result is not None else "404 Not Found"
            except OperationalError:
                status="503 Service Unavailable"
        body="<p>看板暂不可用</p>"
        if result is not None:
            body="".join('<article><h2>'+escape(name)+'</h2>'+(
                '<dl>'+''.join('<dt>'+escape(k)+'</dt><dd>'+escape(v)+'</dd>' for k,v in values.items())
                +'</dl>' if values else '<p>原单不可见</p>')+'</article>' for name,values in result.items())
        headers=[("Content-Type","text/html; charset=utf-8"),("Cache-Control","no-store"),
                 ("Vary","Authorization, Cookie"),("X-Content-Type-Options","nosniff"),
                 ("Content-Security-Policy","default-src 'none'; form-action 'none'; frame-ancestors 'none'")]
        if status.startswith("405"):
            headers.append(("Allow","GET"))
        respond(status,headers)
        return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rivule · 原单核验</title><main>'
                 +body+"</main>").encode()]
    return app
