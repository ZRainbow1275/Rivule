"""Rivule local fixture: manual comparison is never automatic readback or review."""
from contextlib import closing, contextmanager
from dataclasses import dataclass
from html import escape
from pathlib import Path
import re
from secrets import token_hex
from sqlite3 import connect, Row
from urllib.parse import quote

# These fixtures are local inputs, not provider tokens, users or route authorization.
ROUTES = {"/pilot/bailian": ("d-b", "viewer-test"),
          "/pilot/xiaodou": ("d-x", "viewer-test")}
CAPABILITIES = {
    "bailian": {"display": "百炼 · 北京", "original": "id",
                "read_mode": "manual", "api": "有原单查询；单任务授权待核验"},
    "xiaodou": {"display": "小豆", "original": "manual-handoff",
                "read_mode": "manual", "api": "只读原单接口未核实"},
}
OPAQUE = re.compile(r"[a-z][a-z0-9-]{1,32}")
TOKEN = re.compile(r"[0-9a-f]{32}")
CHECKS = frozenset({"match", "different", "unseen", "not-shown"})
AUTO = "自动回读未实测"
REVIEW = "人工验收未作出"
LIMIT = 2**63 - 1
SCHEMA = """
CREATE TABLE triage_slot (
 slot TEXT PRIMARY KEY, owner TEXT NOT NULL, provider TEXT NOT NULL, region TEXT NOT NULL,
 epoch TEXT NOT NULL, case_ref TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)),
 issued INTEGER NOT NULL CHECK(issued>=0), challenge TEXT NOT NULL,
 evidence_seq INTEGER NOT NULL CHECK(evidence_seq>=0), origin TEXT, step TEXT, artifact TEXT
);
CREATE TABLE triage_epochs(
 slot TEXT NOT NULL, epoch TEXT NOT NULL, PRIMARY KEY(slot,epoch)
);
"""

@dataclass(frozen=True)
class Case:
    slot: str
    owner: str
    provider: str
    region: str
    epoch: str
    ref: str

    def items(self):
        return self.slot,self.owner,self.provider,self.region,self.epoch,self.ref

@dataclass(frozen=True)
class Ticket:
    case: Case
    sequence: int
    challenge: str

@dataclass(frozen=True)
class Observation:
    origin: str
    status: str
    artifact: str

    def facts(self):
        return self.origin,self.status,self.artifact

def _safe_case(c):
    return (type(c) is Case and all(type(x) is str and OPAQUE.fullmatch(x) for x in c.items())
            and ((c.provider,c.region)==("bailian","cn-beijing")
                 or (c.provider,c.region)==("xiaodou","cn-app")))

def _observation(c,o):
    if type(o) is not Observation or any(type(x) is not str or x not in CHECKS for x in o.facts()):
        return False
    if c.provider=="bailian":
        if o.origin!="match" and (o.status,o.artifact)!=("unseen","unseen"):
            return False
        return True
    # Native 小豆 task ID has not been independently supported by a public contract.
    # A manual artifact marker is useful, but cannot verify a task or its status.
    return o.origin=="not-shown" and o.status=="unseen"

@contextmanager
def _write(path):
    with closing(connect(path,timeout=4,isolation_level=None)) as db:
        db.row_factory=Row
        db.execute("BEGIN IMMEDIATE")
        try:
            yield db
        except BaseException:
            db.rollback()
            raise
        else:
            db.commit()

def _add(db, case):
    db.execute("INSERT INTO triage_epochs VALUES (?,?)",(case.slot,case.epoch))
    db.execute("""INSERT INTO triage_slot VALUES (?,?,?,?,?,?,1,0,'',0,NULL,NULL,NULL)""",case.items())

def install(path,cases):
    cases=tuple(cases)
    if not cases or not all(map(_safe_case,cases)) or len({c.slot for c in cases})!=len(cases):
        raise ValueError("scoped synthetic registry required")
    with _write(path) as db:
        # Execute inside the transaction; executescript itself would commit early.
        for statement in SCHEMA.split(";"):
            if statement.strip():
                db.execute(statement)
        for c in cases:
            _add(db,c)

def _selected(db,c):
    return db.execute("""SELECT * FROM triage_slot
                      WHERE slot=? AND owner=? AND provider=? AND region=? AND epoch=? AND case_ref=?""",
                      c.items()).fetchone()

