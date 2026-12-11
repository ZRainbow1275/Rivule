from copy import deepcopy
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
import json
import test_board
from board import build_app, GRANT, TASK, open_db
from qianfan_readback import Original, Ticket, SOURCE, classify, install, issue, receive, record_external_resume
from source import observe, SCOPE
from waiting import note_fixture_resume

WAIT = json.loads(Path(__file__).with_name("qianfan_fixture.json").read_text("utf-8"))
INTERRUPT = WAIT["content"][0]["text"]["event"][1]["text"]["id"]
HOLD = sha256(INTERRUPT.encode()).hexdigest()
DONE = deepcopy(WAIT)
DONE["content"][0]["text"]["event"].pop()
DONE["content"][0]["text"]["node_results"][1]["node_status"] = "success"
RUN = deepcopy(DONE)
RUN["is_completion"] = False
RUN["content"][0]["event"]["status"] = "running"
ORIGIN = Original(SOURCE, "synthetic-tenant", "qianfan-sample", "synthetic-app",
                  "synthetic-principal", "grant-01", "c0000000-0000-4000-8000-000000000001")
NEXT = replace(ORIGIN, execute_id="c0000000-0000-4000-8000-000000000002")


class OfficialEnvelope(TestCase):
    def test_real_nesting_disagrees_with_legacy_fixture_shape(self):
        self.assertEqual(classify(WAIT), ("waiting", HOLD))
        legacy = deepcopy(WAIT)
        legacy["event"] = legacy["content"][0].pop("event")
        self.assertIsNone(classify(legacy))

    def test_string_and_boolean_with_strict_values(self):
        self.assertEqual(classify(dict(WAIT, is_completion="true")), ("waiting", HOLD))
        self.assertEqual(classify(dict(RUN, is_completion="false")), ("running", None))
        for value in (None, 0, 1, "True", "FALSE", "1", " false", [], {}):
            with self.subTest(flag=value):
                self.assertIsNone(classify(dict(WAIT, is_completion=value)))

    def test_messages_do_not_decide(self):
        case = deepcopy(WAIT)
        case["content"][0]["text"]["event"][0]["text"]["info"] = "另一种文字"
        self.assertEqual(classify(case), ("waiting", HOLD))
        self.assertEqual(classify(DONE), ("ended", None))  # still contains the city prompt
        case["content"][0]["text"]["event"].pop()
        self.assertIsNone(classify(case))  # still has the active collecting node
        case = deepcopy(WAIT)
        case["content"][0]["text"]["event"].pop(0)
        self.assertEqual(classify(case), ("waiting", HOLD))

    def test_interrupt_requires_current_typed_node(self):
        for field, value in (("node_name", "other"), ("node_template_id", "retrieval"),
                             ("node_status", "success")):
            with self.subTest(field=field):
                case = deepcopy(WAIT)
                case["content"][0]["text"]["node_results"][1][field] = value
                self.assertIsNone(classify(case))
        for change in ({"type": "fallback"}, {"type":"chat", "id":" "},
                       {"type":"chat", "id":7}, {"type":"chat", "id":"\ud800"}):
            case = deepcopy(WAIT)
            case["content"][0]["text"]["event"][1]["text"] = change
            self.assertIsNone(classify(case))

    def test_exact_duplicate_collapses_conflicting_holds_do_not(self):
        case = deepcopy(WAIT)
        events = case["content"][0]["text"]["event"]
        events.append(deepcopy(events[1]))
        self.assertEqual(classify(case), ("waiting", HOLD))
        events[-1]["text"]["id"] = "different-marker"
        self.assertIsNone(classify(case))

    def test_errors_and_unknown_signal_stay_unverified(self):
        for field, value in (("error_code", "AUTH"), ("error_code_int", 72),
                             ("error_code_int", False), ("error_message", "error"),
                             ("status", "failed")):
            case = deepcopy(WAIT)
            case["content"][0]["event"][field] = value
            self.assertIsNone(classify(case))
        case = deepcopy(DONE)
        case["content"][0]["text"]["event"][0]["type"] = "future_event"
        self.assertIsNone(classify(case))
        self.assertIsNone(classify(dict(WAIT, code=403)))

    def test_bad_rows_or_ambiguous_terminal(self):
        for content in ([], [{}, {}], [1], "asynchronize"):
            self.assertIsNone(classify(dict(WAIT, content=content)))
        done = deepcopy(DONE)
        done["content"][0]["event"]["status"] = "running"
        self.assertIsNone(classify(done))
        run = deepcopy(RUN)
        run["content"][0]["event"]["status"] = "done"
        self.assertIsNone(classify(run))


