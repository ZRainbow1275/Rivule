"""Offline reconciliation only. No HTTP client, real IDs, tokens, or transport."""
from contextlib import contextmanager
import sqlite3


@contextmanager
def session(path, write=False):
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    try:
        if write:
            db.execute("BEGIN IMMEDIATE")
        yield db
        if write:
            db.commit()
    finally:
        db.close()


def init(path):
    with session(path, True) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS doubao_fixture (
            slot TEXT PRIMARY KEY, source TEXT NOT NULL CHECK(source='doubao-plugin-remote'),
            app TEXT NOT NULL, environment TEXT NOT NULL, owner TEXT NOT NULL,
            business TEXT NOT NULL, template TEXT NOT NULL, remote TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0, ticket INTEGER NOT NULL DEFAULT 0,
            phase TEXT NOT NULL DEFAULT 'running', pending TEXT,
            detail INTEGER, progress INTEGER NOT NULL DEFAULT 0,
            UNIQUE(app,environment,owner,business), UNIQUE(app,environment,remote)
        )""")


def bind(path, slot, scope, remote):
    # Explicit synthetic create acknowledgments only. Duplicate create receipts
    # with the same business scope do not create a second board row.
    if scope[0] != "doubao-plugin-remote" or not remote:
        return False
    with session(path, True) as db:
        try:
            db.execute("""INSERT INTO doubao_fixture
                (slot,source,app,environment,owner,business,template,remote)
                VALUES(?,?,?,?,?,?,?,?)""", (slot, *scope, remote))
            return True
        except sqlite3.IntegrityError:
            return False


def _row(db, slot, scope):
    return db.execute("""SELECT * FROM doubao_fixture WHERE slot=? AND source=?
        AND app=? AND environment=? AND owner=? AND business=? AND template=?""",
        (slot, *scope)).fetchone()


def prepare(path, slot, scope, kind, *, detail=None, fact=False):
    """Reserve exactly one simulated write; this never sends it."""
    if kind not in ("update", "complete"):
        return None
    if kind == "complete" and (fact is not True or detail is not None):
        return None
    if kind == "update" and (type(detail) is not int or not 0 <= detail <= 100):
        return None
    with session(path, True) as db:
        row = _row(db, slot, scope)
        if row is None or row["phase"] != "running" or row["pending"]:
            return None
        if kind == "update" and detail < row["progress"]:
            return None
        next_ticket = row["ticket"] + 1
        db.execute("UPDATE doubao_fixture SET ticket=?,pending=?,detail=? WHERE slot=?",
                   (next_ticket, kind, detail, slot))
        return (next_ticket, row["revision"], kind)


def reconcile(path, slot, scope, ticket, observation):
    """Consume only the current receipt. Missing/ambiguous outcomes freeze this row.

    Synthetic observations represent independently correlated inputs, not public API fields.
    """
    with session(path, True) as db:
        row = _row(db, slot, scope)
        if row is None or row["phase"] != "running" or row["pending"] is None:
            return False
        if ticket != (row["ticket"], row["revision"], row["pending"]):
            return False
        if observation == "not-sent":
            db.execute("UPDATE doubao_fixture SET pending=NULL,detail=NULL WHERE slot=?", (slot,))
        elif observation == "ack-with-next" and row["pending"] == "update":
            db.execute("""UPDATE doubao_fixture SET pending=NULL,progress=detail,detail=NULL,
                       revision=revision+1 WHERE slot=?""", (slot,))
        elif observation == "ack-terminal" and row["pending"] == "complete":
            db.execute("""UPDATE doubao_fixture SET pending=NULL,detail=NULL,
                       phase='hidden',revision=revision+1 WHERE slot=?""", (slot,))
        else:
            db.execute("UPDATE doubao_fixture SET phase='verify',pending=NULL,detail=NULL WHERE slot=?",
                       (slot,))
        return True


def board(path, slot, scope):
    with session(path) as db:
        row = _row(db, slot, scope)
        if row is None:
            return None
        running = ("待同步回执" if row["pending"] else
                   "已同步进度" if row["revision"] else "插件任务已创建")
        status = {"running": running,
                  "verify": "同步结果待人工核对",
                  "hidden": "插件终态已确认"}[row["phase"]]
        return {"source": "豆包应用插件", "sync": status, "progress": row["progress"],
                "original_lookup": "不提供", "consumer_xiaodou": "独立人工入口",
                "product_visible": "未实测", "human_acceptance": "未作出"}
