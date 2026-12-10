"""Replay the existing offline board across cold HTTP server and SQLite opens."""
from contextlib import contextmanager
from html.parser import HTMLParser
from threading import Thread
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from unittest import TestCase
from wsgiref.simple_server import WSGIRequestHandler, make_server

from board import GRANT, build_app, open_db
from source import SCOPE, observe
from test_waiting import ART, DIGEST, DOC, END, HOLD, R0, R1, TRACE
from waiting import note_fixture_resume, read, setup
from pathlib import Path
from tempfile import TemporaryDirectory


class View(HTMLParser):
    def __init__(self, document):
        super().__init__()
        self.form = {}
        self.forms = 0
        self.status = None
        self.feed(document)

    def handle_starttag(self, tag, attrs):
        at = dict(attrs)
        if tag == "article":
            self.status = at.get("data-status")
        elif tag == "form":
            self.forms += 1
        elif tag == "input":
            self.form[at["name"]] = at["value"]


class Quiet(WSGIRequestHandler):
    def log_message(self, *_):
        pass


class ColdHTTP(TestCase):
    def setUp(self):
        td = TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.db = Path(td.name) / "demo.sqlite"
        setup(self.db, R0)

    @contextmanager
    def server(self):
        with make_server("127.0.0.1", 0, build_app(self.db, bridge=True),
                         handler_class=Quiet) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
            thread.start()
            try:
                yield f"http://127.0.0.1:{server.server_port}"
            finally:
                server.shutdown()
                thread.join()

    def request(self, base, path, payload=None):
        data = None if payload is None else urlencode(payload).encode("ascii")
        req = Request(base + path, data=data)
        # The target is an ephemeral loopback listener, never a PA or production.
        with urlopen(req, timeout=3) as reply:
            self.assertEqual(reply.headers["Cache-Control"], "no-store")
            html = reply.read().decode("utf-8")
        return View(html), html

    def test_same_original_wait_and_resume_after_server_restart(self):
        read(self.db, TRACE, GRANT, 0, R0, 2, DOC)
        waiting_bytes = self.db.read_bytes()
        with self.server() as endpoint:
            for path in ("/a", "/b", "/a"):
                view, page = self.request(endpoint, path)
                self.assertEqual((view.status, view.forms, view.form), ("waiting", 0, {}))
                self.assertIn("请在原平台补充", page)
                self.assertIn("R-104", page)
                self.assertIn("未外送", page)
                self.assertNotIn("请补充要查天气的城市", page)
        self.assertEqual(self.db.read_bytes(), waiting_bytes)
        self.assertTrue(note_fixture_resume(self.db, GRANT, 0, HOLD, R1, 3))
        self.assertEqual(read(self.db, TRACE, GRANT, 0, R0, 90, DOC), "old-step")
        with self.server() as endpoint:
            for path in ("/b", "/a"):
                view, page = self.request(endpoint, path)
                self.assertEqual((view.status, view.forms), ("running", 0))
                self.assertIn("R-104", page)
                self.assertIn("等待执行结果", page)
                self.assertNotIn("待核对新产物", page)
            read(self.db, TRACE, GRANT, 1, R1, 4, END, expected=DIGEST)
            view, page = self.request(endpoint, "/b")
            self.assertEqual((view.status, view.forms), ("evidence-pending", 0))
            self.assertIn("待核对新产物", page)
            read(self.db, TRACE, GRANT, 1, R1, 5, END, expected=DIGEST, raw=ART)
            view, page = self.request(endpoint, "/a")
            self.assertEqual((view.status, view.forms), ("pending", 1))
            self.assertNotIn(ART.decode(), page)
            self.request(endpoint, "/a", dict(view.form, decision="accepted"))
            view, page = self.request(endpoint, "/b")
            self.assertEqual((view.status, view.forms), ("accepted", 0))
            self.assertIn("未外送", page)
        with open_db(self.db) as ledger:
            for table in ("originals", "steps", "decisions"):
                self.assertEqual(ledger.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 1)

    def test_revoked_original_stays_hidden_on_cold_open(self):
        read(self.db, TRACE, GRANT, 0, R0, 2, DOC)
        observe(self.db, SCOPE, GRANT, 3, "revoked")
        with self.server() as endpoint:
            for path in ("/a", "/b"):
                view, page = self.request(endpoint, path)
                self.assertEqual((view.status, view.forms, view.form), ("unavailable", 0, {}))
                for private in ("R-104", "等待你补充", "请在原平台补充"):
                    self.assertNotIn(private, page)

    def test_conflict_retires_review_controls_and_waiting_guidance(self):
        read(self.db, TRACE, GRANT, 0, R0, 2, END, expected=DIGEST, raw=ART)
        with self.server() as endpoint:
            old, _ = self.request(endpoint, "/a")
            self.assertEqual(old.forms, 1)
            self.assertEqual(read(self.db, TRACE, GRANT, 0, R0, 3, DOC), "quarantined")
            view, page = self.request(endpoint, "/a", dict(old.form, decision="accepted"))
            self.assertEqual((view.status, view.forms, view.form), ("conflict", 0, {}))
            self.assertNotIn("请在原平台补充", page)
            self.assertIn("原单证据有冲突", page)
            self.assertNotIn("决定已记录", page)
