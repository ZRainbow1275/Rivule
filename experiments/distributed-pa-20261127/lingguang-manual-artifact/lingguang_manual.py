"""Offline Rivule proof: an explicitly registered artifact isn't a provider receipt."""
from contextlib import closing
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from sqlite3 import connect

from board import open_db
from review import OPAQUE
from source import tx_bridge

MAX_BYTES = 65536
METHOD = "manual-artifact"
LABEL = {
    "no-artifact": "还没有人工登记的产物",
    "pending": "等待人工核对产物",
    "accepted": "人工已验收这份产物",
    "returned": "人工已退回这份产物",
}
SCHEMA = """
CREATE TABLE ling_slot (
 slot TEXT PRIMARY KEY, owner TEXT NOT NULL, workspace TEXT NOT NULL,
 epoch TEXT NOT NULL, active INTEGER NOT NULL, revision INTEGER NOT NULL
);
CREATE TABLE ling_entry (
 route TEXT PRIMARY KEY, owner TEXT NOT NULL, workspace TEXT NOT NULL,
 slot TEXT NOT NULL, epoch TEXT NOT NULL, active INTEGER NOT NULL
);
CREATE TABLE ling_artifact (
 slot TEXT NOT NULL, epoch TEXT NOT NULL, revision INTEGER NOT NULL,
 digest TEXT NOT NULL, PRIMARY KEY (slot, epoch, revision)
);
CREATE TABLE ling_used_epoch (
 slot TEXT NOT NULL, epoch TEXT NOT NULL, PRIMARY KEY (slot, epoch)
);
"""


@dataclass(frozen=True)
class Binding:
    # The offline wrapper supplies these from the catalog + local authorization,
    # never from a shared URL, artifact contents, form/query or provider metadata.
    owner: str
    workspace: str
    slot: str
    epoch: str

    def fields(self):
        return (self.owner, self.workspace, self.slot, self.epoch)


def _id(x):
    return type(x) is str and OPAQUE.fullmatch(x) is not None


def _ok(bind):
    return type(bind) is Binding and all(map(_id, bind.fields()))


def install(path, bindings):
    """Set up synthetic users and their explicit entrance grants."""
    with open_db(path) as ledger:
        ledger.db.executescript(SCHEMA)
        with ledger.transaction():
            slots = {}
            for route, bind in bindings.items():
                if type(route) is not str or not route.startswith("/") or not _ok(bind):
                    raise ValueError("fixture binding required")
                if bind.slot in slots and slots[bind.slot] != bind:
                    raise ValueError("conflicting slot scope")
                if bind.slot not in slots:
                    ledger.db.execute("INSERT INTO ling_slot VALUES (?,?,?,?,1,0)",
                                      (bind.slot, bind.owner, bind.workspace, bind.epoch))
                    ledger.db.execute("INSERT INTO ling_used_epoch VALUES (?,?)", (bind.slot, bind.epoch))
                    slots[bind.slot] = bind
                ledger.db.execute("INSERT INTO ling_entry VALUES (?,?,?,?,?,1)", (route, *bind.fields()))


def _slot(db, bind):
    if not _ok(bind):
        return None
    row = db.execute("""SELECT revision FROM ling_slot
                        WHERE owner=? AND workspace=? AND slot=? AND epoch=? AND active=1""",
                     bind.fields()).fetchone()
    return row[0] if row else None


def register(path, bind, revision, snapshot):
    """Local-owner registration of already selected synthetic bytes. No link or fetch."""
    if type(revision) is not int or not 0 < revision <= 2**63-1:
        return "invalid-revision"
    if type(snapshot) is not bytes or not 0 < len(snapshot) <= MAX_BYTES:
        return "invalid-artifact"
    fingerprint = sha256(snapshot).hexdigest()
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            last = _slot(ledger.db, bind)
            if last is None:
                return "wrong-scope"
            if revision < last:
                return "stale"
            if revision == last:
                row = ledger.db.execute("""SELECT digest FROM ling_artifact
                    WHERE slot=? AND epoch=? AND revision=?""", (bind.slot, bind.epoch, revision)).fetchone()
                return "unchanged" if row and row[0] == fingerprint else "conflicting-revision"
            if last:
                row = ledger.db.execute("""SELECT digest FROM ling_artifact
                    WHERE slot=? AND epoch=? AND revision=?""", (bind.slot, bind.epoch, last)).fetchone()
                if row and row[0] == fingerprint:
                    # Each registration attempt has an ordered receipt, even at
                    # the same bytes: a late earlier different file must not win.
                    ledger.db.execute("INSERT INTO ling_artifact VALUES (?,?,?,?)",
                                      (bind.slot, bind.epoch, revision, fingerprint))
                    ledger.db.execute("UPDATE ling_slot SET revision=? WHERE slot=?", (revision, bind.slot))
                    return "same-artifact"
            ledger.db.execute("INSERT INTO ling_artifact VALUES (?,?,?,?)",
                              (bind.slot, bind.epoch, revision, fingerprint))
            # ReviewLedger stores the artifact identity, not any completion flag.
            old_evidence = ledger._evidence(bind.slot)
            source_seq = old_evidence[-1]+1 if old_evidence else 1
            ledger.sync(bind.slot, bind.epoch, "verified", fingerprint, source_seq=source_seq)
            ledger.db.execute("UPDATE ling_slot SET revision=? WHERE slot=?", (revision, bind.slot))
            return "registered"


