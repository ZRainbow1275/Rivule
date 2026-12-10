"""Two independent receipts are necessary for the next step; none executes it."""
from contextlib import closing
import re
from sqlite3 import connect
from unittest import TestCase

from board import GRANT,TASK
from dependent_board import snapshot
from group_board import PARENT
import test_dependent_board as prior
from test_group_board import B_RAW,B_DIGEST
from test_waiting import ART,DIGEST


class JoinedBoardCheck(TestCase):
    def setUp(self):
        self.fixture=prior.DependencyBoardCheck()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.lab=self.fixture.lab
        self.path=self.fixture.path
        self.server=self.fixture.server
        self.act=self.fixture.act
        self.get=self.fixture.get

    def row(self,page,state):
        row,=re.findall(r'<li data-step="final" data-state="([^"]+)"><strong>定稿校对</strong> (.*?)</li>(?=</ul><h2>)',page)
        self.assertEqual(row[0],state)
        return row[1]

    def test_only_missing_original_after_reconnect(self):
        with self.lab.http() as approval,self.server() as first:
            self.assertIn('DEMO-A-R1',self.row(self.get(first)[1],'blocked'))
            self.assertIn('DEMO-B-R1',self.row(self.get(first)[1],'blocked'))
            self.act(approval,'b')
            seen=self.get(first)
        frozen=self.path.read_bytes()
        with self.server() as second:
            self.assertEqual(self.get(second,'/linked-plan'),seen)
            row=self.row(seen[1],'blocked')
            self.assertIn('待上游验收',row)
            self.assertIn('DEMO-A-R1',row)
            self.assertNotIn('DEMO-B-R1',row)
        self.assertEqual(self.path.read_bytes(),frozen)
        self.assertEqual([x[1] for x in self.lab.decisions()],['accepted'])

    def test_both_pass_reports_not_started_and_never_dispatches(self):
        with self.lab.http() as approval:
            self.act(approval,'a')
            self.act(approval,'b')
        frozen=self.path.read_bytes()
        with self.server() as url:
            self.assertEqual(self.row(self.get(url)[1],'ready'),'两份原件已验收 · 尚未开始')
            self.assertEqual(self.get(url,'/linked-plan'),self.get(url))
            self.assertNotIn('<form',self.get(url)[1])
            self.assertEqual(self.get(url,'/plan',b'start=1')[0],404)
        self.assertEqual(self.path.read_bytes(),frozen)
        self.assertEqual(sorted(x[1] for x in self.lab.decisions()),['accepted','accepted'])

    def test_delivered_notification_cannot_substitute_for_acceptance(self):
        self.lab.update("UPDATE fixture_members SET notice='delivered' WHERE parent=? AND slot=2",PARENT)
        with self.lab.http() as approval,self.server() as url:
            self.act(approval,'a')
            page=self.get(url)[1]
            self.assertIn('已送达',page)
            row=self.row(page,'blocked')
            self.assertIn('待上游验收',row)
            self.assertIn('DEMO-B-R1',row)
            self.assertNotIn('DEMO-A-R1',row)

    def test_revocation_or_stale_outcome_does_not_leave_join_ready(self):
        with self.lab.http() as approval,self.server() as url:
            self.act(approval,'a')
            self.act(approval,'b')
            self.row(self.get(url)[1],'ready')
            self.assertEqual(self.lab.obs(TASK,GRANT,4,'revoked'),'revoked')
            status,body=self.get(url)
            self.assertEqual(status,200)
            self.assertIn('前置状态不可用',self.row(body,'blocked'))
            self.assertNotIn('DEMO-A-R1',body)
            self.lab.obs(TASK,GRANT,3,'ended',DIGEST,ART)
            self.assertEqual(self.get(url,'/linked-plan'),(status,body))

    def test_wal_read_is_coherent_and_fresh_reader_sees_only_conflict(self):
        with self.lab.http() as approval:
            self.act(approval,'a')
            self.act(approval,'b')
        with closing(connect(self.path,isolation_level=None)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('BEGIN')
            joined=lambda: dict((step,edges) for step,_,edges in snapshot(db)[1])['final']
            self.assertEqual([state for state,_ in joined()],['ready','ready'])
            self.assertEqual(self.lab.obs(TASK,GRANT,4,'ended',B_DIGEST,B_RAW),'quarantined')
            self.assertEqual([state for state,_ in joined()],['ready','ready'])
            db.rollback()
            self.assertEqual([state for state,_ in joined()],['conflict','ready'])
        with self.server() as url:
            row=self.row(self.get(url)[1],'blocked')
            self.assertIn('待确认上游原单',row)
            self.assertIn('DEMO-A-R1',row)
            self.assertNotIn('DEMO-B-R1',row)
