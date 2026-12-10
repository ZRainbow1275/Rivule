from contextlib import closing, contextmanager
from hashlib import sha256
from pathlib import Path
from sqlite3 import connect
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from urllib.request import urlopen, Request
from urllib.error import HTTPError
from wsgiref.simple_server import make_server

from dsh_projection import SCHEMA, app_for, project

KEY=('fixture-epoch-1','relay','fixture-team','fixture-A','fixture-B','fixture-original')
D=sha256(b'synthetic outcome only').hexdigest()
PRIVATE='PRIVATE-SESSION-OR-HUMANTODO'
class DSHProjectionTest(TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'offline.db'
        with closing(connect(self.path)) as db, db:
            db.executescript(SCHEMA)
            for entry in ('desk','tablet'):
                db.execute('INSERT INTO dsh_fixture_grant VALUES(?,?,?,?,?,?,?,?,1)',
                           ('synthetic-viewer',entry,*KEY))

    def event(self, lane, seq, state, digest='', key=KEY):
        with closing(connect(self.path)) as db, db:
            db.execute('INSERT OR IGNORE INTO dsh_fixture_event VALUES(?,?,?,?,?,?,?,?,?,?)',
                       (*key,lane,seq,state,digest))

    def set_scope(self, key, entry='desk'):
        with closing(connect(self.path)) as db, db:
            db.execute('UPDATE dsh_fixture_grant SET epoch=?,transport=?,organization=?,sender=?,receiver=?,delegation=? '
                       'WHERE entrance=?',(*key,entry))

    @contextmanager
    def http(self):
        with make_server('127.0.0.1',0,app_for(self.path)) as server:
            thread=Thread(target=server.serve_forever,kwargs={'poll_interval':.01})
            thread.start()
            try:
                yield 'http://127.0.0.1:'+str(server.server_port)
            finally:
                server.shutdown()
                thread.join()

    def get(self, url, path='/original', post=False):
        try:
            response=urlopen(Request(url+path,data=b'x' if post else None),timeout=2)
        except HTTPError as exc:
            response=exc
        with response:
            body=response.read().decode()
            self.assertEqual(response.headers['Cache-Control'],'no-store')
            for token in ('<form','<button','href=','src=',PRIVATE,'已通过','fixture-epoch','fixture-team','fixture-A','fixture-B'):
                self.assertNotIn(token,body)
            return response.status,body

    def test_relay_store_and_node_receipt_do_not_start_execution(self):
        with self.http() as u:
            for i,state in enumerate(('queued','relay-stored','node-received'),1):
                self.event('delivery',i,state)
                page=self.get(u)[1]
                self.assertIn(f'data-delivery="{state}"',page)
                self.assertIn('data-execution="none"',page)

    def test_remote_wait_and_interrupted_keep_original_without_control(self):
        self.event('delivery',1,'node-received')
        with self.http() as u:
            for i,state in enumerate(('pending','running','human','running','interrupted'),1):
                self.event('execution',i,state)
                page=self.get(u)[1]
                self.assertIn(f'data-execution="{state}"',page)
                self.assertIn(KEY[-1],page)
                self.assertIn('由原节点处理',page)
                self.assertNotIn(D,page)

    def test_publication_and_completion_separate_cold_read_only(self):
        self.event('delivery',7,'node-received')
        self.event('execution',4,'completed')
        with self.http() as u:
            self.assertIn('data-outcome="not-published"',self.get(u)[1])
        self.event('outcome',1,'published',D)
        self.event('delivery',1,'queued')
        self.event('delivery',1,'queued')
        before=self.path.read_bytes()
        with self.http() as u:
            one=self.get(u)
            self.assertIn(D,one[1])
            self.assertIn('尚未进行',one[1])
            self.assertIn('data-delivery="node-received"',one[1])
        with self.http() as u:
            self.assertEqual(one,self.get(u,'/linked-original'))
            self.assertEqual(self.get(u,'/original',post=True)[0],404)
            self.assertEqual(self.get(u,'/other?principal=synthetic-viewer')[0],404)
        self.assertEqual(before,self.path.read_bytes())
        with closing(connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM dsh_fixture_event').fetchone()[0],4)

    def test_outcome_alone_does_not_expose_digest_until_completion(self):
        self.event('outcome',4,'published',D)
        with self.http() as u:
            self.assertNotIn(D,self.get(u)[1])
            self.event('execution',5,'completed')
            self.assertIn(D,self.get(u)[1])

    def test_relay_cross_org_and_receiver_and_transport_never_mix(self):
        for i,value in [(1,'direct'),(2,'fixture-team-other'),(3,'fixture-C'),(4,'fixture-C'),(5,'other-original')]:
            key=list(KEY); key[i]=value
            self.event('execution',1,'completed',key=key)
            self.event('outcome',1,'published',D,key=key)
        with self.http() as u:
            self.assertIn('data-execution="none"',self.get(u)[1])
            self.assertNotIn(D,self.get(u)[1])

    def test_regrant_does_not_restore_remote_proof_from_old_epoch(self):
        self.event('execution',1,'completed')
        self.event('outcome',1,'published',D)
        with self.http() as u:
            self.assertIn(D,self.get(u)[1])
            with closing(connect(self.path)) as db, db:
                db.execute("UPDATE dsh_fixture_grant SET visible=0 WHERE entrance='tablet'")
            status,body=self.get(u,'/linked-original')
            self.assertEqual(status,404)
            self.assertNotIn(KEY[-1],body)
            self.set_scope(('fixture-epoch-2',*KEY[1:]))
            self.assertNotIn(D,self.get(u)[1])
            self.assertIn('data-execution="none"',self.get(u)[1])

    def test_direct_rejects_relay_only_state(self):
        key=(KEY[0],'direct','',*KEY[3:])
        self.set_scope(key)
        self.event('delivery',1,'queued',key=key)
        with self.http() as u:
            self.assertIn('data-delivery="queued"',self.get(u)[1])
            self.event('delivery',2,'relay-stored',key=key)
            self.assertIn('data-delivery="conflict"',self.get(u)[1])

    def test_terminal_split_and_divergent_digests_fail_closed(self):
        self.event('execution',1,'completed')
        self.event('outcome',1,'published',D)
        self.event('execution',2,'failed')
        with self.http() as u:
            self.assertNotIn(D,self.get(u)[1])
            self.assertIn('data-execution="conflict"',self.get(u)[1])
        with closing(connect(self.path)) as db, db:
            db.execute('DELETE FROM dsh_fixture_event WHERE phase=?',('failed',))
        self.event('outcome',2,'published','b'*64)
        with self.http() as u:
            self.assertIn('data-outcome="conflict"',self.get(u)[1])
            self.assertNotIn(D,self.get(u)[1])

    def test_same_sequence_opposite_delivery_is_not_resolved_by_sorting(self):
        self.event('delivery',1,'relay-stored')
        self.event('delivery',1,'node-received')
        with closing(connect(self.path)) as db:
            self.assertEqual(project(db,'synthetic-viewer','desk')[1],'conflict')

    def test_unknown_state_cannot_leak_its_payload_or_digest(self):
        self.event('execution',1,PRIVATE,D)
        with self.http() as u:
            self.assertIn('data-execution="conflict"',self.get(u)[1])
            self.assertNotIn(D,self.get(u)[1])

    def test_wal_scope_and_status_use_same_snapshot(self):
        self.event('execution',1,'running')
        with closing(connect(self.path)) as writer, closing(connect(self.path,isolation_level=None)) as reader:
            writer.execute('PRAGMA journal_mode=WAL')
            reader.execute('BEGIN')
            self.assertEqual(project(reader,'synthetic-viewer','desk')[2],'running')
            with writer:
                writer.execute("UPDATE dsh_fixture_grant SET visible=0 WHERE entrance='desk'")
                writer.execute('INSERT INTO dsh_fixture_event VALUES(?,?,?,?,?,?,?,?,?,?)',
                               (*KEY,'execution',2,'completed',''))
            self.assertEqual(project(reader,'synthetic-viewer','desk')[2],'running')
            reader.execute('COMMIT')
            self.assertIsNone(project(reader,'synthetic-viewer','desk'))
            self.assertEqual(project(reader,'synthetic-viewer','tablet')[2],'completed')
