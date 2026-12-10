"""Loopback HTTP against synthetic cases and real SQLite."""
from contextlib import contextmanager
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request,urlopen
from wsgiref.simple_server import make_server

from board import TASK,GRANT,open_db
from group_board import OWNER,PARENT,SCHEMA as BOARD_SCHEMA
from scoped_review import SCHEMA,app_for
from source import project,tx_bridge
from test_group_board import B_TASK,B_GRANT,B_RAW,B_DIGEST
from test_resume_http import Quiet
from test_waiting import ART,DIGEST,R0
from waiting import setup

KEY=b'personal-data-free-lab-key-not-for-production'


class ScopedReview(TestCase):
    def setUp(self):
        temp=TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name)/'fixture.sqlite'
        setup(self.path,R0)
        with open_db(self.path) as l:
            l.db.executescript(BOARD_SCHEMA+SCHEMA)
            with l.transaction():
                l.db.execute('INSERT INTO fixture_parent VALUES (?,?,1)',(PARENT,OWNER))
                for slot,subject,task,grant,room,receipt,notice in (
                    (1,'case-a',TASK,GRANT,'art-a','DEMO-A-R1','undelivered'),
                    (2,'case-b',B_TASK,B_GRANT,'art-b','DEMO-B-R1','none')):
                    # Deliberate same provider AND same original number in distinct workspaces.
                    l.db.execute('INSERT INTO fixture_members VALUES (?,?,?,?,?,?,?,?,?)',
                                 (PARENT,slot,task,grant,'fixture-source',room,'original-104',receipt,notice))
                    l.db.execute('INSERT INTO fixture_review_access VALUES (?,?,?,?,?,?,?,?,1)',
                                 (subject,PARENT,task,'fixture-source',room,'original-104',grant,1))
        self.assertEqual(self.obs(TASK,GRANT,3,'ended',DIGEST,ART),'verified')
        self.assertEqual(self.obs(B_TASK,B_GRANT,3,'ended',B_DIGEST,B_RAW),'verified')

    def obs(self,*a):
        with open_db(self.path) as l,tx_bridge(l):
            return project(l,*a[1:],task=a[0])

    def update(self,sql,*params):
        with open_db(self.path) as l,l.transaction():
            l.db.execute(sql,params)

    def decisions(self):
        with open_db(self.path) as l:
            return l.db.execute('SELECT task,decision FROM decisions ORDER BY task').fetchall()

    @contextmanager
    def http(self):
        with make_server('127.0.0.1',0,app_for(self.path,KEY),handler_class=Quiet) as server:
            thread=Thread(target=server.serve_forever,kwargs={'poll_interval':.01})
            thread.start()
            try:
                yield f'http://127.0.0.1:{server.server_port}'
            finally:
                server.shutdown()
                thread.join()

    def request(self,url,route,data=None):
        try:
            response=urlopen(Request(url+route,data=None if data is None else urlencode(data).encode()),timeout=2)
        except HTTPError as error:
            response=error
        with response:
            self.assertEqual(response.headers['Cache-Control'],'no-store')
            return response.status,response.read().decode()

    def ticket(self,url,route):
        code,page=self.request(url,route)
        self.assertEqual(code,200)
        fields=dict(re.findall('name="(ticket|operation)" value="([0-9a-f]+)"',page))
        self.assertEqual(set(fields),{'ticket','operation'})
        return dict(fields,decision='accepted')

    def test_form_attaches_to_exact_workspace_card(self):
        stable=self.path.read_bytes()
        with self.http() as url:
            for p,s,other in (('/review-a','DEMO-A-R1','DEMO-B-R1'),('/review-b','DEMO-B-R1','DEMO-A-R1')):
                _,page=self.request(url,p)
                own=[x for x in page.split('</section>') if s in x][0]
                peer=[x for x in page.split('</section>') if other in x][0]
                self.assertIn('<form',own)
                self.assertNotIn('<form',peer)
                self.assertNotIn(ART.decode(),page)
                self.assertNotIn(B_RAW.decode(),page)
                self.assertIn('由指定验收人处理',peer)
            self.assertNotIn('<form',self.request(url,'/view')[1])
        self.assertEqual(stable,self.path.read_bytes())

    def test_signed_subject_does_not_apply_to_the_other_review_route(self):
        with self.http() as url:
            a=self.ticket(url,'/review-a')
            self.assertEqual(self.request(url,'/review-b',a)[0],409)
            self.assertEqual(self.request(url,'/view',a)[0],409)
            self.assertEqual(self.decisions(),[])
            self.assertEqual(self.request(url,'/review-a',a)[0],200)
            self.assertEqual(self.decisions(),[(TASK,'accepted')])
            self.assertEqual(self.request(url,'/review-b',dict(self.ticket(url,'/review-b'),decision='returned'))[0],200)
            self.assertEqual(self.decisions(),[(TASK,'accepted'),(B_TASK,'returned')])

    def test_review_grant_revoke_and_fresh_generation(self):
        with self.http() as url:
            original=self.ticket(url,'/review-a')
            self.update('UPDATE fixture_review_access SET active=0 WHERE subject=?','case-a')
            self.assertEqual(self.request(url,'/review-a',original)[0],409)
            self.assertNotIn('<form',self.request(url,'/review-a')[1])
            self.assertIn('<form',self.request(url,'/review-b')[1])
            self.update('UPDATE fixture_review_access SET active=1,generation=2 WHERE subject=?','case-a')
            self.assertEqual(self.request(url,'/review-a',original)[0],409)
            self.assertEqual(self.request(url,'/review-a',self.ticket(url,'/review-a'))[0],200)

    def test_original_changes_are_rejected_without_touching_sibling(self):
        with self.http() as url:
            a,b=(self.ticket(url,p) for p in ('/review-a','/review-b'))
            self.assertEqual(self.obs(TASK,GRANT,4,'ended',B_DIGEST,B_RAW),'quarantined')
            self.assertEqual(self.request(url,'/review-a',a)[0],409)
            self.assertEqual(self.request(url,'/review-b',b)[0],200)
            self.assertEqual(self.decisions(),[(B_TASK,'accepted')])

    def test_parent_visibility_and_member_scope_are_both_required(self):
        with self.http() as url:
            a=self.ticket(url,'/review-a')
            self.update('UPDATE fixture_members SET workspace=? WHERE task=?','art-c',TASK)
            self.assertEqual(self.request(url,'/review-a',a)[0],409)
            self.assertNotIn('<form',self.request(url,'/review-a')[1])
            b=self.ticket(url,'/review-b')
            self.update('UPDATE fixture_parent SET enabled=0')
            self.assertEqual(self.request(url,'/review-b',b)[0],409)
            self.assertEqual(self.request(url,'/review-b')[0],404)
        self.assertEqual(self.decisions(),[])

    def test_two_controls_on_same_evidence_are_stable_across_cold_restart(self):
        with self.http() as url:
            a=self.ticket(url,'/review-a')
            late=self.ticket(url,'/review-a')
            self.assertEqual(self.request(url,'/review-a',a)[0],200)
        stable=self.path.read_bytes()
        with self.http() as url:
            self.assertEqual(self.request(url,'/review-a',a)[0],200)
            self.assertEqual(self.request(url,'/review-a',dict(a,decision='returned'))[0],409)
            self.assertEqual(self.request(url,'/review-a',late)[0],409)
            self.assertEqual(self.decisions(),[(TASK,'accepted')])
            _,page=self.request(url,'/view')
            self.assertIn('未送达',page)
            self.assertIn('未发送',page)
            self.assertNotIn('两条原单均已验收',page)
            self.assertNotIn('<form',page)
        self.assertEqual(stable,self.path.read_bytes())
        with open_db(self.path) as l:
            for t in ('fixture_members','originals','fixture_review_access'):
                self.assertEqual(l.db.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0],2)

    def test_transaction_refusal_leaves_no_new_receipts(self):
        with self.http() as url:
            a=self.ticket(url,'/review-a')
            self.update("CREATE TRIGGER fail_review BEFORE INSERT ON decisions BEGIN SELECT RAISE(ABORT,'test-write'); END")
            before=self.path.read_bytes()
            self.assertEqual(self.request(url,'/review-a',a)[0],503)
            self.assertEqual(self.decisions(),[])
            self.assertEqual(before,self.path.read_bytes())
            self.update("DROP TRIGGER fail_review")
            self.assertEqual(self.request(url,'/review-a',a)[0],200)
            self.assertEqual(self.decisions(),[(TASK,'accepted')])

    def test_review_stops_even_if_only_the_source_sequence_is_out_of_sync(self):
        with self.http() as url:
            a=self.ticket(url,'/review-a')
            self.update('UPDATE evidence SET source_seq=5 WHERE task=?',TASK)
            self.assertEqual(self.request(url,'/review-a',a)[0],409)
            self.assertEqual(self.decisions(),[])
