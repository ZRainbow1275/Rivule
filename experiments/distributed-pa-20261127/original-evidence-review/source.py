"""Synthetic in-process bridge. None of these methods is a network endpoint."""
from hashlib import sha256
from hmac import compare_digest
from contextlib import contextmanager
from review import DIGEST
from board import TASK, GRANT, open_db

# Resolved on the server for the sole selected synthetic original.
SCOPE = ("pilot-bailian", "synthetic-workspace", "original-104")
MAX_BYTES = 65536


def init(ledger):
    ledger.db.execute("""CREATE TABLE IF NOT EXISTS originals(
        task TEXT PRIMARY KEY, seq INTEGER NOT NULL, status TEXT NOT NULL,
        expected TEXT, observed TEXT NOT NULL, input_stage TEXT NOT NULL
    )""")


@contextmanager
def tx_bridge(ledger):
    # The already-existing review ledger opens its own transaction. Nest it as
    # a savepoint so both projections commit, or both roll back, on this connection.
    standalone = ledger.transaction
    @contextmanager
    def nested():
        ledger.db.execute("SAVEPOINT rivule_review")
        try:
            yield
        except BaseException:
            ledger.db.execute("ROLLBACK TO rivule_review")
            ledger.db.execute("RELEASE rivule_review")
            raise
        else:
            ledger.db.execute("RELEASE rivule_review")
    with standalone():
        ledger.transaction = nested
        try:
            yield
        finally:
            del ledger.transaction


def observe(path, resolved_scope, grant, seq, run_status, expected=None, raw=None):
    """Consume one trusted adapter observation with a locally assigned sequence."""
    if resolved_scope != SCOPE or grant != GRANT:
        return "wrong-original"
    if type(seq) is not int or not 0 < seq <= 2**63 - 1:
        raise ValueError("expected local read sequence")
    if run_status not in ("running", "ended", "revoked"):
        raise ValueError("unknown source status")
    if expected is not None and (not isinstance(expected, str) or not DIGEST.fullmatch(expected)):
        raise ValueError("invalid digest")
    if raw is not None and (not isinstance(raw, bytes) or len(raw) > MAX_BYTES):
        raise ValueError("invalid synthetic artifact")
    # Early redirects, network failure, timeout and missing history are handled
    # by the caller without an observation; this is never a dispatch path.
    if run_status != "ended" and (expected is not None or raw is not None):
        raise ValueError("artifact receipt requires ended source")
    supplied = sha256(raw).hexdigest() if raw is not None else None
    stage = "pending"
    if run_status == "revoked":
        stage = "revoked"
    elif expected is not None and supplied is not None:
        stage = "verified" if compare_digest(expected, supplied) else "conflict"

    with open_db(path) as ledger:
        init(ledger)
        with tx_bridge(ledger):
            prev = ledger.db.execute(
                "SELECT seq,status,expected,observed,input_stage FROM originals WHERE task=?", (TASK,)
            ).fetchone()
            if prev and (seq < prev[0] or prev[1] == "revoked"):
                return "stale"
            if prev and seq == prev[0]:
                if (run_status, expected, stage) == (prev[1], prev[2], prev[4]):
                    return "unchanged"
                raise ValueError("contradictory observation for same sequence")
            if (prev and prev[1] == "ended" and prev[2] and run_status == "ended"
                    and expected is None and raw is None):
                return "incomplete"
            input_stage = stage
            # Contradictory final metadata needs a human on the original. Do not
            # clear this by passively rereading the previous digest or status.
            if prev and run_status != "revoked" and (
                prev[3] in ("conflict", "quarantined") or (
                    prev[1] == "ended" and (run_status != "ended" or
                       (prev[2] and expected and prev[2] != expected))
                )
            ):
                stage = "quarantined"
            # A metadata-only repeat of the same final receipt is not evidence
            # that the already-checked bytes have changed.
            if prev and prev[3] == "verified" and stage == "pending" and (
                run_status, expected
            ) == prev[1:3]:
                stage = "verified"
            phase = "conflict" if stage == "quarantined" else stage
            epoch = ledger.sync(TASK, grant, phase,
                                expected if phase == "verified" else None, source_seq=seq)
            if epoch is None:
                raise ValueError("source cannot supersede current review sequence")
            ledger.db.execute("""INSERT OR REPLACE INTO originals VALUES (?,?,?,?,?,?)""",
                              (TASK, seq, run_status, expected, stage, input_stage))
            return stage