def stage(path,case):
    if not _safe_case(case):
        return None
    with _write(path) as db:
        s=_selected(db,case)
        if not s or not s["active"] or s["issued"]>=LIMIT:
            return None
        seq,token=s["issued"]+1,token_hex(16)
        db.execute("UPDATE triage_slot SET issued=?,challenge=? WHERE slot=?", (seq,token,case.slot))
        return Ticket(case,seq,token)

def record(path,ticket,observation):
    if (type(ticket) is not Ticket or not _safe_case(ticket.case) or
        type(ticket.sequence) is not int or not 0<ticket.sequence<=LIMIT or
        type(ticket.challenge) is not str or TOKEN.fullmatch(ticket.challenge) is None or
        not _observation(ticket.case,observation)):
        return "invalid"
    with _write(path) as db:
        s=_selected(db,ticket.case)
        if not s or not s["active"]:
            return "wrong-selection"
        if (s["issued"],s["challenge"])!=(ticket.sequence,ticket.challenge):
            return "superseded"
        if s["evidence_seq"]==ticket.sequence:
            return "unchanged" if observation.facts()==(s["origin"],s["step"],s["artifact"]) else "conflict"
        db.execute("UPDATE triage_slot SET evidence_seq=?,origin=?,step=?,artifact=? WHERE slot=?",
                   (ticket.sequence,*observation.facts(),ticket.case.slot))
        return "recorded"

def clear(path,case):
    if not _safe_case(case):
        return False
    with _write(path) as db:
        return db.execute("""UPDATE triage_slot
         SET active=0,challenge='',evidence_seq=0,origin=NULL,step=NULL,artifact=NULL
         WHERE slot=? AND owner=? AND provider=? AND region=? AND epoch=? AND case_ref=? AND active=1
        """,case.items()).rowcount==1

def replace(path,old,new):
    if (not _safe_case(old) or not _safe_case(new) or old.items()[:4]!=new.items()[:4]
        or old.epoch==new.epoch):
        return False
    with _write(path) as db:
        s=_selected(db,old)
        if not s or s["active"] or db.execute("SELECT 1 FROM triage_epochs WHERE slot=? AND epoch=?",
                                               (new.slot,new.epoch)).fetchone():
            return False
        db.execute("DELETE FROM triage_slot WHERE slot=?", (old.slot,))
        _add(db,new)
        return True

def _summary(row):
    proof=(row["origin"],row["step"],row["artifact"])
    waiting=row["evidence_seq"]<row["issued"]
    if waiting:
        return "本次等待人工核对"
    if not row["evidence_seq"]:
        return "所选记录待人工核对"
    if row["provider"]=="xiaodou":
        return {"match":"人工交接已登记","different":"交接标记不同",
                "unseen":"交接产物未核对","not-shown":"交接产物未展示"}[proof[2]]
    if "different" in proof:
        return "本次对照不一致"
    if proof==("match","match","match"):
        return "原号、状态和产物已人工对照"
    return "部分字段待人工核对"

def card(path,route):
    loc=ROUTES.get(route) if type(route) is str else None
    if not loc:
        return None
    uri="file:"+quote(str(Path(path).resolve()),safe="/")+"?mode=ro"
    with closing(connect(uri,uri=True,timeout=4)) as db:
        db.row_factory=Row
        row=db.execute("SELECT * FROM triage_slot WHERE slot=? AND owner=? AND active=1",loc).fetchone()
        if not row:
            return None
        expected="bailian" if route=="/pilot/bailian" else "xiaodou"
        if row["provider"]!=expected:
            return None
        cap=CAPABILITIES[expected]
        return {"source":cap["display"], "method":cap["api"],
                "manual":_summary(row), "automatic":AUTO, "review":REVIEW}

def face(path,route):
    row=card(path,route)
    if row is None:
        return None
    keys=(("manual","人工核对"),("automatic","自动回读"),("review","人工验收"))
    cells="".join("<div><dt>"+lab+"</dt><dd>"+escape(row[k])+"</dd></div>" for k,lab in keys)
    return ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>Rivule · 首单核验</title><main><h1>'+escape(row["source"])+'</h1><p>'+
            escape(row["method"])+'</p><dl>'+cells+'</dl></main></html>')
