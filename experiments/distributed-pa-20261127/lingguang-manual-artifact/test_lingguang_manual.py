from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from sqlite3 import connect
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest import TestCase
from wsgiref.util import setup_testing_defaults

from lingguang_manual import Binding, app_for, disable, install, local_review, register, reopen

KEY = Binding("a"*32,"b"*32,"c"*32,"d"*32)
PEER = Binding("e"*32,"9"*32,"8"*32,"d"*32)
NEW = replace(KEY, epoch="f"*32)
ART = b"synthetic flash-app handoff, revision A"
NEW_ART = b"synthetic flash-app handoff, revision B"
OP = "1"*32


class ManualArtifact(TestCase):
    def setUp(self):
        d=TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.db=Path(d.name)/"fixture.sqlite"
        install(self.db,{"/desk":KEY,"/tablet":KEY,"/peer":PEER})
        self.app=app_for(self.db)

    def get(self, path="/desk", method="GET", **extra):
        env={}
        setup_testing_defaults(env)
        env.update(REQUEST_METHOD=method,PATH_INFO=path,**extra)
        headers=[]
        body=b"".join(self.app(env,lambda status,h: headers.append((status,dict(h))))).decode()
        status,head=headers[0]
        self.assertEqual(head["Cache-Control"],"no-store")
        self.assertIn("default-src 'none'",head["Content-Security-Policy"])
        self.assertNotIn("<form",body)
        self.assertNotIn("href=",body)
        return status,body

    def test_unregistered_card_is_not_provider_task_proof(self):
        st,body=self.get()
        self.assertEqual(st,"200 OK")
        self.assertIn("还没有人工登记的产物",body)
        self.assertIn("平台执行状态未核验",body)
        self.assertNotIn("已完成",body)

    def test_registration_on_both_read_only_entrances_and_cold_reopen(self):
        self.assertEqual(register(self.db,KEY,1,ART),"registered")
        before=self.db.read_bytes()
        for path in ("/desk","/tablet","/desk"):
            self.app=app_for(self.db)
            st,body=self.get(path)
            self.assertIn("人工登记",body)
            self.assertIn("等待人工核对产物",body)
            self.assertIn("平台执行状态未核验",body)
            self.assertNotIn("执行已完成",body)
            self.assertNotIn(ART.decode(),body)
            self.assertNotIn(sha256(ART).hexdigest(),body)
        self.assertEqual(self.get("/desk", "HEAD"), ("200 OK",""))
        self.assertEqual(self.db.read_bytes(),before)
        self.assertNotIn(ART,before)

    def test_provider_looking_content_never_grants_execution_or_review(self):
        injected=b'{"execute_id":"claimed-original","status":"completed","review":"accepted"}'
        self.assertEqual(register(self.db,KEY,1,injected),"registered")
        self.assertIn("等待人工核对产物",self.get()[1])
        self.assertIn("平台执行状态未核验",self.get()[1])
        self.assertNotIn("claimed-original",self.get()[1])
        self.assertNotIn(injected,self.db.read_bytes())

    def test_local_acceptance_does_not_change_unverified_provider_state(self):
        register(self.db,KEY,1,ART)
        self.assertEqual(local_review(self.db,KEY,1,OP,"accepted"),"recorded")
        _,body=self.get("/tablet")
        self.assertIn("人工已验收这份产物",body)
        self.assertIn("平台执行状态未核验",body)
        self.assertNotIn("执行已完成",body)
        self.assertNotIn("登记",body.split("原单执行",1)[1].split("产物验收",1)[0])

    def test_local_return_stays_return_even_if_content_appears_terminal(self):
        register(self.db,KEY,1,b'finished, approved, delivered!')
        self.assertEqual(local_review(self.db,KEY,1,OP,"returned"),"recorded")
        self.assertIn("人工已退回这份产物",self.get()[1])
        self.assertIn("平台执行状态未核验",self.get()[1])

    def test_share_identifiers_and_endpoints_are_not_persisted_or_activated(self):
        snapshot=b"data:text/html,<script>window.location='https://lingguang.example/link?token=synthetic-secret'</script>"
        register(self.db,KEY,1,snapshot)
        _,body=self.get("/desk")
        self.assertNotIn("https://",body)
        self.assertNotIn("synthetic-secret",body)
        self.assertNotIn(b"synthetic-secret",self.db.read_bytes())
        self.assertNotIn("iframe",body)

    def test_stale_and_conflicting_revisions_do_not_override(self):
        register(self.db,KEY,2,ART)
        before=self.db.read_bytes()
        self.assertEqual(register(self.db,KEY,2,ART),"unchanged")
        self.assertEqual(register(self.db,KEY,1,NEW_ART),"stale")
        self.assertEqual(register(self.db,KEY,2,NEW_ART),"conflicting-revision")
        self.assertEqual(self.db.read_bytes(),before)
        self.assertEqual(local_review(self.db,KEY,2,OP,"returned"),"recorded")
        self.assertIn("人工已退回",self.get()[1])

    def test_same_bytes_at_higher_revision_protects_existing_review(self):
        register(self.db,KEY,1,ART)
        local_review(self.db,KEY,1,OP,"accepted")
        self.assertEqual(register(self.db,KEY,3,ART),"same-artifact")
        self.assertEqual(register(self.db,KEY,2,NEW_ART),"stale")
        self.assertEqual(local_review(self.db,KEY,1,"2"*32,"returned"),"version-changed")
        self.assertIn("人工已验收",self.get()[1])

    def test_new_snapshot_cannot_inherit_old_manual_decision(self):
        register(self.db,KEY,1,ART)
        self.assertEqual(local_review(self.db,KEY,1,OP,"accepted"),"recorded")
        self.assertEqual(register(self.db,KEY,2,NEW_ART),"registered")
        self.assertIn("等待人工核对产物",self.get()[1])
        self.assertEqual(local_review(self.db,KEY,1,"2"*32,"returned"),"version-changed")
        self.assertEqual(local_review(self.db,KEY,2,OP,"accepted"),"operation-conflict")
        self.assertEqual(register(self.db,KEY,3,ART),"registered")
        self.assertIn("等待人工核对产物",self.get()[1])

    def test_identical_artifact_in_sibling_workspace_is_not_same_approval(self):
        register(self.db,KEY,1,ART)
        register(self.db,PEER,1,ART)
        local_review(self.db,KEY,1,OP,"accepted")
        self.assertIn("等待人工核对产物",self.get("/peer")[1])
        before=self.db.read_bytes()
        for field in ("owner","workspace","slot","epoch"):
            other=replace(KEY,**{field:"7"*32})
            self.assertEqual(register(self.db,other,2,ART),"wrong-scope")
            self.assertEqual(local_review(self.db,other,1,OP,"accepted"),"wrong-scope")
        self.assertEqual(self.db.read_bytes(),before)

    def test_revocation_closes_two_entrances_and_rejects_old_work(self):
        register(self.db,KEY,1,ART)
        local_review(self.db,KEY,1,OP,"accepted")
        self.assertTrue(disable(self.db,KEY))
        before=self.db.read_bytes()
        for path in ("/desk","/tablet"):
            self.assertEqual(self.get(path),self.get("/nonexistent"))
            self.assertEqual(self.get(path,method="POST"),self.get("/nonexistent",method="POST"))
        self.assertEqual(register(self.db,KEY,2,NEW_ART),"wrong-scope")
        self.assertEqual(local_review(self.db,KEY,1,OP,"returned"),"wrong-scope")
        self.assertEqual(self.db.read_bytes(),before)
        self.assertEqual(self.get("/peer")[0],"200 OK")

    def test_grant_rotation_requires_explicit_entrance_and_fresh_registration(self):
        register(self.db,KEY,1,ART)
        local_review(self.db,KEY,1,OP,"accepted")
        disable(self.db,KEY)
        self.assertFalse(reopen(self.db,KEY,replace(NEW,workspace="7"*32),["/desk"]))
        self.assertFalse(reopen(self.db,KEY,NEW,["/desk","/peer"]))
        self.assertTrue(reopen(self.db,KEY,NEW,["/desk"]))
        self.assertIn("还没有人工登记的产物",self.get()[1])
        self.assertEqual(self.get("/tablet")[0],"404 Not Found")
        self.assertEqual(register(self.db,KEY,9,NEW_ART),"wrong-scope")
        self.assertEqual(register(self.db,NEW,1,ART),"registered")
        self.assertIn("等待人工核对产物",self.get()[1])
        self.assertTrue(disable(self.db,NEW))
        self.assertFalse(reopen(self.db,NEW,KEY,["/desk"]))

    def test_network_routes_are_not_mutation_paths(self):
        before=self.db.read_bytes()
        for method in ("POST","PUT","DELETE","PATCH"):
            self.assertEqual(self.get("/desk",method,QUERY_STRING="status=completed")[0],"405 Method Not Allowed")
        self.assertEqual(self.get("/desk?x","GET")[0],"404 Not Found")
        self.assertEqual(self.get("/desk","GET",QUERY_STRING="status=completed&execute_id=anything")[1],
                         self.get()[1])
        self.assertEqual(self.db.read_bytes(),before)

    def test_invalid_snapshot_and_revision_do_not_create_records(self):
        before=self.db.read_bytes()
        for n in ("1", True, False, 0, -1, 2**63):
            self.assertEqual(register(self.db,KEY,n,ART),"invalid-revision")
        for data in ("https://some-site.invalid",b"",None,b"x"*65537):
            self.assertEqual(register(self.db,KEY,1,data),"invalid-artifact")
        self.assertEqual(self.db.read_bytes(),before)

    def test_two_simultaneous_registration_requests_still_create_one_identity(self):
        barrier=Barrier(2)
        def same(_):
            barrier.wait(4)
            return register(self.db,KEY,1,ART)
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(list(pool.map(same,(0,1))),["registered","unchanged"])
        with connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM ling_artifact").fetchone()[0],1)
            self.assertEqual(db.execute("SELECT count(*) FROM decisions").fetchone()[0],0)

    def test_concurrent_decisions_apply_exactly_once_without_completion(self):
        register(self.db,KEY,1,ART)
        barrier=Barrier(2)
        def choice(x):
            barrier.wait(4)
            return local_review(self.db,KEY,1,x[0],x[1])
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(list(pool.map(choice,[(OP,"accepted"),("2"*32,"returned")])),
                                  ["recorded","already-decided"])
        with connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM decisions").fetchone()[0],1)
        self.assertIn("平台执行状态未核验",self.get()[1])

    def test_manual_artifact_and_verified_original_can_share_storage_without_crossing_states(self):
        from board import build_app
        from qianfan_readback import install as add_original, issue, receive
        from test_qianfan_readback import ORIGIN, WAIT
        add_original(self.db,ORIGIN)
        q=build_app(self.db,bridge=True)

        def board(path):
            env={}
            setup_testing_defaults(env)
            env.update(REQUEST_METHOD="GET",PATH_INFO=path)
            return b"".join(q(env,lambda status,fields: self.assertEqual(status,"200 OK"))).decode()

        self.assertEqual(receive(self.db,issue(self.db,ORIGIN),ORIGIN,WAIT),"waiting")
        register(self.db,KEY,1,ART)
        local_review(self.db,KEY,1,OP,"accepted")
        self.assertIn("人工已验收这份产物",self.get()[1])
        self.assertIn("平台执行状态未核验",self.get()[1])
        self.assertIn("等待你补充",board("/a"))
        self.assertNotIn("人工已验收",board("/b"))
        self.assertTrue(disable(self.db,KEY))
        self.assertEqual(self.get()[0],"404 Not Found")
        self.assertIn("等待你补充",board("/b"))

    def test_live_loopback_two_readonly_entrances_are_write_neutral(self):
        from threading import Thread
        from urllib.request import urlopen
        from wsgiref.simple_server import make_server
        register(self.db,KEY,1,ART)
        before=self.db.read_bytes()
        with make_server("127.0.0.1",0,self.app) as httpd:
            def serve_pair():
                for _ in range(2):
                    httpd.handle_request()
            server=Thread(target=serve_pair,daemon=True)
            httpd.timeout=5
            server.start()
            for path in ("/desk","/tablet"):
                with urlopen(f"http://127.0.0.1:{httpd.server_port}{path}",timeout=3) as resp:
                    self.assertEqual(resp.status,200)
                    self.assertIn("等待人工核对产物",resp.read().decode())
            server.join(5)
            self.assertFalse(server.is_alive())
        self.assertEqual(self.db.read_bytes(),before)
