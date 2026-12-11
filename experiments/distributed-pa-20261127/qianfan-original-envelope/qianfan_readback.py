"""Rivule lab: parse a Baidu Qianfan Workflow Agent readback, entirely offline."""
from dataclasses import dataclass
from hashlib import sha256
import re

from board import GRANT, TASK, open_db
from source import init, project, tx_bridge

SOURCE = "qianfan-workflow"
LIMIT = 2**63 - 1
EXECUTION_ID = re.compile(r"[A-Za-z0-9_-]{1,128}", re.ASCII)


@dataclass(frozen=True)
class Original:
    source: str
    tenant: str
    workspace: str
    app: str
    principal: str
    grant_epoch: str
    execute_id: str  # the ID from the original submit receipt, not a body field here

    def fields(self):
        return (self.source, self.tenant, self.workspace, self.app, self.principal,
                self.grant_epoch, self.execute_id)


@dataclass(frozen=True)
class Ticket:
    origin: Original
    generation: int  # current execution slice on this local original
    sequence: int    # local issue order, not arrival order


def _opaque(value):
    return type(value) is str and 0 < len(value) <= 256 and value.strip() == value and all(not 0xD800 <= ord(c) <= 0xDFFF for c in value)


def _counter(value):
    return type(value) is int and 0 <= value <= LIMIT


def classify(payload):
    """Return a small trusted projection or None. Never return a message body."""
    if type(payload) is not dict or any(k in payload for k in ("code", "requestId")):
        return None
    flag = payload.get("is_completion")
    if type(flag) is str and flag in ("true", "false"):
        flag = flag == "true"  # documented string, official example is a JSON bool
    if type(flag) is not bool:
        return None
    content = payload.get("content")
    if type(content) is not list or len(content) != 1 or type(content[0]) is not dict:
        return None
    row = content[0]
    if row.get("type") != "asynchronize":
        return None
    raw, envelope = row.get("text"), row.get("event")
    if type(raw) is not dict or type(envelope) is not dict:
        return None
    state = envelope.get("status")
    err = envelope.get("error_code_int", 0)
    if (state not in ("done", "running") or type(err) is not int or err != 0
            or envelope.get("error_code", "") != "" or envelope.get("error_message", "") != ""):
        return None
    events, nodes = raw.get("event"), raw.get("node_results")
    if type(events) is not list or type(nodes) is not list or not nodes:
        return None
    if any(type(x) is not dict for x in events + nodes):
        return None
    if any(x.get("node_status") not in ("success", "running") for x in nodes):
        return None
    holds = set()
    for event in events:
        kind, detail, name = event.get("type"), event.get("text"), event.get("name")
        if type(detail) is not dict or not _opaque(name):
            return None
        if kind == "message":
            continue
        if kind != "interrupt" or detail.get("type") != "chat" or not _opaque(detail.get("id")):
            return None
        if sum(n.get("node_template_id") == "chat" and n.get("node_name") == name
               and n.get("node_status") == "running" for n in nodes) != 1:
            return None
        # Transport repeats of the same interruption collapse; two different holds do not.
        holds.add((name, detail["id"]))
    if len(holds) == 1:
        return "waiting", sha256(next(iter(holds))[1].encode()).hexdigest()
    if holds:
        return None
    if flag and state == "done" and all(n["node_status"] == "success" for n in nodes):
        return "ended", None
    if not flag and state == "running":
        return "running", None
    return None


def install(path, origin):
    """Seed a new lab ledger from one synthetic original submit receipt."""
    if type(origin) is not Original or origin.source != SOURCE or not all(map(_opaque, origin.fields())):
        raise ValueError("original receipt required")
    if not EXECUTION_ID.fullmatch(origin.execute_id):
        raise ValueError("invalid execution ID")
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            init(ledger)
            ledger.db.execute("""CREATE TABLE IF NOT EXISTS steps(
                task TEXT PRIMARY KEY, run_key TEXT NOT NULL, generation INTEGER NOT NULL,
                hold TEXT
            )""")
            ledger.db.execute("INSERT INTO steps VALUES (?,?,0,NULL)", (TASK, origin.execute_id))
            project(ledger, GRANT, 1, "running")
            ledger.db.execute("""CREATE TABLE qianfan_reads(
                task TEXT PRIMARY KEY, source TEXT, tenant TEXT, workspace TEXT, app TEXT,
                principal TEXT, grant_epoch TEXT, execute_id TEXT,
                generation INTEGER, issued INTEGER, consumed INTEGER,
                last_status TEXT, last_hold TEXT
            )""")
            ledger.db.execute("INSERT INTO qianfan_reads VALUES (?,?,?,?,?,?,?,?,0,1,0,NULL,NULL)",
                              (TASK, *origin.fields()))
            ledger.db.execute("""CREATE TABLE qianfan_slices(
                task TEXT NOT NULL, generation INTEGER NOT NULL, execute_id TEXT NOT NULL,
                predecessor TEXT, resumed_hold TEXT,
                PRIMARY KEY(task,generation), UNIQUE(task,execute_id)
            )""")
            ledger.db.execute("INSERT INTO qianfan_slices VALUES (?,?,?,NULL,NULL)",
                              (TASK, 0, origin.execute_id))


