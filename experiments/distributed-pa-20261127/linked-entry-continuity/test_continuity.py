"""HTTP/SQLite cold replay of linked-entry continuity; all identities are invented."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from wsgiref.simple_server import make_server

from board import GRANT, TASK, open_db
from continuity import (BINDINGS, OLD_ATTEMPT, RECEIPT, build_continuity_app,
                        disconnect_a, receive_fixture_ack, setup_channels)
from source import SCOPE, observe
from test_resume_http import Quiet
from test_waiting import ART, DIGEST, END, R0, TRACE
from waiting import read, setup


class Continuity(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / 'fixture.sqlite'
        setup(self.db, R0)
        setup_channels(self.db)

    @contextmanager
    def server(self, bindings=None):
        with make_server('127.0.0.1', 0, build_continuity_app(self.db, bindings),
                         handler_class=Quiet) as server:
            thread = Thread(target=server.serve_forever, kwargs={'poll_interval': .01})
            thread.start()
            try:
                yield f'http://127.0.0.1:{server.server_port}'
            finally:
                server.shutdown()
                thread.join()

    def get(self, url, route, data=None):
        request = Request(url + route, data=data)
        try:
            response = urlopen(request, timeout=3)
        except HTTPError as error:
            response = error
        with response:
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
            return response.code, response.read().decode()

    def test_one_receipt_across_disconnect_and_cold_reopen(self):
        with self.server() as url:
            status, before = self.get(url, '/original')
            self.assertEqual(status, 200)
            self.assertIn(RECEIPT, before)
            self.assertIn('待回执', before)
            self.assertIn('尚未开放', before)
        self.assertEqual(disconnect_a(self.db), 1)
        read(self.db, TRACE, GRANT, 0, R0, 2, END, expected=DIGEST, raw=ART)
        with open_db(self.db) as ledger:
            epoch = ledger.view(TASK, GRANT)['epoch']
            self.assertEqual(ledger.decide(TASK, GRANT, epoch, 'f'*32, 'accepted'), 'recorded')
        stable = self.db.read_bytes()
        with self.server() as url:
            primary = self.get(url, '/original')
            for route in ('/linked/b', '/original', '/linked/b?a=try-reconnect'):
                self.assertEqual(self.get(url, route), primary)
            self.assertEqual(primary[0], 200)
            for val in (*SCOPE[::2], RECEIPT, DIGEST, '已结束', '已通过', '未送达'):
                self.assertIn(val, primary[1])
            self.assertNotIn(ART.decode(), primary[1])
            self.assertNotIn('<form', primary[1])
            self.assertEqual(self.get(url, '/linked/b', data=b'redispatch')[0], 404)
        self.assertEqual(disconnect_a(self.db), 0)
        self.assertEqual(receive_fixture_ack(self.db, OLD_ATTEMPT), 0)
        self.assertEqual(receive_fixture_ack(self.db, 'B-1'), 0)
        self.assertEqual(self.db.read_bytes(), stable)
        with self.server() as url:
            self.assertEqual(self.get(url, '/linked/b'), primary)
        with open_db(self.db) as ledger:
            for table in ('continuity_fixture', 'originals', 'steps', 'decisions'):
                self.assertEqual(ledger.db.execute(f'SELECT count(*) FROM {table}').fetchone()[0], 1)

    def test_unlinked_or_wrong_subject_never_gets_existing_original(self):
        stable = self.db.read_bytes()
        with self.server() as url:
            denied = self.get(url, '/absent')
            self.assertEqual(denied[0], 404)
            for path,data in [('/linked/b-other',None),
                              ('/linked/b-other?subject=fixture-owner',None),
                              ('/linked/b-other',b'subject=fixture-owner'),
                              ('/linked/c?task=original-104',None)]:
                self.assertEqual(self.get(url,path,data), denied)
            for val in (*SCOPE, RECEIPT, '待回执', DIGEST):
                self.assertNotIn(val, denied[1])
        self.assertEqual(self.db.read_bytes(), stable)

    def test_revoking_binding_does_not_revoke_original_but_grant_revocation_does(self):
        with self.server({k:v for k,v in BINDINGS.items() if k!='/linked/b'}) as url:
            self.assertEqual(self.get(url, '/linked/b')[0],404)
            self.assertIn(RECEIPT, self.get(url, '/original')[1])
        observe(self.db, SCOPE, GRANT, 20, 'revoked')
        with self.server() as url:
            self.assertEqual(self.get(url,'/original'),self.get(url,'/absent'))
            self.assertEqual(self.get(url,'/linked/b'),self.get(url,'/absent'))

    def test_current_ack_counts_only_before_closed_attempt(self):
        self.assertEqual(receive_fixture_ack(self.db, 'B-1'), 0)
        self.assertEqual(receive_fixture_ack(self.db, OLD_ATTEMPT), 1)
        self.assertEqual(receive_fixture_ack(self.db, OLD_ATTEMPT), 0)
        self.assertEqual(disconnect_a(self.db), 0)
        with self.server() as url:
            page = self.get(url, '/linked/b')[1]
            self.assertIn('已送达', page)
            self.assertIn('尚未开放', page)
