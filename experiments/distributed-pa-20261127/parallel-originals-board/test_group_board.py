from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from wsgiref.simple_server import make_server

from board import TASK, GRANT, open_db
from group_board import OWNER, PARENT, SCHEMA, make_app, overview
from source import SCOPE, observe, project, tx_bridge
from test_resume_http import Quiet
from test_waiting import ART,DIGEST,DOC,END,HOLD,R0,R1,TRACE
from waiting import note_fixture_resume,read,setup

B_TASK,B_GRANT = '4'*32,'8'*32
B_RAW = b'second fixture only'
B_DIGEST = sha256(B_RAW).hexdigest()
A_RECEIPT,B_RECEIPT = 'DEMO-A-R1','DEMO-B-R1'


class GroupCheck(TestCase):
    def setUp(self):
        temp=TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db=Path(temp.name)/'lab.sqlite'
        setup(self.db,R0)
        self.assertEqual(read(self.db,TRACE,GRANT,0,R0,2,DOC),'waiting')
        with open_db(self.db) as ledger:
            ledger.db.executescript(SCHEMA)
            with ledger.transaction():
                ledger.db.execute("INSERT INTO fixture_parent VALUES(?,?,1)",(PARENT,OWNER))
                for i,t,g,provider,orig,receipt,notice in [
                    (1,TASK,GRANT,'fixture-a','original-104',A_RECEIPT,'undelivered'),
                    (2,B_TASK,B_GRANT,'fixture-b','original-204',B_RECEIPT,'none')]:
                    ledger.db.execute("INSERT INTO fixture_members VALUES (?,?,?,?,?,?,?,?,?)",
                        (PARENT,i,t,g,provider,'synthetic-local',orig,receipt,notice))
        self.assertEqual(self.b_read(1,'ended',B_DIGEST,B_RAW),'verified')
        self.approve(B_TASK,B_GRANT,'b'*32,'accepted')

    def b_read(self,seq,phase,digest=None,raw=None):
        with open_db(self.db) as ledger,tx_bridge(ledger):
            return project(ledger,B_GRANT,seq,phase,digest,raw,task=B_TASK)

    def approve(self,task,grant,op,decision):
        with open_db(self.db) as ledger:
            e=ledger.view(task,grant)
            self.assertEqual(ledger.decide(task,grant,e['epoch'],op,decision),'recorded')

    @contextmanager
    def server(self):
        with make_server('127.0.0.1',0,make_app(self.db),handler_class=Quiet) as server:
            thread=Thread(target=server.serve_forever,kwargs={'poll_interval':.01})
            thread.start()
            try:
                yield f'http://127.0.0.1:{server.server_port}'
            finally:
                server.shutdown()
                thread.join()

    def request(self,url,p='/board',data=None):
        try:
            response=urlopen(Request(url+p,data=data),timeout=3)
        except HTTPError as error:
            response=error
        with response:
            self.assertEqual(response.headers['Cache-Control'],'no-store')
            return response.code,response.read().decode()

    def test_waiting_does_not_hide_verified_sibling_across_cold_restart(self):
        before=self.db.read_bytes()
        with self.server() as url:
            code,page=self.request(url)
            self.assertEqual(code,200)
            self.assertIn('有原单等待补充',page)
            a,b=page.split('<section aria-label="助手原单">')[1:]
            for v in ('fixture-a','original-104',A_RECEIPT,'等待补充','未送达','待核验'):
                self.assertIn(v,a)
            for v in ('fixture-b','original-204',B_RECEIPT,'执行已结束','已通过','未发送',B_DIGEST):
                self.assertIn(v,b)
            for v in (B_RAW.decode(),ART.decode(),'请补充要查天气的城市','<form','两条原单均已验收'):
                self.assertNotIn(v,page)
            self.assertEqual(self.request(url,'/linked'),(code,page))
        with self.server() as url:
            self.assertEqual(self.request(url,'/linked'),(code,page))
        self.assertEqual(before,self.db.read_bytes())

    def test_two_verified_tasks_not_equivalent_to_notice_or_parent_mutation(self):
        self.assertTrue(note_fixture_resume(self.db,GRANT,0,HOLD,R1,3))
        self.assertEqual(read(self.db,TRACE,GRANT,0,R0,90,DOC),'old-step')
        self.assertEqual(read(self.db,TRACE,GRANT,1,R1,4,END,expected=DIGEST),'pending')
        with self.server() as url:
            page=self.request(url)[1]
            self.assertIn('有产物待核验',page)
            self.assertIn('已通过',page)
        self.assertEqual(read(self.db,TRACE,GRANT,1,R1,5,END,expected=DIGEST,raw=ART),'verified')
        with self.server() as url:
            self.assertIn('有产物待验收',self.request(url)[1])
        self.approve(TASK,GRANT,'a'*32,'accepted')
        stable=self.db.read_bytes()
        with self.server() as url:
            page=self.request(url)[1]
            self.assertIn('两条原单均已验收',page)
            self.assertIn('未送达',page)
            self.assertIn('未发送',page)
            self.assertNotIn('主任务已完成',page)
        self.assertEqual(stable,self.db.read_bytes())
        with open_db(self.db) as ledger:
            for table,count in [('fixture_parent',1),('fixture_members',2),('originals',2),('decisions',2)]:
                self.assertEqual(ledger.db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0],count)

    def test_branch_revocation_and_wrong_parent_identity_are_distinct(self):
        observe(self.db,SCOPE,GRANT,4,'revoked')
        with self.server() as url:
            page=self.request(url)[1]
            self.assertIn('仅显示已授权原单',page)
            self.assertIn(B_RECEIPT,page)
            self.assertIn(B_DIGEST,page)
            self.assertNotIn(A_RECEIPT,page)
            self.assertNotIn('等待补充',page)
            denied=self.request(url,'/unknown')
            self.assertEqual(denied[0],404)
            for p in ('/other','/other?subject=fixture-owner','/board?subject=fixture-other'):
                if p.startswith('/board'):  # query param cannot change already trusted identity
                    self.assertIn(B_RECEIPT,self.request(url,p)[1])
                else:
                    self.assertEqual(self.request(url,p),denied)
            self.assertEqual(self.request(url,'/linked',b'redispatch=1'),denied)
        with open_db(self.db) as ledger,ledger.transaction():
            ledger.db.execute('UPDATE fixture_parent SET enabled=0')
        with self.server() as url:
            self.assertEqual(self.request(url,'/board'),denied)
            self.assertEqual(self.request(url,'/linked'),denied)

    def test_conflict_is_local_and_cannot_be_overwritten_by_stale_success(self):
        self.assertEqual(self.b_read(4,'ended',DIGEST,ART),'quarantined')
        self.assertEqual(self.b_read(3,'ended',B_DIGEST,B_RAW),'stale')
        with self.server() as url:
            page=self.request(url)[1]
            self.assertIn('有原单需核对',page)
            a,b=page.split('<section aria-label="助手原单">')[1:]
            self.assertIn('等待补充',a)
            self.assertIn('来源待核对',b)
            self.assertNotIn('已通过',b)
            self.assertNotIn(B_DIGEST,b)

    def test_same_visible_original_number_from_distinct_providers_does_not_merge(self):
        with open_db(self.db) as ledger,ledger.transaction():
            ledger.db.execute("UPDATE fixture_members SET original='original-104' WHERE task=?",(B_TASK,))
        with self.server() as url:
            page=self.request(url)[1]
            self.assertEqual(page.count('original-104'),2)
            for v in (A_RECEIPT,B_RECEIPT,'fixture-a','fixture-b'):
                self.assertEqual(page.count(v),1)

    def test_snapshot_cannot_mix_a_pre_revocation_with_b_post_revocation(self):
        with open_db(self.db) as ledger:
            ledger.db.execute('PRAGMA journal_mode=WAL')
            ledger.db.execute('BEGIN')
            initial=overview(ledger.db,OWNER)
            self.assertEqual(len(initial[1]),2)
            observe(self.db,SCOPE,GRANT,4,'revoked')
            self.assertEqual(self.b_read(4,'ended',DIGEST,ART),'quarantined')
            self.assertEqual(overview(ledger.db,OWNER),initial)
            ledger.db.rollback()
            later=overview(ledger.db,OWNER)
            self.assertEqual(later[0],'仅显示已授权原单')
            self.assertEqual(len(later[1]),1)
            self.assertEqual(later[1][0][3],'来源待核对')
