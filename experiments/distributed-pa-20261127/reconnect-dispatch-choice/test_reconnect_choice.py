"""Synthetic receipts replayed through real loopback, fresh SQLite reads only."""
from contextlib import closing, contextmanager
from sqlite3 import connect
from threading import Thread
from unittest import TestCase
from wsgiref.simple_server import make_server

from board import GRANT, TASK
from group_board import OWNER, PARENT
from reconnect_choice import SCHEMA, app_for, recovery
import test_dependent_board as fixtures
from test_resume_http import Quiet

IDS = ("fixture-provider", "fixture-workspace", "fixture-grant-2", "fixture-submit-7")

class ResumeChoiceTest(TestCase):
    def setUp(self):
        self.base = fixtures.DependencyBoardCheck()
        self.base.setUp()
        self.addCleanup(self.base.doCleanups)
        self.path = self.base.path
        with closing(connect(self.path)) as db:
            db.executescript(SCHEMA)

    @contextmanager
    def http(self):
        with make_server('127.0.0.1',0,app_for(self.path),handler_class=Quiet) as s:
            t=Thread(target=s.serve_forever,kwargs={'poll_interval':.01})
            t.start()
            try:
                yield f'http://127.0.0.1:{s.server_port}'
            finally:
                s.shutdown()
                t.join()

    def ready(self):
        with self.base.lab.http() as approval:
            self.base.act(approval,'a')
            self.base.act(approval,'b')

    def bind(self, owner=OWNER):
        with closing(connect(self.path)) as db, db:
            db.execute("INSERT INTO fixture_handoff VALUES (?,?,?,?,?,?,?,1)",
                       (PARENT,'final',owner,IDS[2],IDS[0],IDS[1],IDS[3]))

    def receipt(self, revision, kind, original='', scope=IDS):
        with closing(connect(self.path)) as db, db:
            db.execute('INSERT OR IGNORE INTO fixture_handoff_observation VALUES (?,?,?,?,?,?,?)',
                       (*scope,revision,kind,original))

    def expect(self, url, state, route='/resume'):
        status, page = self.base.get(url,route)
        self.assertEqual(status,200)
        self.assertIn(f'data-state="{state}"',page)
        self.assertNotIn('<form',page)
        self.assertNotIn('<button',page)
        self.assertNotIn('href=',page)
        return page

    def test_missing_original_id_stays_pending_after_cold_restart(self):
        self.ready()
        self.bind()
        self.receipt(1,'search-unavailable')
        self.receipt(2,'no-result')
        frozen=self.path.read_bytes()
        with self.http() as u:
            first=self.expect(u,'pending')
            self.assertNotIn('另建草稿',first)
        with self.http() as u:
            self.assertEqual(first,self.expect(u,'pending','/linked-resume'))
            self.assertEqual(first,self.expect(u,'pending','/resume?mode=new&approved=1'))
            self.assertEqual(self.base.get(u,'/resume',b'action=dispatch')[0],404)
        self.assertEqual(self.path.read_bytes(),frozen)

    def test_same_scope_late_accept_promotes_to_read_only_and_stays(self):
        self.ready()
        self.bind()
        self.receipt(2,'no-result')
        with self.http() as u:
            self.expect(u,'pending')
        self.receipt(1,'accepted','fixture-original-104') # Actual late receipt, not absence.
        self.receipt(1,'accepted','fixture-original-104') # Identical delivery is idempotent.
        self.receipt(3,'search-unavailable')
        frozen=self.path.read_bytes()
        with self.http() as u:
            page=self.expect(u,'original','/linked-resume')
            self.assertIn('只查原单',page)
            self.assertIn('fixture-original-104',page)
            self.assertNotIn('另建草稿',page)
        self.assertEqual(self.path.read_bytes(),frozen)

    def test_refusal_can_show_manual_draft_only_after_upstream_ready(self):
        self.bind()
        self.receipt(2,'refused')
        with self.http() as u:
            self.expect(u,'upstream')
        self.ready()
        frozen=self.path.read_bytes()
        with self.http() as u:
            page=self.expect(u,'refused')
            self.assertIn('新派工需另外确认',page)
            self.assertNotIn('原任务号',page)
            self.assertEqual(self.base.get(u,'/linked-resume',b'approved=yes')[0],404)
        self.assertEqual(self.path.read_bytes(),frozen)

    def test_other_workspace_attempt_grant_provider_cannot_lend_receipts(self):
        self.ready()
        self.bind()
        for i in range(4):
            bad=list(IDS);bad[i]='fixture-other-scope'
            self.receipt(8,'accepted','fixture-secret-neighbor',tuple(bad))
            self.receipt(9,'refused',scope=tuple(bad))
        with self.http() as u:
            page=self.expect(u,'pending')
            self.assertNotIn('fixture-secret-neighbor',page)
            self.assertEqual(self.base.get(u,'/other?attempt=fixture-submit-7')[0],404)

    def test_inconsistent_terminal_or_same_revision_never_offers_a_draft(self):
        self.ready()
        self.bind()
        self.receipt(2,'refused')
        with self.http() as u:
            self.expect(u,'refused')
            self.receipt(1,'accepted','fixture-older-accept')
            page=self.expect(u,'conflict')
            self.assertNotIn('fixture-older-accept',page)
            self.assertNotIn('另建草稿',page)
        with closing(connect(self.path)) as db, db:
            db.execute('DELETE FROM fixture_handoff_observation')
        self.receipt(1,'accepted','fixture-a')
        self.receipt(1,'accepted','fixture-b')
        with self.http() as u:
            self.assertNotIn('fixture-', self.expect(u,'conflict'))

    def test_access_revoked_or_account_changed_hides_original(self):
        self.ready()
        self.bind()
        self.receipt(1,'accepted','fixture-do-not-show')
        with closing(connect(self.path)) as db, db:
            db.execute("UPDATE fixture_handoff SET accessible=0")
        with self.http() as u:
            self.assertNotIn('fixture-do-not-show',self.expect(u,'unavailable'))
        with closing(connect(self.path)) as db, db:
            db.execute("UPDATE fixture_handoff SET accessible=1,subject='fixture-other'")
        with self.http() as u:
            self.assertNotIn('fixture-do-not-show',self.expect(u,'unavailable'))

    def test_no_dispatch_and_wal_snapshot_never_mixes_different_steps(self):
        self.ready()
        self.bind()
        self.receipt(1,'refused')
        with closing(connect(self.path,isolation_level=None)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('BEGIN')
            self.assertEqual(recovery(db),('refused',None))
            self.assertEqual(self.base.lab.obs(TASK,GRANT,8,'revoked'),'revoked')
            self.assertEqual(recovery(db),('refused',None))
            db.rollback()
            self.assertEqual(recovery(db),('upstream',None))
        with self.http() as u:
            self.expect(u,'upstream')
            self.assertEqual(self.base.get(u,'/resume',b'confirm=new')[0],404)

    def test_never_submitted_is_not_shown_as_refused_or_started(self):
        with self.http() as u:
            self.expect(u,'upstream')
            self.ready()
            page=self.expect(u,'new')
            self.assertIn('尚未提交',page)
            self.assertNotIn('拒绝',page)
            self.assertNotIn('执行中',page)

