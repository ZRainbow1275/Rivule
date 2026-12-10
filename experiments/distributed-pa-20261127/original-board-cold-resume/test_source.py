from hashlib import sha256
import re
import sqlite3
from board import TASK, GRANT, build_app, open_db
from source import SCOPE, observe
import test_board

RAW = b"synthetic-private-demo-output"
DIGEST = sha256(RAW).hexdigest()


class SourceChecks(test_board.BoardTest):
    def setUp(self):
        super().setUp()
        # Actual readback path starts with an empty board, not seeded verification.
        self.db.unlink()
        self.o(1, 'running')
        self.app = build_app(self.db, bridge=True)

    def o(self, seq, status='ended', expected=None, body=None):
        return observe(self.db, SCOPE, GRANT, seq, status, expected, body)

    def test_real_union(self):
        self.assertIn('执行中', self.req('/a')[1])
        self.assertEqual(self.o(2, expected=DIGEST), 'pending')
        _, page_a = self.req('/a')
        self.assertIn('执行已结束', page_a)
        self.assertIn('待原单核对', page_a)
        self.assertNotIn('data-review="pending"', page_a)
        self.assertEqual(self.o(3, expected=DIGEST, body=RAW), 'verified')
        _, page_a = self.req('/a')
        self.assertIn('待人工验收', page_a)
        self.assertIn('未外送', page_a)
        self.assertNotIn(RAW.decode(), page_a)
        grant = self._form(page_a)
        self.req('/a','POST',dict(grant, decision='accepted'))
        self.assertIn('已通过', self.req('/b')[1])
        self.assertEqual(self.o(4, expected=DIGEST), 'verified')
        self.assertEqual(self.o(4, expected=DIGEST), 'unchanged')
        self.assertEqual(self.o(5), 'incomplete')
        new_app = build_app(self.db, bridge=True)
        self.app = new_app
        self.assertIn('已通过', self.req('/b')[1])
        self.assertNotIn(RAW, self.db.read_bytes())

    @staticmethod
    def _form(page):
        return {field: re.search(r'name="'+field+r'" value="([^"]+)"', page).group(1)
                for field in ('epoch','operation')}

    def test_stale_and_unrelated(self):
        self.o(4, expected=DIGEST, body=RAW)
        self.assertEqual(observe(self.db, ("different", *SCOPE[1:]),GRANT,5,
                                 'ended', DIGEST, RAW), 'wrong-original')
        self.assertEqual(self.o(3, 'revoked'), 'stale')
        with self.assertRaises(ValueError):
            self.o(4,'running')
        self.assertIn('待人工验收', self.req('/a')[1])

    def test_wrong_bytes_freeze_old_form_and_no_passive_restore(self):
        self.o(2, expected=DIGEST, body=RAW)
        old = self._form(self.req('/b')[1])
        self.assertEqual(self.o(3, expected=DIGEST, body=b'wrong'), 'conflict')
        self.assertIn('原单证据有冲突', self.req('/b')[1])
        self.assertEqual(self.o(4, expected=DIGEST, body=RAW), 'quarantined')
        self.assertIn('原单证据有冲突',
                       self.req('/b','POST',dict(old, decision='accepted'))[1])
        with open_db(self.db) as ledger:
            self.assertEqual(ledger.db.execute("SELECT COUNT(*) FROM decisions").fetchone()[0],0)

    def test_revocation_cold(self):
        self.o(2, expected=DIGEST, body=RAW)
        old = self._form(self.req('/a')[1])
        self.o(3,'revoked')
        self.assertEqual(self.o(4,expected=DIGEST,body=RAW),'stale')
        self.app = build_app(self.db, bridge=True)
        page = self.req('/a','POST',dict(old,decision='accepted'))[1]
        self.assertIn('当前不可用', page)
        self.assertNotIn('R-104',page)

    def test_atomic_source_write_failure(self):
        with open_db(self.db) as ledger:
            ledger.db.execute("""CREATE TRIGGER bad BEFORE INSERT ON originals
                              WHEN NEW.seq=2 BEGIN SELECT RAISE(ABORT, 'simulated failure'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.o(2, expected=DIGEST, body=RAW)
        with open_db(self.db) as ledger:
            self.assertEqual(ledger._evidence(TASK)[4], 1)
        self.assertIn('执行中',self.req('/a')[1])


# Existing board tests still run unchanged against the original synthetic seed.
# This derived fixture exercises the new source-driven setup only.
for name in dir(test_board.BoardTest):
    if name.startswith('test_'):
        setattr(SourceChecks, name, None)
