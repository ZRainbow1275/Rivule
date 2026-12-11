import concurrent.futures as futures
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import subprocess
import sys

from doubao_lane import bind, board, init, prepare, reconcile

A = ("doubao-plugin-remote", "fake-app", "fixture-cn", "fake-owner", "fake-original", "fake-template")
B = (*A[:3], "second-owner", "other-case", A[5])


class Contract(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.p = Path(self.tmp.name) / "offline.db"
        init(self.p)
        self.assertTrue(bind(self.p, "a", A, "fake-remote-1"))
        self.assertTrue(bind(self.p, "b", B, "fake-remote-2"))

    def read(self):
        return board(self.p, "a", A)

    def send(self, percent):
        return prepare(self.p, "a", A, "update", detail=percent)

    def ack(self, r, outcome="ack-with-next"):
        return reconcile(self.p, "a", A, r, outcome)

    def test_same_business_receipt_is_not_second_task(self):
        self.assertFalse(bind(self.p, "c", A, "fake-remote-1"))
        self.assertFalse(bind(self.p, "c", (*A[:5], "other-template"), "fake-remote-3"))
        self.assertIsNone(board(self.p, "c", A))

    def test_xiaodou_separate(self):
        c = ("xiaodou", *A[1:])
        self.assertFalse(bind(self.p, "c", c, "fake-remote-1"))
        self.assertIsNone(board(self.p, "a", c))

    def test_each_scope_coordinate_checked(self):
        for i in range(len(A)):
            c = (*A[:i], "other", *A[i+1:])
            self.assertIsNone(board(self.p, "a", c))
            self.assertIsNone(prepare(self.p, "a", c, "update", detail=5))

    def test_single_ticket_across_connections(self):
        with futures.ThreadPoolExecutor(max_workers=8) as ex:
            picked = [p for p in ex.map(self.send, [20]*12) if p is not None]
        self.assertEqual(len(picked), 1)
        self.assertEqual(self.read()["progress"], 0)
        self.assertTrue(self.ack(picked[0]))
        self.assertEqual(self.read()["progress"], 20)

    def test_ack_cannot_cross_source(self):
        t = self.send(20)
        self.assertFalse(reconcile(self.p, "a", B, t, "ack-with-next"))
        self.assertEqual(self.read()["progress"], 0)

    def test_process_boundary_does_not_create_second_intent(self):
        t = self.send(20)
        self.assertIsNone(self.send(20))
        self.assertEqual(self.read()["sync"], "待同步回执")
        self.assertTrue(self.ack(t, "lost"))
        self.assertEqual(self.read()["sync"], "同步结果待人工核对")
        self.assertIsNone(self.send(20))
        self.assertFalse(self.ack(t))
        self.assertIsNotNone(prepare(self.p, "b", B, "update", detail=20))

    def test_missing_rotation_does_not_treat_ack_as_confirmed(self):
        t = self.send(40)
        self.assertTrue(self.ack(t, "success-missing-next"))
        self.assertEqual(self.read()["progress"], 0)
        self.assertIn("人工核对", self.read()["sync"])

    def test_stale_receipt_does_not_override_new_update(self):
        t = self.send(30)
        self.assertTrue(self.ack(t))
        t2 = self.send(80)
        self.assertFalse(self.ack(t))
        self.assertTrue(self.ack(t2))
        self.assertEqual(self.read()["progress"], 80)
        self.assertIsNone(self.send(79))

    def test_proven_unsent_can_retry_without_reusing_local_ticket(self):
        t = self.send(12)
        self.assertTrue(self.ack(t, "not-sent"))
        t2 = self.send(12)
        self.assertNotEqual(t, t2)
        self.assertFalse(self.ack(t))
        self.assertTrue(self.ack(t2))

    def test_invalid_percentage_not_reserved(self):
        for n in (-1, 101, 100.0, True, "100"):
            self.assertIsNone(self.send(n))

    def test_process_restart_reads_existing_pending(self):
        proc = subprocess.run([sys.executable, "-c",
            "from test_doubao_lane import A,prepare; from sys import argv; "
            "print(prepare(argv[1], 'a', A, 'update', detail=53))", str(self.p)],
            check=True, capture_output=True, text=True)
        self.assertEqual(proc.stdout.strip(), "(1, 0, 'update')")
        self.assertIsNone(self.send(53))
        self.assertTrue(self.ack((1, 0, "update")))
        self.assertEqual(self.read()["progress"], 53)

    def test_100_does_not_complete(self):
        self.assertTrue(self.ack(self.send(100)))
        self.assertEqual(self.read()["sync"], "已同步进度")
        self.assertIsNone(prepare(self.p, "a", A, "complete"))

    def test_completion_is_standalone_and_acceptance_is_separate(self):
        self.assertIsNone(prepare(self.p, "a", A, "complete", detail=100, fact=True))
        t = prepare(self.p, "a", A, "complete", fact=True)
        self.assertTrue(self.ack(t, "ack-terminal"))
        self.assertEqual(self.read()["sync"], "插件终态已确认")
        self.assertEqual(self.read()["human_acceptance"], "未作出")
        self.assertEqual(self.read()["product_visible"], "未实测")
        self.assertIsNone(self.send(100))
        self.assertFalse(self.ack(t, "ack-terminal"))

    def test_unknown_terminal_keeps_human_acceptance_separate(self):
        t = prepare(self.p, "a", A, "complete", fact=True)
        self.assertTrue(self.ack(t, "lost"))
        self.assertEqual(self.read()["sync"], "同步结果待人工核对")
        self.assertIsNone(prepare(self.p, "a", A, "complete", fact=True))

    def test_public_projection_is_minimal(self):
        projection = str(self.read())
        self.assertNotIn("fake-", projection)
        self.assertNotIn("fixture-cn", projection)
        self.assertEqual(self.read()["original_lookup"], "不提供")
        self.assertEqual(set(self.read()), {"source", "sync", "progress", "original_lookup",
            "consumer_xiaodou", "product_visible", "human_acceptance"})


if __name__ == "__main__":
    unittest.main()
