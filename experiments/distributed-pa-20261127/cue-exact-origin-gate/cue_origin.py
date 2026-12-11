"""Local fixture only: gate exact Cue/Manus originals before any readback."""
from contextlib import closing
from dataclasses import dataclass
from html import escape
from json import dumps
from pathlib import Path
import re
from secrets import token_hex
from sqlite3 import connect

from board import open_db

ID = re.compile(r"[A-Za-z0-9_-]{1,128}", re.ASCII)
KINDS = {"standard", "project", "agent_subtask"}
PHASES = {
    "ready": "等待核对原任务", "running": "原任务执行中",
    "waiting": "原任务等你补充", "stopped": "主任务已停止",
    "background": "主任务已停，后台仍在执行", "error": "原任务报错",
    "unavailable": "本次未核到原单", "manual": "改用人工对照",
    "withdrawn": "已撤回授权"
}
SCHEMA = """
CREATE TABLE cue_selection (
 slot TEXT PRIMARY KEY, tenant TEXT, workspace TEXT, account TEXT, client TEXT,
 epoch TEXT, original_id TEXT, kind TEXT, consent INTEGER, nonsensitive INTEGER,
 mode TEXT, issued INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0,
 phase TEXT NOT NULL, updated INTEGER, issue_nonce TEXT
);
CREATE TABLE cue_creation (
 slot TEXT PRIMARY KEY, tenant TEXT, workspace TEXT, account TEXT, client TEXT,
 original_id TEXT, kind TEXT, provenance TEXT, project TEXT
);
"""


@dataclass(frozen=True)
class Grant:
    tenant: str
    workspace: str
    account: str
    client: str
    epoch: str
    mode: str
    scopes: tuple

    def scope(self):
        return (self.tenant, self.workspace, self.account, self.client, self.epoch)


@dataclass(frozen=True)
class Selection:
    original_id: str
    kind: str
    consent: bool
    nonsensitive: bool


@dataclass(frozen=True)
class Creation:
    tenant: str
    workspace: str
    account: str
    client: str
    original_id: str
    kind: str
    provenance: str  # local fixture contains pre-existing same-client creation receipt
    project: str | None = None


@dataclass(frozen=True)
class Ticket:
    slot: str
    grant: Grant
    original_id: str
    issue_order: int
    nonce: str

    def offline_request(self):
        # Read-only mock descriptor, never passed to a network client.
        return ("GET", "task.detail", ("task_id", self.original_id))


def _id(x):
    return type(x) is str and ID.fullmatch(x) is not None


def _original(x):
    return _id(x) and not x.startswith("agent-default")


def _allowed(grant):
    return (type(grant) is Grant and all(map(_id, grant.scope()))
            and grant.mode == "standard-team-oauth"
            and type(grant.scopes) is tuple and grant.scopes == ("create_task",))


