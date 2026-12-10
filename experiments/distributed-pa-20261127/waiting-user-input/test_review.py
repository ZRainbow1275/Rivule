from concurrent.futures import ThreadPoolExecutor
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest

from review import ReviewLedger

T = "1" * 32
G = "2" * 32
H = "3" * 32
A = "4" * 32
B = "5" * 32
X = "6" * 64
Y = "7" * 64


class Check(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = self.directory.name + "/synthetic.sqlite"
        self.ledger = self.open()
        self.epoch = self.ledger.sync(T, G, "verified", X, source_seq=10)

    def open(self):
        ledger = ReviewLedger(self.path)
        self.addCleanup(ledger.close)
        return ledger

    def rows(self):
        return self.ledger.db.execute("SELECT COUNT(*) FROM decisions").fetchone()[0]

    def test_lost_response_and_cold_retry(self):
        self.assertEqual(self.ledger.decide(T, G, self.epoch, A, "accepted"), "recorded")
        other = self.open()
        self.assertEqual(other.decide(T, G, self.epoch, A, "accepted"), "recorded")
        self.assertEqual(other.view(T, G)["review"], "accepted")
        self.assertEqual(self.rows(), 1)

    def test_same_operation_opposite_decision(self):
        self.ledger.decide(T, G, self.epoch, A, "accepted")
        self.assertEqual(self.ledger.decide(T, G, self.epoch, A, "returned"), "operation-conflict")
        self.assertEqual(self.rows(), 1)

    def test_two_devices_race_opposite_decisions(self):
        gate = Barrier(2)
        def write(operation, decision):
            ledger = ReviewLedger(self.path)
            try:
                gate.wait(timeout=5)
                return ledger.decide(T, G, self.epoch, operation, decision), decision
            finally:
                ledger.close()
        with ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(write, A, "accepted")
            second = executor.submit(write, B, "returned")
            results = [first.result(), second.result()]
        self.assertEqual(sorted(status for status, _ in results), ["already-decided", "recorded"])
        actual = next(decision for status, decision in results if status == "recorded")
        self.assertEqual(self.open().view(T, G)["review"], actual)
        self.assertEqual(self.rows(), 1)

    def test_same_path_new_artifact_ignores_old_review(self):
        self.ledger.decide(T, G, self.epoch, A, "accepted")
        other = self.open()
        newer = other.sync(T, G, "verified", Y, source_seq=20)
        self.assertEqual(self.ledger.view(T, G), {"review": "pending", "epoch": newer})
        self.assertEqual(self.ledger.decide(T, G, self.epoch, A, "accepted"), "refresh")
        self.assertEqual(self.ledger.decide(T, G, newer, A, "accepted"), "operation-conflict")
        self.assertEqual(self.ledger.decide(T, G, newer, B, "returned"), "recorded")
        self.assertEqual(self.rows(), 2)

    def test_conflict_then_same_artifact_needs_new_decision(self):
        self.ledger.decide(T, G, self.epoch, A, "accepted")
        other = self.open()
        other.sync(T, G, "conflict", source_seq=20)
        self.assertEqual(self.ledger.view(T, G), {"review": "evidence-pending"})
        epoch = other.sync(T, G, "verified", X, source_seq=30)
        self.assertGreater(epoch, self.epoch)
        self.assertEqual(self.ledger.view(T, G), {"review": "pending", "epoch": epoch})
        self.assertEqual(self.ledger.decide(T, G, self.epoch, A, "accepted"), "refresh")

    def test_idempotent_observation_preserves_review(self):
        self.ledger.decide(T, G, self.epoch, A, "accepted")
        self.assertEqual(self.open().sync(T, G, "verified", X, source_seq=20), self.epoch)
        self.assertEqual(self.ledger.view(T, G)["review"], "accepted")

    def test_reauthorization_does_not_reveal_old_decision(self):
        self.ledger.decide(T, G, self.epoch, A, "accepted")
        other = self.open()
        other.sync(T, G, "revoked", source_seq=20)
        self.assertEqual(self.ledger.view(T, G), {"review": "unavailable"})
        self.assertEqual(self.ledger.decide(T, G, self.epoch, A, "accepted"), "unavailable")
        epoch = other.sync(T, H, "verified", X, source_seq=30)
        self.assertEqual(self.ledger.view(T, G), {"review": "unavailable"})
        self.assertEqual(self.ledger.view(T, H), {"review": "pending", "epoch": epoch})
        self.assertEqual(other.decide(T, H, epoch, A, "returned"), "recorded")
        self.assertEqual(other.view(T, H)["review"], "returned")

    def test_wrong_task_or_grant_is_not_disclosed(self):
        self.assertEqual(self.ledger.decide(T, H, self.epoch, A, "accepted"), "unavailable")
        self.assertEqual(self.ledger.decide(H, G, self.epoch, A, "accepted"), "unavailable")
        self.assertEqual(self.rows(), 0)

    def test_late_observation_cannot_restore_revoked_evidence(self):
        self.ledger.decide(T, G, self.epoch, A, "accepted")
        self.ledger.sync(T, G, "revoked", source_seq=30)
        other = self.open()
        self.assertIsNone(other.sync(T, G, "verified", X, source_seq=20))
        self.assertEqual(other.view(T, G), {"review": "unavailable"})
        self.assertEqual(self.rows(), 1)

    def test_source_sequence_collision_does_not_replace_current_evidence(self):
        self.ledger.decide(T, G, self.epoch, A, "accepted")
        with self.assertRaises(ValueError):
            self.open().sync(T, H, "verified", Y, source_seq=10)
        self.assertEqual(self.ledger.view(T, G)["review"], "accepted")
        self.assertEqual(self.ledger.view(T, H), {"review": "unavailable"})

    def test_write_failure_rolls_back(self):
        self.ledger.db.executescript("""
          CREATE TRIGGER fail_review BEFORE INSERT ON decisions
          BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.ledger.decide(T, G, self.epoch, A, "accepted")
        other = self.open()
        self.assertEqual(other.view(T, G)["review"], "pending")
        self.assertEqual(self.rows(), 0)
        other.db.execute("DROP TRIGGER fail_review")
        self.assertEqual(other.decide(T, G, self.epoch, A, "accepted"), "recorded")


if __name__ == "__main__":
    unittest.main()