def local_review(path, bind, revision, operation, decision):
    """A synthetic explicit decision, on this version, not on a whole workflow."""
    if type(revision) is not int or revision < 1 or not _id(operation) or decision not in ("accepted","returned"):
        return "invalid"
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            current = _slot(ledger.db, bind)
            if current is None:
                return "wrong-scope"
            if current != revision:
                return "version-changed"
            row = ledger.view(bind.slot, bind.epoch)
            if "epoch" not in row:
                return "not-registered"
            return ledger.decide(bind.slot, bind.epoch, row["epoch"], operation, decision)


def disable(path, bind):
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            if _slot(ledger.db, bind) is None:
                return False
            ledger.db.execute("UPDATE ling_slot SET active=0 WHERE slot=?", (bind.slot,))
            row = ledger._evidence(bind.slot)
            if row:
                ledger.sync(bind.slot, bind.epoch, "revoked", source_seq=row[-1]+1)
            return True


def reopen(path, old, new, routes):
    """Fixture-only proof that renewed grants don't inherit references or artifacts."""
    if (not _ok(old) or not _ok(new) or old.fields()[:-1]!=new.fields()[:-1]
            or old.epoch==new.epoch or not routes or len(set(routes))!=len(routes)):
        return False
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            x=ledger.db.execute("SELECT owner,workspace,epoch,active FROM ling_slot WHERE slot=?",
                                (old.slot,)).fetchone()
            if x != (old.owner,old.workspace,old.epoch,0):
                return False
            if ledger.db.execute("SELECT 1 FROM ling_used_epoch WHERE slot=? AND epoch=?",
                                 (new.slot,new.epoch)).fetchone():
                return False
            for route in routes:
                x=ledger.db.execute("SELECT owner,workspace,slot,epoch FROM ling_entry WHERE route=?",
                                    (route,)).fetchone()
                if x != old.fields():
                    return False
            ledger.db.execute("INSERT INTO ling_used_epoch VALUES (?,?)", (new.slot,new.epoch))
            ledger.db.execute("UPDATE ling_slot SET active=1,epoch=?,revision=0 WHERE slot=?",
                              (new.epoch,new.slot))
            for route in routes:
                ledger.db.execute("UPDATE ling_entry SET epoch=?,active=1 WHERE route=?", (new.epoch,route))
            return True


def app_for(path):
    """Two read-only card entrances; local mutations are only injected by a fixture."""
    uri = Path(path).resolve().as_uri()+"?mode=ro"
    def app(env, start):
        method, path_info = env.get("REQUEST_METHOD"), env.get("PATH_INFO")
        bind = None
        with closing(connect(uri, uri=True, isolation_level=None)) as db:
            db.execute("BEGIN")
            row=db.execute("SELECT owner,workspace,slot,epoch FROM ling_entry WHERE route=? AND active=1",
                           (path_info,)).fetchone()
            if row:
                candidate=Binding(*row)
                revision=_slot(db,candidate)
                if revision is not None:
                    bind=candidate
            if bind is None:
                status, body="404 Not Found", "<h1>这张卡片不可见</h1>"
            elif method not in ("GET","HEAD"):
                status, body="405 Method Not Allowed", "<h1>这张卡片仅供查阅</h1>"
            else:
                status="200 OK"
                state="no-artifact"
                if revision:
                    evidence=db.execute("""SELECT d.decision FROM evidence e JOIN ling_artifact a
                        ON e.task=a.slot AND e.grant_key=a.epoch AND e.fingerprint=a.digest
                        LEFT JOIN decisions d ON e.task=d.task AND e.epoch=d.epoch
                        WHERE e.task=? AND e.grant_key=? AND e.phase='verified' AND a.revision=?""",
                        (bind.slot,bind.epoch,revision)).fetchone()
                    if evidence:
                        state=evidence[0] or "pending"
                body=(f'<h1>灵光分享产物</h1><dl><dt>接入方式</dt><dd data-mode="{METHOD}">人工登记</dd>'
                      '<dt>原单执行</dt><dd data-status="unverified">平台执行状态未核验</dd>'
                      f'<dt>产物验收</dt><dd data-review="{state}">{LABEL[state]}</dd></dl>')
        start(status,[("Content-Type","text/html; charset=utf-8"),("Cache-Control","no-store"),
                      ("Content-Security-Policy","default-src 'none'; form-action 'none'; frame-ancestors 'none'"),
                      ("X-Content-Type-Options","nosniff")])
        return [b""] if method=="HEAD" else [
            ('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rivule · 手工登记</title><main>'+
             body+'</main></html>').encode()]
    return app
