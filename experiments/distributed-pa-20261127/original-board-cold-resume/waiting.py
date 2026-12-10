"""Offline contract derived from a public readback example; no provider client."""
from hashlib import sha256
from uuid import UUID
from board import TASK, GRANT, open_db
from source import SCOPE, init, project, tx_bridge
from review import OPAQUE

SAMPLE_WORKFLOW = 'qianfan-example-only'


def classify(payload):
    """Collapse only recognized evidence; never trust truthiness or prose."""
    if not isinstance(payload, dict):
        return None
    flag = payload.get("is_completion")
    if flag is True or flag == "true":
        complete = True
    elif flag is False or flag == "false":
        complete = False
    else:
        return None
    content, event = payload.get("content"), payload.get("event")
    if not isinstance(event, dict) or not isinstance(content, list) or len(content) != 1:
        return None
    row = content[0]
    if not isinstance(row, dict) or row.get("type") != "asynchronize":
        return None
    inner = row.get("text")
    if not isinstance(inner, dict) or not isinstance(inner.get("event"), list) or not isinstance(inner.get("node_results"), list):
        return None
    if not all(isinstance(v, dict) for v in inner["event"] + inner["node_results"]):
        return None
    if (event.get("error_code") or event.get("error_code_int") not in (None, 0)
            or event.get("status") not in ("done", "running")):
        return None
    stops = [e for e in inner["event"] if e.get("type") == "interrupt"]
    nodes = [n.get("node_status") for n in inner["node_results"]]
    if stops:
        if len(stops) != 1 or not isinstance(stops[0].get("text"), dict):
            return None
        stop = stops[0]["text"].get("id")
        try:
            if not isinstance(stop, str) or str(UUID(stop)) != stop:
                return None
        except ValueError:
            return None
        return ("waiting", sha256(stop.encode()).hexdigest())
    if complete and event.get("status") == "done" and all(n == "success" for n in nodes) and nodes:
        return ("ended", None)
    if not complete and event.get("status") == "running":
        return ("running", None)
    # Inconsistent or absent evidence never opens an artifact review.
    return None


def setup(path, run):
    if not isinstance(run, str) or not OPAQUE.fullmatch(run):
        raise ValueError("expected a local synthetic receipt")
    with open_db(path) as ledger:
        init(ledger)
        ledger.db.execute("""CREATE TABLE IF NOT EXISTS steps(
            task TEXT PRIMARY KEY, run_key TEXT NOT NULL, generation INTEGER NOT NULL,
            hold TEXT
        )""")
        with tx_bridge(ledger):
            ledger.db.execute("INSERT INTO steps VALUES (?,?,0,NULL)", (TASK, run))
            project(ledger, GRANT, 1, "running")


def read(path, claimed_scope, grant, local_step, ref, seq, observation, *, expected=None, raw=None):
    """The transport is a fixture, with local monotonic readback tickets."""
    if claimed_scope != (SAMPLE_WORKFLOW, *SCOPE) or grant != GRANT:
        return "wrong-original"
    if type(seq) is not int or not 0 < seq <= 2**63-1 or type(local_step) is not int or local_step < 0:
        raise ValueError("invalid local read ticket")
    current = classify(observation)
    if current is None:
        return "unclear-readback"
    status, hold = current
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            step = ledger.db.execute("SELECT run_key,generation,hold FROM steps WHERE task=?", (TASK,)).fetchone()
            if not step or (ref, local_step) != step[:2]:
                return "old-step"
            known = ledger.db.execute("SELECT seq,status FROM originals WHERE task=?", (TASK,)).fetchone()
            if known[1] == "revoked":
                return "stale"
            if status == "waiting" and seq == known[0] and hold != step[2]:
                raise ValueError("same read cannot replace a pending prompt")
            if step[2] and (status != "waiting" or hold != step[2]):
                return "needs-explicit-resume"
            if status != "ended":
                expected = raw = None
            result = project(ledger, grant, seq, status, expected, raw)
            if status == "waiting" and result == "pending":
                ledger.db.execute("UPDATE steps SET hold=? WHERE task=?", (hold, TASK))
                return "waiting"
            return result


def note_fixture_resume(path, grant, local_step, observed_hold, new_ref, seq):
    """Record a mock explicit resume receipt, without dispatching anything."""
    if type(seq) is not int or not 0 < seq <= 2**63-1 or type(local_step) is not int or local_step < 0:
        return False
    if grant != GRANT or not isinstance(new_ref, str) or not OPAQUE.fullmatch(new_ref):
        return False
    with open_db(path) as ledger:
        with tx_bridge(ledger):
            current = ledger.db.execute("SELECT run_key,generation,hold FROM steps WHERE task=?", (TASK,)).fetchone()
            known = ledger.db.execute("SELECT seq,status FROM originals WHERE task=?", (TASK,)).fetchone()
            if (not current or not known or known[1] != "waiting" or not current[2]
                    or (local_step, observed_hold) != current[1:] or seq <= known[0]):
                return False
            # Only the fixture has an authoritative local generation.
            project(ledger, grant, seq, "running")
            ledger.db.execute("UPDATE steps SET run_key=?,generation=generation+1,hold=NULL WHERE task=?",
                              (new_ref, TASK))
            return True
