"""Genspark Classic -> New: an offline, manually attested lineage projection.

No provider URLs, client/cookies/credentials, or provider write routes.
Values are created inside the isolated test; do not use this as an API adapter.
"""
from contextlib import closing, contextmanager
from dataclasses import dataclass
from hashlib import sha256
from html import escape
from pathlib import Path
import json
import re
import sqlite3

# Identity and versions are lab-generated, not vendor identifier syntax.
TOKEN = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
STATES = {
    "waiting": "原端等待补充",
    "running": "原端进行中",
    "completed": "原端显示完成",
    "failed": "原端显示失败",
}
ROUTE = "/lab/genspark-continuation"
SCHEMA = """
CREATE TABLE access(scope TEXT, session TEXT, mode TEXT, epoch INT,
                    allowed INT, PRIMARY KEY(scope,session));
CREATE TABLE observation(scope TEXT, session TEXT, epoch INT, seq INT, state TEXT,
                         PRIMARY KEY(scope,session,epoch));
CREATE TABLE continuation(scope TEXT, classic TEXT, classic_epoch INT, new TEXT,
                          new_epoch INT, receipt TEXT, history TEXT,
                          old_links INT, PRIMARY KEY(scope,classic,classic_epoch),
                          UNIQUE(scope,new,new_epoch), UNIQUE(scope,receipt));
CREATE TABLE asset(scope TEXT, session TEXT, epoch INT, version INT, imprint TEXT,
                  checked TEXT DEFAULT NULL, PRIMARY KEY(scope,session,epoch));
"""


class Rejected(ValueError):
    pass


@dataclass(frozen=True)
class Selection:
    classic: str
    new: str


def positive(n):
    return type(n) is int and n > 0


def token(*pieces):
    if not all(type(x) is str and TOKEN.fullmatch(x) for x in pieces):
        raise Rejected("lab identity invalid")


def database(path, *, readonly=False):
    db = (sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)
          if readonly else sqlite3.connect(path))
    db.row_factory = sqlite3.Row
    return db


def setup(path):
    with closing(database(path)) as db:
        db.executescript(SCHEMA)


