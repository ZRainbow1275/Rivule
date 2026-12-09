"""Synthetic Rivule fixture: durable review only; no provider or delivery calls."""
from contextlib import contextmanager
import re
import sqlite3

OPAQUE = re.compile(r"[0-9a-f]{32}")
DIGEST = re.compile(r"[0-9a-f]{64}")


class ReviewLedger:
    def __init__(self, path):
        self.db = sqlite3.connect(path, isolation_level=None, timeout=10)
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS evidence(
          task TEXT PRIMARY KEY, grant_key TEXT NOT NULL, epoch INTEGER NOT NULL,
          phase TEXT NOT NULL, fingerprint TEXT, source_seq INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS decisions(
          task TEXT NOT NULL, grant_key TEXT NOT NULL, epoch INTEGER NOT NULL, operation TEXT NOT NULL,
          decision TEXT NOT NULL CHECK(decision IN ('accepted','returned')),
          PRIMARY KEY(task, epoch), UNIQUE(task, grant_key, operation)
        );
        """)

    def close(self):
        self.db.close()

    @contextmanager
    def transaction(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise

    def _evidence(self, task):
        return self.db.execute(
            "SELECT grant_key,epoch,phase,fingerprint,source_seq FROM evidence WHERE task=?", (task,)
        ).fetchone()

    @staticmethod
    def ids(*values):
        if not all(isinstance(v, str) and OPAQUE.fullmatch(v) for v in values):
            raise ValueError("expected synthetic opaque IDs")

    def sync(self, task, grant, phase, fingerprint=None, *, source_seq):
        """Only a trusted server projection calls this. Never bind IDs from UI or provider text."""
        self.ids(task, grant)
        if type(source_seq) is not int or not 0 < source_seq <= 2**63 - 1:
            raise ValueError("invalid authoritative sequence")
        if phase not in ("verified", "pending", "conflict", "revoked"):
            raise ValueError("unknown evidence phase")
        if phase == "verified":
            if not isinstance(fingerprint, str) or not DIGEST.fullmatch(fingerprint):
                raise ValueError("verified evidence requires identity")
        elif fingerprint is not None:
            raise ValueError("only verified evidence carries an identity")
        with self.transaction():
            previous = self._evidence(task)
            if previous:
                same = (previous[0], *previous[2:4]) == (grant, phase, fingerprint)
                if source_seq < previous[4]:
                    return None
                if source_seq == previous[4]:
                    if not same:
                        raise ValueError("conflicting trusted data at same sequence")
                    return previous[1]
                if same:
                    self.db.execute("UPDATE evidence SET source_seq=? WHERE task=?",
                                    (source_seq, task))
                    return previous[1]
            epoch = previous[1] + 1 if previous else 1
            self.db.execute("""
              INSERT INTO evidence VALUES (?,?,?,?,?,?)
              ON CONFLICT(task) DO UPDATE SET grant_key=excluded.grant_key,
                epoch=excluded.epoch,phase=excluded.phase,fingerprint=excluded.fingerprint,
                source_seq=excluded.source_seq
            """, (task, grant, epoch, phase, fingerprint, source_seq))
            return epoch

    def view(self, task, grant):
        self.ids(task, grant)
        row = self.db.execute("""
          SELECT e.epoch,e.phase,d.decision
          FROM evidence e LEFT JOIN decisions d ON d.task=e.task AND d.epoch=e.epoch
          WHERE e.task=? AND e.grant_key=? AND e.phase!='revoked'
        """, (task, grant)).fetchone()
        if not row:
            return {"review": "unavailable"}
        epoch, phase, decision = row
        if phase != "verified":
            return {"review": "evidence-pending"}
        return {"review": decision or "pending", "epoch": epoch}

    def decide(self, task, grant, epoch, operation, decision):
        """grant comes from the authenticated server session, not UI or supplied identity."""
        self.ids(task, grant, operation)
        if type(epoch) is not int or epoch < 1 or decision not in ("accepted", "returned"):
            raise ValueError("invalid decision")
        with self.transaction():
            current = self._evidence(task)
            if not current or current[0] != grant or current[2] == "revoked":
                return "unavailable"
            if current[1] != epoch or current[2] != "verified":
                return "refresh"
            prior = self.db.execute("""
              SELECT epoch,decision FROM decisions WHERE task=? AND grant_key=? AND operation=?
            """, (task, grant, operation)).fetchone()
            if prior:
                return "recorded" if prior == (epoch, decision) else "operation-conflict"
            if self.db.execute("SELECT 1 FROM decisions WHERE task=? AND epoch=?",
                               (task, epoch)).fetchone():
                return "already-decided"
            self.db.execute("INSERT INTO decisions VALUES (?,?,?,?,?)",
                            (task, grant, epoch, operation, decision))
            return "recorded"
