from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Barrier
from urllib.parse import urlencode
import unittest
from board import TASK, GRANT, build_app, open_db, seed


class BoardTest(unittest.TestCase):
    def setUp(self):
        self.dir = TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.db = Path(self.dir.name) / 'only-synthetic.sqlite'
        seed(self.db)
        self.app = build_app(self.db)

    def req(self, path, method='GET', payload=None):
        data = urlencode(payload or {}).encode()
        env = {'PATH_INFO': path, 'REQUEST_METHOD': method, 'CONTENT_LENGTH': str(len(data)),
               'CONTENT_TYPE': 'application/x-www-form-urlencoded', 'wsgi.input': BytesIO(data)}
        headers = []
        result = b''.join(self.app(env, lambda status, fields: headers.append((status, fields)))).decode()
        status, fields = headers[0]
        self.assertEqual(dict(fields)['Cache-Control'], 'no-store')
        return status, result

    def form(self, path):
        status, html = self.req(path)
        self.assertEqual(status, '200 OK')
        self.assertIn('待人工验收', html)
        values = dict(re.findall(r'name="(epoch|operation)" value="([^"]*)"', html))
        self.assertEqual(set(values), {'epoch','operation'})
        return values

    def phase(self, seq, phase, digest=None):
        with open_db(self.db) as l:
            l.sync(TASK, GRANT, phase, digest, source_seq=seq)

    def count(self):
        with open_db(self.db) as l:
            return l.db.execute('select count(*) from decisions').fetchone()[0]

    def test_parallel_endpoints_share_first_decision(self):
        a, b = self.form('/a'), self.form('/b')
        gate = Barrier(2)
        def fire(path, body, verdict):
            gate.wait()
            return self.req(path, 'POST', {**body, 'decision': verdict})[1]
        with ThreadPoolExecutor(2) as pool:
            fa = pool.submit(fire, '/a', a, 'accepted')
            fb = pool.submit(fire, '/b', b, 'returned')
            results = [fa.result(), fb.result()]
        self.assertEqual(self.count(), 1)
        self.assertEqual(sum('未覆盖' in result for result in results), 1)
        self.assertTrue(all('未外送' in r and '执行已结束' in r for r in results))
        self.assertTrue(all('data-state="accepted"' in r for r in results) or
                        all('data-state="returned"' in r for r in results))

    def test_original_operation_repeats_after_app_restart(self):
        a = {**self.form('/a'), 'decision': 'accepted'}
        self.req('/a', 'POST', a)
        seed(self.db)
        self.app = build_app(self.db)
        self.assertIn('决定已记录', self.req('/a','POST',a)[1])
        self.assertEqual(self.count(), 1)

    def test_old_epoch_requires_fresh_read(self):
        b = self.form('/b')
        self.phase(2, 'verified', 'b'*64)
        _, denied = self.req('/b', 'POST', {**b, 'decision': 'returned'})
        self.assertIn('你看的产物已变更', denied)
        self.assertIn('class="actions" hidden', denied)
        self.assertEqual(self.count(), 0)
        fresh = self.form('/b')
        self.assertEqual(fresh['epoch'], '2')
        self.assertIn('已退回', self.req('/b','POST',{**fresh,'decision':'returned'})[1])

    def test_revoke_hides_decisions_and_identity(self):
        a = {**self.form('/a'), 'decision': 'accepted'}
        self.req('/a', 'POST', a)
        self.phase(2, 'revoked')
        for _, html in (self.req('/b'), self.req('/a','POST',a)):
            self.assertIn('当前不可用', html)
            self.assertNotIn('R-104', html)
            self.assertNotIn('已通过', html)
            self.assertIn('class="actions" hidden', html)
        self.assertEqual(self.count(), 1)

    def test_invalid_body_has_no_effect(self):
        a = self.form('/a')
        for body in ({**a, 'decision': 'accepted', 'task': TASK},
                     {**a, 'decision': 'unknown'}, {'decision': 'accepted'}):
            self.assertEqual(self.req('/a','POST',body)[0],'400 Bad Request')
        self.assertEqual(self.req('/not-built')[0],'404 Not Found')
        self.assertEqual(self.count(),0)

    def test_pending_evidence_neither_reopens_old_form_nor_leaks_verdict(self):
        a = {**self.form('/a'), 'decision': 'accepted'}
        self.req('/a','POST',a)
        self.phase(2, 'conflict')
        _, html = self.req('/b')
        self.assertIn('待核对新产物', html)
        self.assertNotIn('已通过', html)
        self.assertIn('class="actions" hidden', html)

    def test_late_save_cannot_claim_it_wrote_a_new_epoch(self):
        from board import view_html
        snapshot = {'review':'returned', 'epoch':2}
        for original_outcome in ('recorded', 'already-decided'):
            html = view_html('/a', snapshot, original_outcome, submitted_epoch=1)
            self.assertIn('你看的产物已变更', html)
            self.assertNotIn('决定已记录', html)
            self.assertIn('data-state="returned"', html)