def _state(ledger):
    q = ledger.db.execute("SELECT * FROM qianfan_reads WHERE task=?", (TASK,)).fetchone()
    step = ledger.db.execute("SELECT run_key,generation,hold FROM steps WHERE task=?", (TASK,)).fetchone()
    view = ledger.db.execute("SELECT seq,status FROM originals WHERE task=?", (TASK,)).fetchone()
    return q, step, view


def issue(path, origin):
    """Issue a local refresh token only; there is no provider client."""
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            q, step, view = _state(ledger)
            if (type(origin) is not Original or q[1:8] != origin.fields()
                    or view[1] == "revoked" or step[0] != origin.execute_id):
                return None
            current = max(q[9], view[0]) + 1
            if not _counter(current):
                return None
            ledger.db.execute("""UPDATE qianfan_reads SET generation=?, issued=?, consumed=0,
                              last_status=NULL, last_hold=NULL WHERE task=?""", (step[1], current, TASK))
            return Ticket(origin, step[1], current)


def receive(path, ticket, transport_origin, payload):
    """Transport origin is trusted local context, never reconstructed from provider JSON."""
    if (type(ticket) is not Ticket or type(transport_origin) is not Original
            or ticket.origin != transport_origin or not _counter(ticket.generation)
            or not _counter(ticket.sequence)):
        return "wrong-original"
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            q, step, view = _state(ledger)
            if q[1:8] != transport_origin.fields() or step[0] != transport_origin.execute_id:
                return "wrong-original"
            if view[1] == "revoked":
                return "revoked"
            if (ticket.generation, ticket.sequence) != (q[8], q[9]) or step[1] != ticket.generation:
                return "old-read"
            # The real sample does not echo execute_id. If one is present, reject
            # conflicting context rather than re-keying this row from the body.
            if type(payload) is dict and "execute_id" in payload and payload["execute_id"] != transport_origin.execute_id:
                return "wrong-original"
            result = classify(payload)
            if result is None:
                return "unverified"
            if q[10]:
                return "unchanged" if result == q[11:13] else "conflicting-read"
            status, hold = result
            if ticket.sequence <= view[0]:
                return "old-read"
            if step[2] and (status != "waiting" or hold != step[2]):
                return "needs-original-resume"
            if view[1] == "ended":
                # Source status-only refreshes never rewrite an existing review/terminal result.
                return "unchanged" if status == "ended" else "conflicting-read"
            stage = project(ledger, GRANT, ticket.sequence, status)
            if status == "waiting" and stage == "pending":
                ledger.db.execute("UPDATE steps SET hold=? WHERE task=?", (hold, TASK))
            ledger.db.execute("""UPDATE qianfan_reads SET consumed=1,last_status=?,last_hold=?
                              WHERE task=?""", (status, hold, TASK))
            return status


def record_external_resume(path, old, new, interruption_id):
    """Accept an invented explicit resume receipt; no prompt, dispatch or API call.

    The caller must already have corroborated the original interruption and
    new execute_id from the same app and principal. This is not a UI endpoint.
    """
    if (type(old) is not Original or type(new) is not Original or not _opaque(interruption_id)
            or old.fields()[:-1] != new.fields()[:-1] or old.execute_id == new.execute_id
            or type(new.execute_id) is not str or not EXECUTION_ID.fullmatch(new.execute_id)):
        return False
    token = sha256(interruption_id.encode()).hexdigest()
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            q, step, view = _state(ledger)
            if (q[1:8] != old.fields() or step[0] != old.execute_id
                    or view[1] != "waiting" or step[2] != token):
                return False
            n, generation = max(q[9], view[0]) + 1, step[1] + 1
            if not _counter(n) or not _counter(generation):
                return False
            if ledger.db.execute("SELECT 1 FROM qianfan_slices WHERE task=? AND execute_id=?",
                                 (TASK, new.execute_id)).fetchone():
                return False
            ledger.db.execute("INSERT INTO qianfan_slices VALUES (?,?,?,?,?)",
                              (TASK, generation, new.execute_id, old.execute_id, token))
            project(ledger, GRANT, n, "running")
            ledger.db.execute("UPDATE steps SET run_key=?,generation=?,hold=NULL WHERE task=?",
                              (new.execute_id, generation, TASK))
            ledger.db.execute("""UPDATE qianfan_reads SET execute_id=?,generation=?,issued=?,
                              consumed=1,last_status='running',last_hold=NULL WHERE task=?""",
                              (new.execute_id, generation, n, TASK))
            return True
