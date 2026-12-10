from contextlib import closing, contextmanager
from dataclasses import replace
from hashlib import sha256
from sqlite3 import connect
from threading import Thread
from unittest import TestCase
from wsgiref.simple_server import make_server

from bailian_board import SCHEMA, _scope_bytes, app_for, panel, store_fixture_read
from bailian_readback import FAMILY, REGION, Original, Scope
from board import GRANT, TASK
from group_board import OWNER, PARENT
from reconnect_choice import STAGE
from test_bailian_readback import capture, message
import test_reconnect_choice as original_board
from test_resume_http import Quiet

S = Scope(FAMILY, REGION, 'fixture-workspace', 'fixture-app', OWNER, 'fixture-grant-2')
ID = 'fixture-bailian-response-13'
O = Original(S, ID, 1700000000)
ATTEMPT = 'fixture-attempt-2'
SCOPE = (S.family,S.workspace,S.grant,ATTEMPT)
RAW = '合成原文不出现在归档或网页里。'
DEF = '保密附件占位，禁止回读链接。'

def make(status, output=None, obj=O, code=200):
    return capture(status,output,obj.scope,obj.response_id,obj.created_at,code)

class OriginalBoard(TestCase):
    def setUp(self):
        self.base = original_board.ResumeChoiceTest()
        self.base.setUp()
        self.addCleanup(self.base.doCleanups)
        self.path = self.base.path
        with closing(connect(self.path)) as db, db:
            db.executescript(SCHEMA)
            db.execute('INSERT INTO fixture_handoff VALUES(?,?,?,?,?,?,?,1)',
                       (PARENT,STAGE,OWNER,S.grant,S.family,S.workspace,ATTEMPT))
            db.execute('INSERT INTO fixture_bailian_connector VALUES(?,?,?,?)',
                       (PARENT,STAGE,ATTEMPT,_scope_bytes(S)))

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

    def pin(self, obj=O, attempt=ATTEMPT):
        with closing(connect(self.path)) as db, db:
            db.execute('INSERT INTO fixture_bailian_pin VALUES(?,?,?,?,?,?)',
                       (PARENT,STAGE,attempt,_scope_bytes(obj.scope),obj.response_id,obj.created_at))

    def pin_accepted(self):
        self.pin()
        self.base.receipt(2,'accepted',ID,SCOPE)

    def save(self, revision, *captures, obj=O, attempt=ATTEMPT):
        with closing(connect(self.path)) as db, db:
            store_fixture_read(db,attempt,obj.scope,obj,list(captures),revision)

    def expect(self, u, state, route='/resume'):
        code,page=self.base.base.get(u,route)
        self.assertEqual(code,200)
        self.assertIn(f'data-state="{state}"',page)
        for token in ('<form','<button','href=','src=','已通过','可另建草稿',RAW,DEF):
            self.assertNotIn(token,page)
        return page

    def test_before_original_id_any_pinned_projection_stays_hidden(self):
        self.base.ready()
        self.pin()
        self.save(1,make('completed',[message(RAW)]))
        self.base.receipt(2,'search-unavailable',scope=SCOPE)
        self.base.receipt(3,'no-result',scope=SCOPE)
        with self.http() as u:
            p=self.expect(u,'pending','/linked-resume?original=fixture-bailian-response-13')
            self.assertNotIn(ID,p)
            self.assertNotIn('产物指纹',p)

    def test_receipt_without_matching_original_epoch_waits(self):
        self.base.receipt(2,'accepted',ID,SCOPE)
        self.pin(replace(O,response_id='wrong'))
        with self.http() as u:
            p=self.expect(u,'pinned-incomplete')
            self.assertNotIn(ID,p)
            self.pin()
            self.assertIn(ID,self.expect(u,'original-readback-unconfirmed'))

    def test_completed_is_not_human_acceptance_and_read_is_not_dispatch(self):
        self.pin_accepted()
        self.save(1,make('running'))
        with self.http() as u:
            self.expect(u,'running')
        cap=make('completed',[message(RAW)])
        self.save(2,make('running'),cap)
        before=sha256(self.path.read_bytes()).digest()
        with self.http() as u:
            first=self.expect(u,'provider-completed')
            self.assertIn('尚未进行',first)
            self.assertIn('产物指纹',first)
            self.assertNotIn(RAW,self.path.read_bytes().decode('utf8','ignore'))
        with self.http() as u:
            self.assertEqual(first,self.expect(u,'provider-completed','/linked-resume'))
            self.assertEqual(self.base.base.get(u,'/resume',b'action=review')[0],404)
            self.assertEqual(self.base.base.get(u,'/other?approved=1')[0],404)
        self.assertEqual(sha256(self.path.read_bytes()).digest(),before)

    def test_403_404_timeout_never_relabels_existing_original_as_unsubmitted(self):
        self.base.ready()
        self.pin_accepted()
        completed=make('completed',[message(RAW)])
        self.save(1,completed)
        with self.http() as u:
            for revision,code in enumerate((403,404,None),start=2):
                self.save(revision,completed,make('completed',code=code))
                page=self.expect(u,'original-readback-unconfirmed')
                self.assertIn(ID,page)
                self.assertNotIn('产物指纹',page)
            self.save(5,completed)
            self.expect(u,'provider-completed')

    def test_terminal_failure_and_cancellation_are_known_originals(self):
        self.base.ready()
        self.pin_accepted()
        self.save(1,make('failed'))
        with self.http() as u:
            self.assertIn(ID,self.expect(u,'provider-failed'))
            self.save(2,make('cancelled'))
            page=self.expect(u,'readback-conflict')
            self.assertNotIn(ID,page)
            self.assertNotIn('产物指纹',page)
        with closing(connect(self.path)) as db, db:
            db.execute('DELETE FROM fixture_bailian_projection')
        self.save(1,make('cancelled'))
        with self.http() as u:
            self.assertIn(ID,self.expect(u,'provider-cancelled'))

    def test_a_different_app_grant_attempt_or_region_cannot_lend_its_projection(self):
        self.pin_accepted()
        for key,val in [('app','wrong-app'),('grant','wrong-grant'),('principal','wrong-user'),
                        ('workspace','wrong-space'),('region','cn-shanghai'),('family','model-tasks')]:
            other=replace(O,scope=replace(S,**{key:val}))
            self.pin(other)
            with self.assertRaises(ValueError):
                self.save(1,make('completed',[message(DEF)],other),obj=other)
        with self.assertRaises(ValueError):
            self.save(1,make('completed',[message(DEF)]),attempt='wrong-attempt')
        with self.http() as u:
            self.assertNotIn('产物指纹',self.expect(u,'original-readback-unconfirmed'))

    def test_two_creation_times_are_held_as_conflict(self):
        self.pin_accepted()
        self.save(1,make('completed',[message(RAW)]))
        self.pin(replace(O,created_at=O.created_at+1))
        with self.http() as u:
            self.assertNotIn(ID,self.expect(u,'readback-conflict'))

    def test_changed_artifact_hides_old_digest_after_old_frame_returns(self):
        self.pin_accepted()
        original=make('completed',[message(RAW)])
        changed=make('completed',[message('第二条不同正文，仍是合成数据')])
        self.save(1,original)
        with self.http() as u:
            self.assertIn('产物指纹',self.expect(u,'provider-completed'))
            self.save(3,changed)
            self.save(2,original)
            p=self.expect(u,'artifact-changed')
            self.assertIn(ID,p)
            self.assertNotIn('产物指纹',p)

    def test_attachment_pointer_is_never_fetched_or_rendered(self):
        self.pin_accepted()
        cap=make('completed',[message(DEF)])
        cap.body['output'][0]['content'][0]['annotations']=[{'url':'https://example.invalid/no'}]
        self.save(1,cap)
        with self.http() as u:
            p=self.expect(u,'output-needs-check')
            self.assertNotIn('example.invalid',p)
            self.assertNotIn('产物指纹',p)
        self.assertNotIn(b'example.invalid',self.path.read_bytes())

    def test_revocation_hides_current_and_old_grant_digest_in_same_and_next_snapshot(self):
        self.pin_accepted()
        self.save(1,make('completed',[message(RAW)]))
        with closing(connect(self.path,isolation_level=None)) as read:
            read.execute('PRAGMA journal_mode=WAL')
            read.execute('BEGIN')
            self.assertEqual(panel(read)[0],'provider-completed')
            with closing(connect(self.path)) as write, write:
                write.execute('UPDATE fixture_handoff SET accessible=0')
            self.assertEqual(panel(read)[0],'provider-completed')
            read.rollback()
            self.assertEqual(panel(read),('unavailable',None,None))
        with closing(connect(self.path)) as db, db:
            db.execute('UPDATE fixture_handoff SET accessible=1,grant_ref=?',('new-grant',))
        with self.http() as u:
            p=self.expect(u,'pending')
            self.assertNotIn(ID,p)
            self.assertNotIn('产物指纹',p)

    def test_newer_running_does_not_move_terminal_back(self):
        self.pin_accepted()
        self.save(1,make('completed',[message(RAW)]))
        self.save(2,make('running'))
        with self.http() as u:
            p=self.expect(u,'original-readback-unconfirmed')
            self.assertNotIn('产物指纹',p)
            self.assertNotIn('执行中',p)

    def test_same_revision_distinct_states_are_not_resolved_by_sort_order(self):
        self.pin_accepted()
        self.save(1,make('queued'))
        self.save(1,make('running'))
        self.save(2,make('completed',[message(RAW)]))
        with self.http() as u:
            self.assertNotIn(ID,self.expect(u,'readback-conflict'))