class OriginalBoard(TestCase):
    req = test_board.BoardTest.req

    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.db = Path(d.name) / "test.sqlite"
        install(self.db, ORIGIN)
        self.app = build_app(self.db, bridge=True)

    def test_original_card_two_devices_after_cold_open(self):
        token = issue(self.db, ORIGIN)
        self.assertEqual(receive(self.db, token, ORIGIN, WAIT), "waiting")
        stored = self.db.read_bytes()
        for device in ("/a", "/b", "/a"):
            self.app = build_app(self.db, bridge=True)
            _, page = self.req(device)
            self.assertIn("等待你补充", page)
            self.assertIn("未外送", page)
            self.assertNotIn("执行已结束", page)
            self.assertNotIn("待人工验收", page)
            self.assertNotIn("请补城市", page)
            self.assertNotIn(INTERRUPT, page)
            self.assertNotIn(ORIGIN.execute_id, page)
        self.assertEqual(self.db.read_bytes(), stored)

    def test_replay_and_conflict_are_write_neutral(self):
        token = issue(self.db, ORIGIN)
        self.assertEqual(receive(self.db, token, ORIGIN, WAIT), "waiting")
        saved = self.db.read_bytes()
        self.assertEqual(receive(self.db, token, ORIGIN, WAIT), "unchanged")
        self.assertEqual(receive(self.db, token, ORIGIN, DONE), "conflicting-read")
        self.assertEqual(self.db.read_bytes(), saved)

    def test_issue_order_wins_even_if_later_read_failed(self):
        old, current = issue(self.db, ORIGIN), issue(self.db, ORIGIN)
        saved = self.db.read_bytes()
        self.assertEqual(receive(self.db, current, ORIGIN, {"code": 403}), "unverified")
        self.assertEqual(receive(self.db, old, ORIGIN, DONE), "old-read")
        self.assertEqual(self.db.read_bytes(), saved)
        self.assertEqual(receive(self.db, current, ORIGIN, WAIT), "waiting")

    def test_new_read_cannot_silently_clear_known_hold(self):
        self.assertEqual(receive(self.db, issue(self.db, ORIGIN), ORIGIN, WAIT), "waiting")
        for readback in (DONE, RUN, {"code": 403}):
            current = issue(self.db, ORIGIN)
            after_issue = self.db.read_bytes()
            self.assertIn(receive(self.db, current, ORIGIN, readback), ("unverified", "needs-original-resume"))
            self.assertEqual(self.db.read_bytes(), after_issue)
        self.assertIn("等待你补充", self.req("/b")[1])

    def test_new_valid_terminal_updates_execution_without_artifact(self):
        self.assertEqual(receive(self.db, issue(self.db, ORIGIN), ORIGIN, DONE), "ended")
        page = self.req("/a")[1]
        self.assertIn("执行已结束", page)
        self.assertIn("待核对新产物", page)
        self.assertNotIn("待人工验收", page)
        saved = self.db.read_bytes()
        self.req("/a", "POST", {"decision":"accepted"})
        self.assertEqual(self.db.read_bytes(), saved)

    def test_existing_verified_artifact_review_remains_independent(self):
        self.assertEqual(receive(self.db, issue(self.db, ORIGIN), ORIGIN, DONE), "ended")
        artifact = b"synthetic independent artifact"
        digest = sha256(artifact).hexdigest()
        observe(self.db, SCOPE, GRANT, 5, "ended", digest, artifact)
        with open_db(self.db) as ledger:
            epoch = ledger.view(TASK, GRANT)["epoch"]
            self.assertEqual(ledger.decide(TASK, GRANT, epoch, "a"*32, "accepted"), "recorded")
        token = issue(self.db, ORIGIN)
        saved = self.db.read_bytes()
        self.assertEqual(receive(self.db, token, ORIGIN, DONE), "unchanged")
        self.assertEqual(receive(self.db, token, ORIGIN, WAIT), "conflicting-read")
        self.assertIn("已通过", self.req("/b")[1])
        self.assertEqual(self.db.read_bytes(), saved)

    def test_identifiers_never_inferred_from_body(self):
        token = issue(self.db, ORIGIN)
        for field in ("conversation_id", "message_id", "trace_id", "user_id"):
            fake = replace(ORIGIN, execute_id=WAIT[field])
            self.assertIsNone(issue(self.db, fake))
            self.assertEqual(receive(self.db, token, fake, WAIT), "wrong-original")
        self.assertEqual(receive(self.db, token, ORIGIN, dict(WAIT, execute_id="not-current")), "wrong-original")
        self.assertEqual(receive(self.db, token, ORIGIN, WAIT), "waiting")

    def test_wrong_scope_even_with_a_locally_shaped_ticket(self):
        token = issue(self.db, ORIGIN)
        for field in ("source", "tenant", "workspace", "app", "principal", "grant_epoch", "execute_id"):
            stranger = replace(ORIGIN, **{field: "different"})
            self.assertIsNone(issue(self.db, stranger))
            self.assertEqual(receive(self.db, replace(token,origin=stranger), stranger, WAIT), "wrong-original")

    def test_revoked_grant_hides_wait_and_rejects_late_read(self):
        self.assertEqual(receive(self.db, issue(self.db, ORIGIN), ORIGIN, WAIT), "waiting")
        token = issue(self.db, ORIGIN)
        observe(self.db, SCOPE, GRANT, token.sequence+1, "revoked")
        self.assertIsNone(issue(self.db, ORIGIN))
        self.assertEqual(receive(self.db, token, ORIGIN, DONE), "revoked")
        self.assertNotIn("等待你补充", self.req("/a")[1])
        self.assertFalse(record_external_resume(self.db, ORIGIN, NEXT, INTERRUPT))

    def test_bool_or_invalid_local_stamp_rejected(self):
        for generation, sequence in ((False, 2), (0, True), (0, -1), (0, 2**63), (0, "2")):
            self.assertEqual(receive(self.db, Ticket(ORIGIN, generation, sequence), ORIGIN, WAIT), "wrong-original")

    def test_only_confirmed_explicit_resume_rebinds_readback(self):
        self.assertEqual(receive(self.db, issue(self.db, ORIGIN), ORIGIN, WAIT), "waiting")
        delayed = issue(self.db, ORIGIN)
        self.assertFalse(record_external_resume(self.db, ORIGIN, NEXT, "wrong-marker"))
        self.assertFalse(record_external_resume(self.db, ORIGIN, replace(NEXT, workspace="other"), INTERRUPT))
        self.assertFalse(record_external_resume(self.db, ORIGIN, ORIGIN, INTERRUPT))
        self.assertIsNone(issue(self.db, NEXT))
        self.assertTrue(record_external_resume(self.db, ORIGIN, NEXT, INTERRUPT))
        self.assertFalse(record_external_resume(self.db, ORIGIN, NEXT, INTERRUPT))
        self.assertEqual(receive(self.db, delayed, ORIGIN, DONE), "wrong-original")
        self.assertIsNone(issue(self.db, ORIGIN))
        self.assertEqual(receive(self.db, issue(self.db, NEXT), NEXT, DONE), "ended")
        self.assertIn("执行已结束", self.req("/b")[1])
        self.assertNotIn("待人工验收", self.req("/b")[1])

    def test_other_local_generation_does_not_reuse_ticket(self):
        self.assertEqual(receive(self.db, issue(self.db, ORIGIN), ORIGIN, WAIT), "waiting")
        token = issue(self.db, ORIGIN)
        self.assertTrue(note_fixture_resume(self.db, GRANT, 0, HOLD, "a"*32, token.sequence+1))
        self.assertEqual(receive(self.db, token, ORIGIN, DONE), "wrong-original")
        self.assertIsNone(issue(self.db, ORIGIN))

    def test_resume_chain_keeps_original_id_and_never_reuses_old_slice(self):
        self.assertEqual(receive(self.db, issue(self.db, ORIGIN), ORIGIN, WAIT), "waiting")
        self.assertTrue(record_external_resume(self.db, ORIGIN, NEXT, INTERRUPT))
        self.assertEqual(receive(self.db, issue(self.db, NEXT), NEXT, WAIT), "waiting")
        saved = self.db.read_bytes()
        self.assertFalse(record_external_resume(self.db, NEXT, ORIGIN, INTERRUPT))
        self.assertEqual(self.db.read_bytes(), saved)
        with open_db(self.db) as ledger:
            self.assertEqual(ledger.db.execute("""SELECT generation,execute_id,predecessor
                FROM qianfan_slices ORDER BY generation""").fetchall(),
                [(0, ORIGIN.execute_id, None), (1, NEXT.execute_id, ORIGIN.execute_id)])

    def test_simultaneous_duplicate_has_one_projection(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        ready = Barrier(2)
        token = issue(self.db, ORIGIN)
        def same(_):
            ready.wait(3)
            return receive(self.db, token, ORIGIN, WAIT)
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(list(pool.map(same, (0, 1))), ["waiting", "unchanged"])
        with open_db(self.db) as ledger:
            self.assertEqual(ledger.db.execute("SELECT count(*) FROM qianfan_slices").fetchone()[0], 1)
            self.assertEqual(ledger.db.execute("SELECT count(*) FROM decisions").fetchone()[0], 0)
