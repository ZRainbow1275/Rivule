from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from wsgiref.util import setup_testing_defaults
from completion_board import SCHEMA
from withdrawn_board import EXTRA_SCHEMA, app_for

C=('fixture-generation','fixture-space','fixture-original','fixture-card')
H='ab'*32
J='cd'*32

class TestWithdrawal(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'board.sqlite'
        with self.db() as db:
            db.executescript(SCHEMA+EXTRA_SCHEMA)
            grants=[('owner','desk',*C),('owner','tablet',*C),('peer','desk',*C)]
            db.executemany('INSERT INTO access VALUES (?,?,?,?,?,?,1)',grants)
            db.executemany('INSERT INTO review_scope VALUES (?,?,?,?,?,?,1)',grants)
            db.execute('INSERT INTO observation VALUES (?,?,?,?,?,?,?,?,?)',
                       (*C,'business',1,'completed','',1))
            db.commit()

    def db(self):
        return closing(sqlite3.connect(self.path))

    def sql(self, sql, params=()):
        with self.db() as db, db:
            db.execute(sql,params)

    def event(self,seq,kind,digest=H,actor=None,verified=1,key=C):
        self.sql('INSERT OR IGNORE INTO evidence_event VALUES (?,?,?,?,?,?,?,?,?)',
                 (*key,seq,kind,digest,actor or ('owner' if kind=='accept' else 'publisher'),verified))

    def recv(self,path='/desk/original',method='GET',query=''):
        env={}
        setup_testing_defaults(env)
        env.update(PATH_INFO=path,REQUEST_METHOD=method,QUERY_STRING=query)
        result=[]
        body=b''.join(app_for(self.path)(env,lambda s,h:result.extend((s,dict(h))))).decode()
        return *result,body

    def check(self,evidence,review,path='/desk/original',display='unknown',execution='completed'):
        status,headers,body=self.recv(path)
        self.assertEqual(status,'200 OK')
        self.assertEqual(headers['Cache-Control'],'private, no-store')
        for field,v in [('display',display),('execution',execution),('evidence',evidence),('review',review)]:
            self.assertIn(f'data-{field}="{v}"',body)
        for s in (H,J,'href=','<form','<script>'):
            self.assertNotIn(s,body)
        return body

    def setup_publication(self):
        self.event(3,'publish')
        self.event(5,'accept')

    def test_actual_withdrawal_preserves_own_historical_accept(self):
        self.setup_publication()
        self.check('available','accepted')
        self.event(7,'withdraw')
        body=self.check('withdrawn','accepted')
        self.assertIn('产物已撤回',body)
        self.assertIn('你曾验收通过',body)
        self.assertNotIn('产物可查看',body)

    def test_verified_withdrawal_before_own_ack_arrives(self):
        self.event(7,'withdraw')
        self.check('withdrawn','none')
        self.event(5,'accept')
        self.check('withdrawn','none')
        self.event(3,'publish')
        self.check('withdrawn','accepted')

    def test_after_or_at_cutoff_never_becomes_history(self):
        self.event(3,'publish')
        self.event(7,'withdraw')
        self.event(7,'accept')
        self.event(9,'accept')
        self.check('withdrawn','none')

    def test_prior_or_tied_to_publication_never_becomes_history(self):
        self.event(3,'publish')
        self.event(1,'accept')
        self.event(3,'accept')
        self.check('available','pending')

    def test_late_publications_and_duplicates_never_reopen_withdrawal(self):
        self.setup_publication()
        self.event(7,'withdraw')
        before=self.recv()
        for seq,kind in [(7,'withdraw'),(8,'publish'),(2,'publish'),(5,'accept')]:
            self.event(seq,kind)
        self.assertEqual(before,self.recv())

    def test_peer_sees_current_state_but_not_owners_acceptance(self):
        self.setup_publication()
        self.check('available','pending','/peer/original')
        self.event(7,'withdraw')
        self.check('withdrawn','none','/peer/original')
        self.check('withdrawn','accepted')

    def test_revoking_review_scope_only_hides_history_on_that_entrance(self):
        self.setup_publication()
        self.event(7,'withdraw')
        self.assertEqual(self.recv(),self.recv('/tablet/original'))
        self.sql("UPDATE review_scope SET active=0 WHERE entrance='tablet'")
        self.check('withdrawn','none','/tablet/original')
        self.check('withdrawn','accepted')

    def test_revoked_task_scope_overrides_personal_review_scope(self):
        self.setup_publication()
        self.event(7,'withdraw')
        self.sql("UPDATE access SET active=0 WHERE viewer='owner' AND entrance='tablet'")
        _,_,body=self.recv('/tablet/original')
        self.assertEqual(self.recv('/tablet/original'),self.recv('/other/original'))
        self.assertNotIn(C[2],body)
        self.assertNotIn('验收',body)

    def test_wrong_binding_axes_never_withdraw_or_supply_history(self):
        self.event(3,'publish')
        for i in range(4):
            key=list(C)
            key[i]+='-foreign'
            self.event(5,'accept',key=key)
            self.event(7,'withdraw',key=key)
        self.check('available','pending')

    def test_unverified_or_wrong_actor_events_are_ignored(self):
        self.event(3,'publish')
        self.event(5,'accept',verified=0)
        self.event(7,'withdraw',verified=0)
        self.event(8,'withdraw',actor='peer')
        self.event(9,'accept',actor='publisher')
        self.check('available','pending')

    def test_wrong_digest_or_conflicted_review_has_no_personal_history(self):
        self.event(3,'publish')
        self.event(4,'accept',J)
        self.event(5,'accept',H)
        self.event(5,'accept',J)
        self.event(7,'withdraw')
        self.check('withdrawn','none')

    def test_contradictory_public_event_is_not_picked(self):
        self.setup_publication()
        self.event(7,'publish')
        self.event(7,'withdraw')
        self.check('conflict','none')

    def test_different_digest_withdrawal_preserves_no_claim(self):
        self.setup_publication()
        self.event(7,'withdraw',J)
        self.check('conflict','none')

    def test_card_hiding_is_not_explicit_withdrawal(self):
        self.setup_publication()
        self.sql('INSERT INTO observation VALUES (?,?,?,?,?,?,?,?,?)',(*C,'display',2,'hidden','',1))
        self.check('available','accepted',display='hidden')

    def test_task_without_verified_completion_does_not_leak_events(self):
        self.setup_publication()
        self.event(7,'withdraw')
        self.sql("UPDATE observation SET verified=0 WHERE channel='business'")
        self.check('missing','none',execution='unconfirmed')

    def test_regrant_new_generation_cannot_reuse_prior_personal_review(self):
        self.setup_publication()
        self.event(7,'withdraw')
        self.sql("UPDATE access SET epoch='new-generation' WHERE viewer='owner'")
        self.check('missing','none',execution='unconfirmed')

    def test_cold_snapshot_has_no_writes_and_ignores_client_identity_hints(self):
        self.setup_publication()
        self.event(7,'withdraw')
        before=self.path.read_bytes()
        self.assertEqual(self.recv(),self.recv('/tablet/original'))
        self.assertEqual(self.recv('/peer/original'),self.recv('/peer/original',query='viewer=owner'))
        self.assertEqual(self.recv(method='POST')[0],'405 Method Not Allowed')
        self.assertEqual(self.recv(method='DELETE')[0],'405 Method Not Allowed')
        self.assertEqual(self.recv('/other/original')[0],'404 Not Found')
        self.assertEqual(before,self.path.read_bytes())

if __name__=='__main__':
    unittest.main()