@contextmanager
def write(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def change_access(db, scope, session, mode, epoch, allowed):
    """An explicit lab setting. A later epoch never revives prior evidence."""
    token(scope, session)
    if mode not in ("classic", "new") or not positive(epoch) or type(allowed) is not bool:
        raise Rejected("invalid lab grant")
    with write(db):
        old = db.execute("SELECT * FROM access WHERE scope=? AND session=?",
                         (scope, session)).fetchone()
        if old and (old["mode"] != mode or epoch < old["epoch"]):
            raise Rejected("wrong mode or stale grant")
        if old and epoch == old["epoch"]:
            if old["allowed"] != int(allowed):
                raise Rejected("access switch requires new epoch")
            return "already"
        db.execute("INSERT OR REPLACE INTO access VALUES(?,?,?,?,?)",
                   (scope, session, mode, epoch, allowed))
        return "recorded"


def allowed(db, scope, session, mode):
    return db.execute("SELECT epoch FROM access WHERE scope=? AND session=? AND mode=? AND allowed=1",
                      (scope, session, mode)).fetchone()


def active(db, scope, session, mode, epoch):
    access = allowed(db, scope, session, mode)
    if not positive(epoch) or not access or access["epoch"] != epoch:
        raise Rejected("current local access required")


def record_continuation(db, scope, selection, classic_epoch, new_epoch, receipt,
                        *, confirmed, history, old_links):
    """Register a user-observed successor after it exists, never run Continue."""
    token(scope, selection.classic, selection.new, receipt)
    if (selection.classic == selection.new or confirmed is not True or
            history not in ("first-turn-context", "possibly-trimmed", "not-observed")
            or type(old_links) is not bool):
        raise Rejected("requires two distinct sessions and explicit attestation")
    row = (scope, selection.classic, classic_epoch, selection.new, new_epoch,
           receipt, history, int(old_links))
    with write(db):
        active(db, scope, selection.classic, "classic", classic_epoch)
        active(db, scope, selection.new, "new", new_epoch)
        existing = db.execute(
            """SELECT * FROM continuation WHERE scope=? AND
                 ((classic=? AND classic_epoch=?) OR (new=? AND new_epoch=?) OR receipt=?)""",
            (scope, selection.classic, classic_epoch, selection.new, new_epoch, receipt),
        ).fetchall()
        if existing:
            if len(existing) == 1 and tuple(existing[0]) == row:
                return "already"
            raise Rejected("different successor or attestations need human review")
        db.execute("INSERT INTO continuation VALUES(?,?,?,?,?,?,?,?)", row)
        return "recorded"


def observe(db, scope, session, mode, epoch, seq, state):
    """Manual source observation. A reconnect alone performs no write/readback."""
    token(scope, session)
    if not positive(seq) or not isinstance(state, str) or state not in STATES:
        raise Rejected("invalid source observation")
    args = (scope, session, epoch)
    with write(db):
        active(db, scope, session, mode, epoch)
        old = db.execute("SELECT seq,state FROM observation WHERE scope=? AND session=? AND epoch=?",
                         args).fetchone()
        if old and seq <= old["seq"]:
            if seq == old["seq"] and state != old["state"]:
                raise Rejected("conflicting same-version observation")
            return "already" if seq == old["seq"] else "stale"
        db.execute("INSERT OR REPLACE INTO observation VALUES(?,?,?,?,?)", (*args, seq, state))
        return "recorded"


def register_new_asset(db, scope, new, epoch, version, sample):
    """Only exact bounded synthetic bytes explicitly supplied for the New session."""
    token(scope, new)
    if type(sample) is not bytes or not (1 <= len(sample) <= 4096) or not positive(version):
        raise Rejected("requires versioned sample bytes, not a link")
    imprint = sha256(sample).hexdigest()
    args = (scope, new, epoch)
    with write(db):
        active(db, scope, new, "new", epoch)
        old = db.execute("SELECT version,imprint FROM asset WHERE scope=? AND session=? AND epoch=?",
                         args).fetchone()
        if old and version <= old["version"]:
            if version == old["version"] and imprint != old["imprint"]:
                raise Rejected("conflicting same-version bytes")
            return "already" if old["version"] == version else "stale"
        db.execute("INSERT OR REPLACE INTO asset VALUES(?,?,?,?,?,NULL)", (*args, version, imprint))
        return "recorded"


def review_asset(db, scope, new, epoch, version, imprint, decision):
    token(scope, new)
    if decision not in ("accepted", "returned") or not positive(version):
        raise Rejected("review decision invalid")
    args = (scope, new, epoch)
    with write(db):
        active(db, scope, new, "new", epoch)
        hit = db.execute("SELECT version,imprint,checked FROM asset WHERE scope=? AND session=? AND epoch=?",
                         args).fetchone()
        if not hit or (hit["version"], hit["imprint"]) != (version, imprint):
            raise Rejected("exact version and fingerprint required")
        if hit["checked"]:
            if decision == hit["checked"]:
                return "already"
            raise Rejected("version already reviewed")
        db.execute("UPDATE asset SET checked=? WHERE scope=? AND session=? AND epoch=?", (decision, *args))
        return "recorded"


def project(path, scope, selection):
    token(scope, selection.classic, selection.new)
    # A transaction keeps grants, lineage, states and review in one read snapshot.
    # No stale UI state is kept across GET requests.
    db = database(path, readonly=True)
    try:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        ca = allowed(db, scope, selection.classic, "classic")
        na = allowed(db, scope, selection.new, "new")
        link = None
        if ca and na:
            link = db.execute("""SELECT history,old_links FROM continuation
                              WHERE scope=? AND classic=? AND classic_epoch=? AND new=? AND new_epoch=?""",
                              (scope, selection.classic, ca["epoch"], selection.new, na["epoch"])).fetchone()
        def visible(session, grant):
            if not grant:
                return None
            obs = db.execute("SELECT state FROM observation WHERE scope=? AND session=? AND epoch=?",
                             (scope, session, grant["epoch"])).fetchone()
            return STATES[obs["state"]] if obs else "尚无人工回读"
        artifact = None
        if na:
            asset = db.execute("SELECT checked FROM asset WHERE scope=? AND session=? AND epoch=?",
                               (scope, selection.new, na["epoch"])).fetchone()
            artifact = ({"accepted": "人工已验收", "returned": "人工已退回", None: "等待人工验收"}[asset["checked"]]
                        if asset else "没有登记新版产物")
        return {
            "mode": "实验回放 · 人工记录 · 未接平台接口",
            "classic": visible(selection.classic, ca),
            "new": visible(selection.new, na),
            "relation": "已人工登记接续" if link else "没有可核对的接续关系",
            "history": {"first-turn-context": "仅记录首轮参考旧历史", "possibly-trimmed": "旧历史可能有截断",
                        "not-observed": "未核对历史范围"}[link["history"]] if link else None,
            "classic_files": "旧文件仅链接，未迁入本卡" if link and link["old_links"] else None,
            "new_artifact": artifact,
        }
    finally:
        db.close()


def app(path, scope, selection):
    """Read-only local view over one chosen pair; URL contains no identities."""
    def wsgi(env, start):
        is_json = env.get("PATH_INFO") == ROUTE + ".json"
        if env.get("PATH_INFO") not in (ROUTE, ROUTE + ".json") or env.get("QUERY_STRING"):
            status, body, mime = "404 Not Found", b"not found", "text/plain"
        elif env.get("REQUEST_METHOD") != "GET":
            status, body, mime = "405 Method Not Allowed", b"read-only", "text/plain"
        else:
            s = project(path, scope, selection)
            status = "200 OK"
            if is_json:
                body, mime = json.dumps(s, ensure_ascii=False).encode(), "application/json"
            else:
                cells = (("旧会话", s["classic"]), ("新会话", s["new"]),
                         ("历史交接", s["history"]), ("旧文件", s["classic_files"]),
                         ("新产物验收", s["new_artifact"]))
                content = "".join(f"<dt>{escape(k)}</dt><dd>{escape(v)}</dd>" for k, v in cells if v)
                body = ("<!doctype html><html lang='zh-CN'><meta charset='utf-8'>"
                        "<title>会话接续回放</title><main><p>" + escape(s["mode"]) + "</p>"
                        "<h1>两张单，各自记进度</h1><p>" + escape(s["relation"]) +
                        "</p><dl>" + content + "</dl></main></html>").encode()
                mime = "text/html"
        start(status, [("Content-Type", mime + "; charset=utf-8"), ("Cache-Control", "no-store"),
                       ("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"),
                       ("Content-Length", str(len(body)))])
        return [body]
    return wsgi
