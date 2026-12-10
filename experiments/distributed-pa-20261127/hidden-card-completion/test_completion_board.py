from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from wsgiref.util import setup_testing_defaults
from completion_board import app_for, SCHEMA

C=('epoch-1','fixture-workspace','original-42','platform-card-A')
H='ab'*32
J='cd'*32

class TestReadback(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.path=Path(self.tmp.name)/'fixture.sqlite'
        self.addCleanup(self.tmp.cleanup)
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript(SCHEMA)
            db.executemany('INSERT INTO access VALUES (?,?,?,?,?,?,1)',
                [('local-owner','desk',*C),('local-owner','tablet',*C)])
            db.commit()

    def feed(self,c,s,state,detail='',verified=1,key=C):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('INSERT OR IGNORE INTO observation VALUES (?,?,?,?,?,?,?,?,?)',
                (*key,c,s,state,detail,verified))

    def get(self,path='/desk/original',method='GET'):
        env={}
        setup_testing_defaults(env)
        env.update(PATH_INFO=path,REQUEST_METHOD=method)
        response=[]
        body=b''.join(app_for(self.path)(env,lambda s,h:response.extend((s,dict(h))))).decode()
        return *response,body

    def has(self,display,execution,evidence,path='/desk/original'):
        s,h,x=self.get(path)
        self.assertEqual(s,'200 OK')
        self.assertEqual(h['Cache-Control'],'no-store')
        for k,v in [('display',display),('execution',execution),('evidence',evidence)]:
            self.assertIn(f'data-{k}="{v}"',x)
        self.assertIn('original-42',x)
        return x

    def complete(self):
        self.feed('display',2,'hidden')
        self.feed('business',3,'completed')

    def test_blank_bound_original(self):
        self.has('unknown','unconfirmed','not-available')

    def test_one_hundred_only_presentation(self):
        self.feed('display',1,'full','pretend final result')
        self.has('visible','unconfirmed','not-available')

    def test_hidden_does_not_replace_last_known_business(self):
        self.feed('business',1,'running')
        self.feed('display',2,'hidden',H)
        self.assertNotIn(H,self.has('hidden','running','not-available'))

    def test_same_completion_without_artifact(self):
        self.complete()
        self.assertNotIn('待人工验收',self.has('hidden','completed','not-available'))

    def test_unverified_business_and_hidden_detail_do_not_certify(self):
        self.feed('display',2,'hidden',H)
        self.feed('business',3,'completed',H,verified=0)
        self.assertNotIn(H,self.has('hidden','unconfirmed','not-available'))

    def test_verified_late_artifact_and_exact_replay(self):
        self.complete()
        self.feed('artifact',8,'published',H)
        self.feed('artifact',8,'published',H)
        self.assertEqual(self.has('hidden','completed','pending-review').count(H),1)

    def test_artifact_ahead_of_completion_waits(self):
        self.feed('artifact',2,'published',H)
        self.assertNotIn(H,self.has('unknown','unconfirmed','not-available'))
        self.complete()
        self.assertIn(H,self.has('hidden','completed','pending-review'))

    def test_late_running_presentation_not_a_new_business_revision(self):
        self.complete()
        before=self.get()
        self.feed('display',8,'running','fixture-old-token-still-valid')
        self.feed('business',1,'running')
        self.assertEqual(before,self.get())

    def test_conflicting_final_evidence_does_not_pick_a_winner(self):
        self.complete()
        self.feed('artifact',3,'published',H)
        self.feed('artifact',4,'published',J)
        x=self.has('hidden','completed','conflict')
        self.assertNotIn(H,x)
        self.assertNotIn(J,x)

    def test_same_business_revision_contradiction_quarantined(self):
        self.complete()
        self.feed('business',3,'running')
        self.feed('artifact',8,'published',H)
        self.assertNotIn(H,self.has('hidden','unconfirmed','not-available'))

    def test_all_binding_axes_hold(self):
        self.feed('display',2,'hidden',H)
        for i in range(len(C)):
            wrong=list(C)
            wrong[i]+='-other'
            self.feed('business',6,'completed',key=tuple(wrong))
            self.feed('artifact',8,'published',H,key=tuple(wrong))
        self.has('hidden','unconfirmed','not-available')

    def test_no_other_identity_or_revoked_entrance(self):
        self.complete()
        self.assertEqual(self.get('/other/original')[0],'404 Not Found')
        with closing(sqlite3.connect(self.path)) as db,db:
            db.execute("UPDATE access SET active=0 WHERE entrance='tablet'")
        self.assertEqual(self.get('/tablet/original')[0],'404 Not Found')
        self.has('hidden','completed','not-available')

    def test_two_entrances_same_cold_result_no_writes_or_resend(self):
        self.complete()
        self.feed('artifact',8,'published',H)
        before=self.path.read_bytes()
        self.assertEqual(self.get(),self.get('/tablet/original'))
        self.assertEqual(self.get(method='POST')[0],'405 Method Not Allowed')
        self.assertNotIn('<form',self.get()[2])
        self.assertEqual(before,self.path.read_bytes())

    def test_bad_artifact_detail_not_echoed(self):
        self.complete()
        self.feed('artifact',8,'published','<script>synthetic</script>')
        self.assertNotIn('<script>',self.has('hidden','completed','not-available'))

if __name__=='__main__':
    unittest.main()
