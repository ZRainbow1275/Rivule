"""Real loopback board reads; synthetic source/approval fixtures."""
from contextlib import closing,contextmanager
from sqlite3 import connect
from threading import Thread
from unittest import TestCase
from urllib.error import HTTPError
from urllib.request import Request,urlopen
from wsgiref.simple_server import make_server

from board import GRANT,TASK
from dependent_board import app_for,snapshot
from group_board import PARENT
from test_group_board import B_RAW,B_DIGEST
from test_resume_http import Quiet
import test_scoped_review as harness
from test_waiting import ART,DIGEST


class DependencyBoardCheck(TestCase):
    def setUp(self):
        self.lab=harness.ScopedReview()
        self.lab.setUp()
        self.addCleanup(self.lab.doCleanups)
        self.path=self.lab.path

    @contextmanager
    def server(self):
        with make_server('127.0.0.1',0,app_for(self.path),handler_class=Quiet) as s:
            thread=Thread(target=s.serve_forever,kwargs={'poll_interval':.01})
            thread.start()
            try:
                yield f'http://127.0.0.1:{s.server_port}'
            finally:
                s.shutdown()
                thread.join()

    def get(self,url,route='/plan',data=None):
        try:
            r=urlopen(Request(url+route,data=data),timeout=3)
        except HTTPError as error:
            r=error
        with r:
            self.assertEqual(r.headers['Cache-Control'],'no-store')
            return r.status,r.read().decode()

    def act(self, url, branch, *, status='accepted'):
        route='/review-'+branch
        req=self.lab.ticket(url,route)
        self.assertEqual(self.lab.request(url,route,dict(req,decision=status))[0],200)

    def stages(self,s,first,second):
        self.assertIn(f'data-step="assemble" data-state="{first}"',s)
        self.assertIn(f'data-step="glossary" data-state="{second}"',s)
        self.assertIn('data-step="layout" data-state="standalone"',s)

    def test_returned_blocks_only_its_dependent_through_scoped_review_and_cold_read(self):
        with self.lab.http() as rev:
            self.act(rev,'b')
            self.act(rev,'a',status='returned')
        before=self.path.read_bytes()
        with self.server() as u:
            status,page=self.get(u)
            self.assertEqual(status,200)
            self.stages(page,'blocked','ready')
            self.assertIn('待上游修订 · <a href="#DEMO-A-R1">',page)
            self.assertNotIn('待上游修订 · <a href="#DEMO-B-R1">',page)
            self.assertIn('未送达',page)
            self.assertNotIn('<form',page)
            self.assertNotIn(B_RAW.decode(),page)
        with self.server() as u:
            self.assertEqual(self.get(u,'/linked-plan'),(status,page))
        self.assertEqual(before,self.path.read_bytes())
        self.assertEqual(sorted(x[1] for x in self.lab.decisions()),['accepted','returned'])

    def test_same_number_does_not_unlock_other_scope_and_reversal_is_precise(self):
        with self.lab.http() as rev,self.server() as u:
            self.act(rev,'a')
            self.act(rev,'b',status='returned')
            _,page=self.get(u)
            self.assertEqual(page.count('original-104'),2)
            self.stages(page,'ready','blocked')
            self.assertIn('待上游修订 · <a href="#DEMO-B-R1">',page)
            self.assertNotIn('待上游修订 · <a href="#DEMO-A-R1">',page)

    def test_changed_artifact_and_late_receipt_cannot_resurrect_old_pass(self):
        with self.lab.http() as rev,self.server() as u:
            self.act(rev,'a')
            self.act(rev,'b')
            self.stages(self.get(u)[1],'ready','ready')
            self.assertEqual(self.lab.obs(TASK,GRANT,4,'ended',DIGEST),'verified')
            self.stages(self.get(u)[1],'ready','ready')
            self.assertEqual(self.lab.obs(TASK,GRANT,6,'ended',B_DIGEST,B_RAW),'quarantined')
            openpage=self.get(u)[1]
            self.stages(openpage,'blocked','ready')
            self.assertIn('待确认上游原单',openpage)
            self.assertEqual(self.lab.obs(TASK,GRANT,5,'ended',DIGEST,ART),'stale')
            self.assertEqual(self.get(u)[1],openpage)
            self.assertEqual(self.lab.obs(TASK,GRANT,7,'ended',DIGEST,ART),'quarantined')
            self.assertEqual(self.get(u)[1],openpage)

    def test_verified_does_not_count_as_approved_and_status_link_is_exact(self):
        with self.lab.http() as rev,self.server() as u:
            page=self.get(u)[1]
            self.stages(page,'blocked','blocked')
            self.assertIn('待上游验收 · <a href="#DEMO-A-R1">',page)
            self.assertIn('待上游验收 · <a href="#DEMO-B-R1">',page)
            self.act(rev,'a')
            page=self.get(u)[1]
            self.stages(page,'ready','blocked')
            self.assertNotIn('待上游验收 · <a href="#DEMO-A-R1">',page)
            self.assertIn('待上游验收 · <a href="#DEMO-B-R1">',page)

    def test_revocation_hides_upstream_detail_and_never_advances_dependents(self):
        with self.lab.http() as rev,self.server() as u:
            self.act(rev,'a')
            self.act(rev,'b')
            self.assertEqual(self.lab.obs(TASK,GRANT,4,'revoked'), 'revoked')
            _,page=self.get(u)
            self.stages(page,'blocked','ready')
            self.assertIn('前置状态不可用',page)
            self.assertNotIn('DEMO-A-R1',page)
            self.assertNotIn(DIGEST,page)
            self.assertIn('DEMO-B-R1',page)

    def test_has_one_snapshot_across_current_grant_receipts_and_dependency(self):
        with self.lab.http() as rev:
            self.act(rev,'a')
            self.act(rev,'b')
        with closing(connect(self.path,isolation_level=None)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('BEGIN')
            old=snapshot(db)
            self.assertEqual(old[1][0][-1][0][0],'ready')
            self.assertEqual(self.lab.obs(TASK,GRANT,4,'ended',B_DIGEST,B_RAW),'quarantined')
            self.assertEqual(snapshot(db),old)
            db.rollback()
            n=snapshot(db)
            self.assertEqual(n[1][0][-1][0][0],'conflict')
            self.assertEqual(n[1][1][-1][0][0],'ready')

    def test_parent_revoked_or_wrong_method_returns_no_plan_detail_no_write(self):
        with self.server() as u:
            frozen=self.path.read_bytes()
            missing=self.get(u,'/unauthorized?subject=fixture-owner')
            self.assertEqual(missing[0],404)
            self.assertEqual(self.get(u,'/plan',b'redispatch=1'),missing)
            self.assertEqual(self.path.read_bytes(),frozen)
            self.lab.update("UPDATE fixture_parent SET enabled=0 WHERE parent=?",PARENT)
            self.assertEqual(self.get(u),missing)
            self.assertEqual(self.get(u,'/linked-plan'),missing)
            self.assertEqual(self.lab.decisions(),[])