def install(path, records):
    """Import fixture selections and local creation evidence. There is no HTTP writer."""
    with open_db(path) as ledger:
        ledger.db.executescript(SCHEMA)
        with ledger.transaction():
            for slot, (grant, chosen, receipt) in records.items():
                if not _id(slot) or type(grant) is not Grant or type(chosen) is not Selection:
                    raise ValueError("fixture record required")
                match = (type(receipt) is Creation and _original(chosen.original_id)
                         and receipt.provenance == "local-original-create"
                         and (receipt.tenant, receipt.workspace, receipt.account, receipt.client)
                             == grant.scope()[:4]
                         and chosen.original_id == receipt.original_id
                         and chosen.kind == receipt.kind and type(chosen.kind) is str and chosen.kind in KINDS
                         and ((chosen.kind == "project" and _id(receipt.project))
                              or (chosen.kind != "project" and receipt.project is None)))
                ok = bool(_allowed(grant) and match and chosen.consent is True and chosen.nonsensitive is True)
                ledger.db.execute("""INSERT INTO cue_selection
                    (slot,tenant,workspace,account,client,epoch,original_id,kind,consent,nonsensitive,mode,phase)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (slot, *grant.scope(), chosen.original_id if ok else None, chosen.kind if ok else None,
                     int(chosen.consent is True), int(chosen.nonsensitive is True), grant.mode,
                     "ready" if ok else "manual"))
                if ok:
                    ledger.db.execute("INSERT INTO cue_creation VALUES (?,?,?,?,?,?,?,?,?)",
                        (slot, receipt.tenant, receipt.workspace, receipt.account, receipt.client,
                         receipt.original_id, receipt.kind, receipt.provenance, receipt.project))


def _current(db, slot, grant):
    if not _allowed(grant) or not _id(slot):
        return None
    return db.execute("""SELECT s.original_id,s.kind,s.issued,s.seen,s.phase,s.updated,c.project,s.issue_nonce
        FROM cue_selection s JOIN cue_creation c USING(slot)
        WHERE s.slot=? AND s.tenant=? AND s.workspace=? AND s.account=? AND s.client=? AND s.epoch=?
        AND s.consent=1 AND s.nonsensitive=1 AND s.mode='standard-team-oauth'
        AND c.tenant=s.tenant AND c.workspace=s.workspace AND c.account=s.account AND c.client=s.client
        AND c.original_id=s.original_id AND c.kind=s.kind AND c.provenance='local-original-create'""",
        (slot, *grant.scope())).fetchone()


def issue(path, slot, grant):
    with open_db(path) as ledger:
        with ledger.transaction():
            row = _current(ledger.db, slot, grant)
            if not row or row[4] in {"manual", "unavailable", "withdrawn"} or row[2] >= 2**63-1:
                return None
            ordinal = row[2]+1
            nonce = token_hex(16)
            ledger.db.execute("UPDATE cue_selection SET issued=?,issue_nonce=? WHERE slot=?", (ordinal, nonce, slot))
            return Ticket(slot, grant, row[0], ordinal, nonce)


def consume(path, ticket, http_status, payload):
    """Only a matching, synthetic transport result can update the execution lane."""
    if type(ticket) is not Ticket or type(ticket.issue_order) is not int:
        return "unbound"
    with open_db(path) as ledger:
        with ledger.transaction():
            row = _current(ledger.db, ticket.slot, ticket.grant)
            if not row or row[0] != ticket.original_id or row[4] in {"unavailable", "withdrawn"}:
                return "unbound"
            task_id, kind, issued, seen, phase, previous, project, nonce = row
            if issued <= 0 or ticket.issue_order != issued or seen >= issued or ticket.nonce != nonce:
                return "stale"
            if type(http_status) is not int:
                return "unverified"
            if http_status in {401, 403, 404}:
                ledger.db.execute("UPDATE cue_selection SET seen=?,phase='unavailable' WHERE slot=?",
                                  (issued, ticket.slot))
                return "unavailable"
            if http_status != 200 or type(payload) is not dict or payload.get("ok") is not True:
                return "unverified"
            task = payload.get("task")
            if type(task) is not dict or task.get("id") != task_id or task.get("task_type") != kind:
                return "unverified"
            # Never infer ownership from share_visibility/title/API-key fields.
            # The original receipt is mandatory; conflicting optional metadata is rejected.
            if "owner" in task:
                owner = task["owner"]
                if type(owner) is not dict or owner.get("id") != ticket.grant.account:
                    return "unverified"
            if (kind == "project" and task.get("project_id") != project
                    or kind != "project" and task.get("project_id") is not None):
                return "unverified"
            stamp = task.get("updated_at")
            if type(stamp) is not int or not 0 <= stamp <= 2**63-1 or previous is not None and stamp < previous:
                return "unverified"
            new, background = task.get("status"), task.get("has_running_background_jobs", False)
            if type(new) is not str or new not in {"running", "waiting", "stopped", "error"} or type(background) is not bool:
                return "unverified"
            if new == "stopped" and background:
                new = "background"
            if previous == stamp and phase != new:
                return "unverified"
            ledger.db.execute("UPDATE cue_selection SET seen=?,phase=?,updated=? WHERE slot=?",
                              (issued, new, stamp, ticket.slot))
            return "recorded"


def withdraw(path, slot, grant):
    with open_db(path) as ledger:
        with ledger.transaction():
            row = _current(ledger.db, slot, grant)
            if not row or row[4] == "withdrawn":
                return False
            ledger.db.execute("""UPDATE cue_selection SET phase='withdrawn',original_id=NULL,kind=NULL,
                              updated=NULL,issue_nonce=NULL WHERE slot=?""", (slot,))
            ledger.db.execute("DELETE FROM cue_creation WHERE slot=?", (slot,))
            return True


def make_app(path, routes):
    """Both mock board entrances project selections; GET never issues a refresh ticket."""
    trusted_routes = dict(routes)
    def app(env, start):
        method, route = env.get("REQUEST_METHOD"), env.get("PATH_INFO")
        headers = [("Content-Type", "application/json; charset=utf-8"), ("Cache-Control", "no-store")]
        if method != "GET":
            start("405 Method Not Allowed", headers+[("Allow", "GET")])
            return [b"{}"]
        route_scope = trusted_routes.get(route)
        if route_scope is None:
            start("404 Not Found", headers)
            return [b"{}"]
        slot, scope = route_scope
        with closing(connect(Path(path).resolve().as_uri()+"?mode=ro", uri=True)) as db:
            result = db.execute("""SELECT phase FROM cue_selection
                WHERE slot=? AND tenant=? AND workspace=? AND account=? AND client=? AND epoch=?""",
                (slot, *scope)).fetchone()
        phase = result[0] if result else "withdrawn"
        reply = {"来源": "Cue / Manus · 离线演练", "原任务": PHASES[phase],
                 "产物验收": "与任务状态分别验收", "操作": "原平台人工核对" if phase in
                 {"unavailable", "manual"} else None}
        if env.get("HTTP_ACCEPT") == "application/json":
            start("200 OK", headers)
            return [dumps(reply, ensure_ascii=False).encode()]
        tiles = "".join(f"<div><dt>{escape(k)}</dt><dd>{escape(v)}</dd></div>"
                        for k, v in reply.items() if v)
        html = ("<!doctype html><html lang='zh-CN'><meta charset='utf-8'>"
                "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                "<title>Cue 原单对照</title><style>"
                "body{max-width:40rem;margin:8vh auto;padding:0 1.2rem;background:#f1f1ea;color:#243030;"
                "font:1rem/1.6 system-ui}dl{display:grid;gap:.7rem}dl div{background:#fff;padding:.8rem 1rem;"
                "border-radius:.6rem}dt{color:#41584e;font-size:.85rem}dd{margin:0;font-weight:650}</style>"
                "<main><h1>Cue 原单对照</h1><dl>"+tiles+"</dl></main></html>")
        start("200 OK", [("Content-Type", "text/html; charset=utf-8"), ("Cache-Control", "no-store"),
                         ("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")])
        return [html.encode()]
    return app
