from pathlib import Path
from copy import deepcopy
from hashlib import sha256
from tempfile import TemporaryDirectory
from unittest import TestCase
import json
import sqlite3
import test_board
from board import TASK, GRANT, build_app, open_db
from source import SCOPE, observe
from waiting import SAMPLE_WORKFLOW, classify, note_fixture_resume, read, setup

DOC = json.loads(Path(__file__).with_name("fixture.json").read_text("utf-8"))
END = deepcopy(DOC)
END["content"][0]["text"]["event"] = []
END["content"][0]["text"]["node_results"][1]["node_status"] = "success"
RUNNING = deepcopy(END)
RUNNING.update(is_completion="false", event={"status": "running"})
TRACE = (SAMPLE_WORKFLOW, *SCOPE)
R0, R1 = "1" * 32, "2" * 32
ART = b"synthetic-only-output"
DIGEST = sha256(ART).hexdigest()
HOLD = classify(DOC)[1]


class Waiting(TestCase):
    req = test_board.BoardTest.req

    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.db = Path(d.name) / "offline.sqlite"
        setup(self.db, R0)
        self.app = build_app(self.db, bridge=True)

    def send(self, seq, input_=DOC, *, step=0, run=R0, scope=TRACE, expected=None, raw=None):
        return read(self.db, scope, GRANT, step, run, seq, input_, expected=expected, raw=raw)

    def test_official_counterexample_must_wait(self):
        self.assertEqual(classify(DOC), ("waiting", HOLD))
        self.assertEqual(classify(RUNNING), ("running", None))
        for ambiguous in ("False", "", "0", 0, 1, None, [], {}):
            patch = dict(END, is_completion=ambiguous)
            self.assertIsNone(classify(patch))
        for not_terminal in (dict(END, event={"status":"running"}), dict(DOC, content=[])):
            self.assertIsNone(classify(not_terminal))

    def test_wait_refresh_does_not_approve_start_or_send(self):
        self.assertEqual(self.send(2, expected=DIGEST, raw=ART), "waiting")
        baseline = self.db.read_bytes()
        first = self.req("/a")[1]
        for _ in range(3):
            page = self.req("/b")[1]
            self.assertIn("等待你补充", page)
            self.assertIn("待补充后继续", page)
            self.assertIn("未外送", page)
            self.assertNotIn("执行已结束", page)
            self.assertNotIn("版本 ", page)
            self.assertNotIn("请补充要查天气的城市", page)
        self.assertEqual(self.db.read_bytes(), baseline)
        self.assertIn("等待后续结果", first)
        self.assertEqual(self.send(2), "unchanged")
        self.assertEqual(self.send(3), "waiting")
        with open_db(self.db) as ledger:
            self.assertEqual(ledger.db.execute("SELECT count(*) FROM steps").fetchone()[0], 1)
            self.assertEqual(ledger.db.execute("SELECT count(*) FROM decisions").fetchone()[0], 0)
        self.assertNotIn(ART, self.db.read_bytes())

    def test_cold_resume_needs_local_receipt_and_same_scope(self):
        self.send(2)
        self.assertFalse(note_fixture_resume(self.db, GRANT, 0, "bad", R1, 3))
        self.assertEqual(self.send(9, END, expected=DIGEST, raw=ART), "needs-explicit-resume")
        self.assertEqual(self.send(9, scope=("another-example", *SCOPE)), "wrong-original")
        self.assertIn("等待你补充", self.req("/a")[1])
        self.assertTrue(note_fixture_resume(self.db, GRANT, 0, HOLD, R1, 3))
        self.assertFalse(note_fixture_resume(self.db, GRANT, 0, HOLD, R1, 4))
        self.app = build_app(self.db, bridge=True)
        self.assertEqual(self.send(999), "old-step")
        self.assertEqual(self.send(999, run=R1), "old-step")
        self.assertIn("执行中", self.req("/a")[1])
        self.assertEqual(self.send(4, END, step=1, run=R1, expected=DIGEST), "pending")
        self.assertIn("待核对新产物", self.req("/a")[1])
        self.assertEqual(self.send(5, END, step=1, run=R1, expected=DIGEST, raw=ART), "verified")
        page = self.req("/a")[1]
        self.assertIn("待人工验收", page)
        self.assertIn("未外送", page)

    def test_atomic_resume_rollback(self):
        self.send(2)
        with open_db(self.db) as ledger:
            ledger.db.execute("""CREATE TRIGGER no_write BEFORE UPDATE ON steps
              WHEN NEW.generation=1 BEGIN SELECT RAISE(ABORT, 'test edit failed'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            note_fixture_resume(self.db, GRANT, 0, HOLD, R1, 3)
        self.assertIn("等待你补充", self.req("/a")[1])
        self.assertEqual(self.send(3, step=1, run=R1), "old-step")

    def test_revocation_hides_prompt_and_blocks_resume(self):
        self.send(2)
        self.assertEqual(observe(self.db, SCOPE, GRANT, 3, "revoked"), "revoked")
        self.assertFalse(note_fixture_resume(self.db, GRANT, 0, HOLD, R1, 4))
        self.assertEqual(self.send(4), "stale")
        page = self.req("/a")[1]
        self.assertIn("当前不可用", page)
        self.assertNotIn("等待你补充", page)
        self.assertNotIn("R-104", page)

    def test_reusing_same_provider_id_still_requires_new_local_generation(self):
        self.send(2)
        self.assertTrue(note_fixture_resume(self.db, GRANT, 0, HOLD, R0, 3))
        self.assertEqual(self.send(100), "old-step")
        self.assertEqual(self.send(4, END, step=1, expected=DIGEST, raw=ART), "verified")

    def test_contradictory_interrupt_after_final_is_not_a_new_prompt(self):
        self.assertEqual(self.send(2, END, expected=DIGEST, raw=ART), "verified")
        self.assertEqual(self.send(3), "quarantined")
        page = self.req("/a")[1]
        self.assertNotIn("等待你补充", page)
        self.assertIn("来源状态待核对", page)
        self.assertIn("原单证据有冲突", page)
        self.assertFalse(note_fixture_resume(self.db, GRANT, 0, HOLD, R0, 4))
