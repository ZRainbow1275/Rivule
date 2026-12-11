import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from io import BytesIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from wsgiref.simple_server import make_server, WSGIRequestHandler
from wsgiref.util import setup_testing_defaults
from threading import Barrier, Thread

import genspark_continuation as g


class Quiet(WSGIRequestHandler):
    def log_message(self, *_):
        pass


class ContinuationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "isolated.sqlite"
        g.setup(self.path)
        self.db = g.database(self.path)
        self.addCleanup(self.db.close)
        self.scope = "synthetic-profile-S"
        self.pair = g.Selection("synthetic-C", "synthetic-N")
        g.change_access(self.db, self.scope, self.pair.classic, "classic", 1, True)
        g.change_access(self.db, self.scope, self.pair.new, "new", 1, True)

    def link(self, **kwargs):
        params = dict(confirmed=True, history="possibly-trimmed", old_links=True)
        params.update(kwargs)
        return g.record_continuation(self.db, self.scope, self.pair, 1, 1, "lab-attestation", **params)

    def state(self, side, seq, state, epoch=1):
        session = getattr(self.pair, side)
        return g.observe(self.db, self.scope, session, side, epoch, seq, state)

    def view(self, scope=None, pair=None):
        return g.project(self.path, scope or self.scope, pair or self.pair)

    def asset(self, content=b"synthetic artifact", version=1):
        return g.register_new_asset(self.db, self.scope, self.pair.new, 1, version, content)

    def verify(self, content=b"synthetic artifact", version=1, decision="accepted"):
        return g.review_asset(self.db, self.scope, self.pair.new, 1, version,
                              hashlib.sha256(content).hexdigest(), decision)

    def request(self, route, method="GET", query=""):
        wsgi = g.app(self.path, self.scope, self.pair)
        env = {}
        setup_testing_defaults(env)
        env.update(PATH_INFO=route, REQUEST_METHOD=method, QUERY_STRING=query, **{"wsgi.input": BytesIO()})
        out = []
        wire = b"".join(wsgi(env, lambda s, h: out.append((s, dict(h)))))
        return *out[0], wire

    def test_independent_completion(self):
        self.link()
        self.state("classic", 1, "waiting")
        self.state("new", 1, "completed")
        s = self.view()
        self.assertEqual(s["classic"], "原端等待补充")
        self.assertEqual(s["new"], "原端显示完成")
        self.assertEqual(s["new_artifact"], "没有登记新版产物")

    def test_both_present_without_implied_relationship(self):
        self.state("classic", 1, "running")
        self.state("new", 1, "completed")
        self.assertIn("没有", self.view()["relation"])
        self.assertIsNone(self.view()["history"])

    def test_link_does_not_copy_source_status(self):
        self.state("classic", 1, "failed")
        self.link()
        self.assertEqual(self.view()["new"], "尚无人工回读")

    def test_old_link_does_not_create_new_artifact(self):
        self.link()
        s = self.view()
        self.assertIn("仅链接", s["classic_files"])
        self.assertIn("没有登记", s["new_artifact"])
        with self.assertRaises(g.Rejected):
            self.verify()

    def test_old_scope_cannot_register_new_artifact(self):
        with self.assertRaises(g.Rejected):
            g.register_new_asset(self.db, self.scope, self.pair.classic, 1, 1, b"old")

    def test_artifact_versions_get_separate_review(self):
        self.link()
        self.asset()
        self.verify()
        self.asset(version=2)
        self.assertEqual(self.view()["new_artifact"], "等待人工验收")
        with self.assertRaises(g.Rejected):
            self.verify(version=1)
        self.verify(version=2, decision="returned")
        self.assertEqual(self.view()["new_artifact"], "人工已退回")

    def test_bytes_not_link_and_same_version_conflicts(self):
        with self.assertRaises(g.Rejected):
            self.asset("https://fake.invalid")
        self.asset()
        with self.assertRaises(g.Rejected):
            self.asset(b"wrong")
        with self.assertRaises(g.Rejected):
            self.verify(b"wrong")

    def test_opening_time_order_same_seq_is_not_recency(self):
        self.state("classic", 3, "waiting")
        self.state("new", 2, "completed")
        self.assertEqual(self.state("classic", 2, "failed"), "stale")
        self.assertEqual(self.state("new", 2, "completed"), "already")
        with self.assertRaises(g.Rejected):
            self.state("new", 2, "failed")
        self.assertEqual(self.view()["classic"], "原端等待补充")

    def test_registration_requires_human(self):
        for value in (False, 1, "true", None):
            with self.subTest(value=value), self.assertRaises(g.Rejected):
                self.link(confirmed=value)
        self.assertNotIn("已人工登记", self.view()["relation"])

    def test_no_identity_conversion(self):
        for selection in (g.Selection(self.pair.new, self.pair.classic),
                          g.Selection(self.pair.classic, self.pair.classic),
                          g.Selection(self.pair.classic, "same-title-different-object")):
            with self.subTest(selection=selection), self.assertRaises(g.Rejected):
                g.record_continuation(self.db, self.scope, selection, 1, 1, "receipt",
                                      confirmed=True, history="not-observed", old_links=False)

    def test_both_selected_receipt_is_idempotent(self):
        self.assertEqual(self.link(), "recorded")
        saved = self.path.read_bytes()
        self.assertEqual(self.link(), "already")
        self.assertEqual(self.path.read_bytes(), saved)
        with self.assertRaises(g.Rejected):
            self.link(history="first-turn-context")

    def test_receipts_cannot_transfer_to_other_pair(self):
        self.link()
        g.change_access(self.db, self.scope, "other-new", "new", 1, True)
        with self.assertRaises(g.Rejected):
            g.record_continuation(self.db, self.scope, g.Selection(self.pair.classic, "other-new"),
                                  1, 1, "lab-attestation", confirmed=True,
                                  history="not-observed", old_links=False)
        self.assertIn("没有", self.view(pair=g.Selection(self.pair.classic, "other-new"))["relation"])

    def test_scope_collision_same_synthetic_ids_do_not_inherit(self):
        self.link()
        self.state("new", 1, "completed")
        self.asset()
        self.verify()
        other = "other-profile"
        g.change_access(self.db, other, self.pair.classic, "classic", 1, True)
        g.change_access(self.db, other, self.pair.new, "new", 1, True)
        s = self.view(other)
        self.assertIn("没有", s["relation"])
        self.assertEqual(s["new"], "尚无人工回读")
        self.assertIn("没有登记", s["new_artifact"])

    def test_revoking_classic_masks_relation_not_new_state(self):
        self.link()
        self.state("classic", 1, "waiting")
        self.state("new", 1, "completed")
        g.change_access(self.db, self.scope, self.pair.classic, "classic", 2, False)
        s = self.view()
        self.assertIsNone(s["classic"])
        self.assertIsNone(s["classic_files"])
        self.assertIsNone(s["history"])
        self.assertEqual(s["new"], "原端显示完成")

    def test_revoked_new_masks_old_observation_and_review_only_as_applicable(self):
        self.link()
        self.state("classic", 1, "running")
        self.asset()
        self.verify()
        g.change_access(self.db, self.scope, self.pair.new, "new", 2, False)
        s = self.view()
        self.assertEqual(s["classic"], "原端进行中")
        self.assertIsNone(s["new"])
        self.assertIsNone(s["new_artifact"])
        self.assertIsNone(s["history"])

    def test_regrant_new_requires_new_lineage_and_new_evidence(self):
        self.link()
        self.state("new", 1, "completed")
        self.asset()
        self.verify()
        g.change_access(self.db, self.scope, self.pair.new, "new", 2, False)
        g.change_access(self.db, self.scope, self.pair.new, "new", 3, True)
        s = self.view()
        self.assertEqual(s["new"], "尚无人工回读")
        self.assertIn("没有登记", s["new_artifact"])
        with self.assertRaises(g.Rejected):
            self.state("new", 2, "completed")
        with self.assertRaises(g.Rejected):
            self.link()
        self.state("new", 1, "running", epoch=3)
        self.assertEqual(self.view()["new"], "原端进行中")

    def test_two_operators_retried_registration_only_once(self):
        start = Barrier(2)
        def worker():
            with closing(g.database(self.path)) as db:
                start.wait(timeout=3)
                return g.record_continuation(db, self.scope, self.pair, 1, 1, "lab-attestation",
                                             confirmed=True, history="not-observed", old_links=False)
        with ThreadPoolExecutor(2) as workers:
            pending = [workers.submit(worker) for _ in range(2)]
            self.assertCountEqual([f.result(5) for f in pending], ("already", "recorded"))
        self.assertEqual(self.db.execute("SELECT count(*) FROM continuation").fetchone()[0], 1)

    def test_project_never_creates_database(self):
        missing = Path(self.tmp.name) / "missing.sqlite"
        with self.assertRaises(sqlite3.OperationalError):
            g.project(missing, self.scope, self.pair)
        self.assertFalse(missing.exists())

    def test_html_and_json_no_payload_no_link_no_write(self):
        self.link()
        self.asset(b"EXPLICIT-SAMPLE-NOT-EXPORTED")
        before = self.path.read_bytes()
        for extension in ("", ".json"):
            status, headers, wire = self.request(g.ROUTE + extension)
            self.assertEqual(status, "200 OK")
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertIn("default-src 'none'", headers["Content-Security-Policy"])
            for word in ("EXPLICIT-SAMPLE", self.pair.classic, self.pair.new, self.scope, "lab-attestation", "href", "<form"):
                self.assertNotIn(word.encode(), wire)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(json.loads(self.request(g.ROUTE + ".json")[2]), self.view())

    def test_http_has_no_dispatch_nor_hidden_query_routes(self):
        before = self.path.read_bytes()
        self.assertTrue(self.request(g.ROUTE, "POST")[0].startswith("405"))
        self.assertTrue(self.request(g.ROUTE, "DELETE")[0].startswith("405"))
        self.assertTrue(self.request(g.ROUTE + ".json", query="session=other")[0].startswith("404"))
        self.assertTrue(self.request("/continue", "POST")[0].startswith("404"))
        self.assertEqual(self.path.read_bytes(), before)

    def test_real_loopback_read_after_repermission(self):
        self.link()
        self.state("classic", 1, "waiting")
        self.state("new", 1, "completed")
        server = make_server("127.0.0.1", 0, g.app(self.path, self.scope, self.pair), handler_class=Quiet)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            link = f"http://127.0.0.1:{server.server_port}{g.ROUTE}.json"
            saved = self.path.read_bytes()
            with urlopen(link, timeout=2) as reply:
                self.assertEqual(json.load(reply), self.view())
            with self.assertRaises(HTTPError) as ctx:
                urlopen(Request(link, method="POST"), timeout=2)
            self.assertEqual(ctx.exception.code, 405)
            ctx.exception.close()
            self.assertEqual(self.path.read_bytes(), saved)
            g.change_access(self.db, self.scope, self.pair.classic, "classic", 2, False)
            with urlopen(link, timeout=2) as reply:
                s = json.load(reply)
            self.assertIsNone(s["classic"])
            self.assertEqual(s["new"], "原端显示完成")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(2)


if __name__ == "__main__":
    unittest.main()
