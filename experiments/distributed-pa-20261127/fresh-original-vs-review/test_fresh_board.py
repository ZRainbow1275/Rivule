from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from sqlite3 import connect
from tempfile import TemporaryDirectory
from unittest import TestCase
import json

import bailian_readback as ali
import fresh_board as lab
import qianfan_readback as qf
from board import GRANT, TASK, open_db
from source import project, tx_bridge

F = Path(__file__).with_name("qianfan_fixture.json")
A = "虚构正文 · 不能显示上一次审核的正文"
B = "虚构第二版本"
OWNER = "reference-person"
SCOPE = ali.Scope(ali.FAMILY,ali.REGION,"example-workspace","example-app",OWNER,"example-grant-a")
ORIGINAL = ali.Original(SCOPE,"example-resp",42)
Q = qf.Original(qf.SOURCE,"example-tenant","workspace-q","app-q",OWNER,"grant-q","execute-q")


def packet(code=200, text=A, *, scope=SCOPE, original=ORIGINAL, body_id=None, **fields):
    data = {"object":"response","id":body_id or original.response_id,"created_at":original.created_at,
            "status":"completed","output":[{"type":"message","role":"assistant","status":"completed",
                "content":[{"type":"output_text","text":text}]}]}
    return ali.Capture(scope,original.response_id,code,data | fields)


def invoke(path, route="/desk", method="GET", query=""):
    out=[]
    b=b"".join(lab.app_for(path)({"PATH_INFO":route,"REQUEST_METHOD":method,"QUERY_STRING":query},
                                    lambda code, headers:out.extend((code,dict(headers)))))
    return (*out,b.decode())


class Freshness(TestCase):
    def setUp(self):
        d=TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.path=Path(d.name)/"lab.sqlite"
        self.qdata=json.loads(F.read_text())
        qf.install(self.path,Q)
        self.assertEqual(qf.receive(self.path,qf.issue(self.path,Q),Q,self.qdata),"waiting")
        lab.install(self.path,ORIGINAL,Q)

    def issue(self):
        t=lab.issue(self.path,ORIGINAL)
        self.assertIsNotNone(t)
        return t

    def read(self, cap=None):
        return lab.receive(self.path,self.issue(),cap or packet())

    def facts(self):
        return lab.view(self.path,OWNER)

    def a(self):
        return self.facts()["百炼"]

    def accept_old(self):
        self.assertEqual(self.read(),"fresh")
        self.assertTrue(lab.fixture_prior_pass(self.path,ORIGINAL))
        self.assertEqual(self.a()["当前验收"],"原件一致，已有验收")

    def assert_zero_write(self, fn,*args,**kwargs):
        previous=self.path.read_bytes()
        result=fn(*args,**kwargs)
        self.assertEqual(previous,self.path.read_bytes())
        return result

    def test_unread_is_not_execution(self):
        self.assertEqual(self.a()["当前执行"],"本次未确认")
        self.assertEqual(self.a()["本次核验"],"未核对")
        self.assertEqual(self.facts()["千帆"]["执行"],"等待你补充")

    def test_refresh_pending_shows_only_history(self):
        self.accept_old()
        self.issue()
        self.assertEqual(self.a(),{"本次核验":"正在核对","当前执行":"本次未确认","上次确认":"执行已结束",
                                   "当前验收":"待核对","历史验收":"曾验收通过"})

    def test_newest_403_then_earlier_success(self):
        self.accept_old()
        yesterday=self.issue()
        newest=self.issue()
        self.assertEqual(lab.receive(self.path,newest,packet(403)),"permission")
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,yesterday,packet()),"superseded")
        self.assertEqual(self.a()["本次核验"],"本次来源拒绝读取")
        self.assertEqual(self.a()["历史验收"],"曾验收通过")
        self.assertEqual(self.a()["当前验收"],"待核对")

    def test_403_then_success_same_ticket_cannot_override(self):
        t=self.issue()
        self.assertEqual(lab.receive(self.path,t,packet(403)),"permission")
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,t,packet()),"closed")
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,t,packet(403)),"unchanged")
        self.assertEqual(self.a()["当前执行"],"本次未确认")

    def test_new_issue_reopens_only_after_affirmative_same_source(self):
        self.accept_old()
        self.assertEqual(self.read(packet(401)),"permission")
        self.assertEqual(self.read(),"fresh")
        self.assertEqual(self.a()["当前验收"],"原件一致，已有验收")

    def test_same_ticket_replay_does_not_touch_sql(self):
        b=self.issue();self.assertEqual(lab.receive(self.path,b,packet()),"fresh")
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,b,packet()),"unchanged")
        self.assertEqual(self.a()["历史验收"],"无记录")

    def test_same_ticket_different_bytes_leave_sticky_quarantine(self):
        self.accept_old()
        b=self.issue()
        self.assertEqual(lab.receive(self.path,b,packet()),"fresh")
        self.assertEqual(lab.receive(self.path,b,packet(text=B)),"disputed")
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,b,packet()),"unchanged")
        self.assertEqual(self.a()["本次核验"],"来源证据有冲突")
        self.assertEqual(self.read(),"artifact-changed")
        self.assertEqual(self.a()["当前验收"],"待核对")

    def test_new_bytes_then_returning_old_bytes_not_automatic_review(self):
        self.accept_old()
        for msg in (B,A,A):
            self.assertEqual(self.read(packet(text=msg)),"artifact-changed")
            self.assertEqual(self.a()["历史验收"],"曾验收通过")
            self.assertEqual(self.a()["当前验收"],"待核对")

    def test_http_failures_never_mean_provider_execution_failed(self):
        self.accept_old()
        for code, expected in [(404,"missing"),(429,"unconfirmed"),(500,"unconfirmed"),(None,"unconfirmed"),(True,"unconfirmed")]:
            self.assertEqual(self.read(packet(code)),expected)
            self.assertEqual(self.a()["当前执行"],"本次未确认")
            self.assertEqual(self.a()["上次确认"],"执行已结束")

    def test_payload_is_not_transport_original(self):
        t=self.issue()
        cap=packet(scope=replace(SCOPE,app="another-app"))
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,t,cap),"wrong-original")
        self.assertEqual(lab.receive(self.path,t,packet(body_id="another-id")),"unconfirmed")
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,t,packet()),"closed")

    def test_all_binding_fields_including_timestamp(self):
        t=self.issue()
        for name, value in [("grant","other-grant"),("app","other-app"),("family","other-family"),
                            ("workspace","other-workspace"),("region","cn-other"),("principal","other-person")]:
            scope=replace(SCOPE,**{name:value})
            other=replace(ORIGINAL,scope=scope)
            self.assertIsNone(self.assert_zero_write(lab.issue,self.path,other))
            self.assertEqual(self.assert_zero_write(lab.receive,self.path,replace(t,original=other),
                                                    packet(scope=scope,original=other)),"wrong-original")
        for other in (replace(ORIGINAL,created_at=43),replace(ORIGINAL,response_id="other-id")):
            self.assertIsNone(self.assert_zero_write(lab.issue,self.path,other))
            self.assertEqual(self.assert_zero_write(lab.receive,self.path,replace(t,original=other),packet(original=other)),
                             "wrong-original")

    def test_same_sequence_diff_nonce_cannot_cross_fixture(self):
        one=self.issue()
        other=replace(one,nonce="0"*32)
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,other,packet()),"superseded")
        self.assertEqual(lab.receive(self.path,one,packet()),"fresh")

    def test_revoked_hides_history_not_independent_sibling(self):
        self.accept_old()
        t=self.issue()
        self.assertTrue(lab.revoke(self.path,ORIGINAL))
        self.assertIsNone(self.a())
        self.assertIsNone(self.assert_zero_write(lab.issue,self.path,ORIGINAL))
        self.assertEqual(self.assert_zero_write(lab.receive,self.path,t,packet()),"revoked")
        self.assertEqual(self.facts()["千帆"]["执行"],"等待你补充")
        self.assertNotIn("曾验收通过",invoke(self.path)[2])

    def test_upstream_execution_failure_is_its_own_verified_fact(self):
        self.assertEqual(self.read(packet(status="failed",output=[])),"fresh")
        self.assertEqual(self.a()["当前执行"],"执行失败")
        self.assertEqual(self.a()["当前验收"],"未进入验收")
        self.assertFalse(lab.fixture_prior_pass(self.path,ORIGINAL))

    def test_malformed_output_only_quarantines_artifact(self):
        self.accept_old()
        self.assertEqual(self.read(packet(output=[])),"output-missing")
        self.assertEqual(self.a()["当前执行"],"执行已结束")
        self.assertEqual(self.a()["当前验收"],"待核对")
        self.assertEqual(self.a()["历史验收"],"曾验收通过")

    def test_fresh_queue_does_not_reverse_a_settled_original(self):
        self.accept_old()
        self.assertEqual(self.read(packet(status="running")),"unconfirmed")
        self.assertEqual(self.a()["上次确认"],"执行已结束")
        self.assertEqual(self.read(packet(status="cancelled")),"disputed")
        self.assertEqual(self.a()["当前执行"],"本次未确认")

    def test_latest_issue_wins_parallel_deliveries(self):
        older=self.issue()
        latest=self.issue()
        with ThreadPoolExecutor(max_workers=2) as pool:
            ax=pool.submit(lab.receive,self.path,older,packet())
            bx=pool.submit(lab.receive,self.path,latest,packet(403))
            self.assertEqual((ax.result(),bx.result()),("superseded","permission"))
        self.assertEqual(self.a()["本次核验"],"本次来源拒绝读取")

    def test_cold_reads_two_views_database_and_private_material_unchanged(self):
        self.accept_old()
        self.read(packet(403))
        code,head,body=self.assert_zero_write(invoke,self.path)
        self.assertEqual(code,"200 OK")
        self.assertEqual((code,head,body),self.assert_zero_write(invoke,self.path,"/tablet"))
        self.assertEqual(head["Cache-Control"],"no-store")
        for private in (A,B,ORIGINAL.response_id,Q.execute_id,OWNER,SCOPE.grant,lab._reduce(ORIGINAL,packet())[2]):
            self.assertNotIn(private,body)
            self.assertNotIn(private.encode(),self.path.read_bytes() if private in (A,B) else body.encode())
        self.assertNotIn("<form",body)
        self.assertIn("等待你补充",body)

    def test_http_endpoint_never_accepts_action_or_other_subject(self):
        self.assertEqual(self.assert_zero_write(invoke,self.path,method="POST")[0],"405 Method Not Allowed")
        self.assertEqual(self.assert_zero_write(invoke,self.path,query="principal=other")[0],"404 Not Found")
        self.assertEqual(self.assert_zero_write(invoke,self.path,route="/other")[0],"404 Not Found")
        self.assertIsNone(self.assert_zero_write(lab.view,self.path,"other"))

    def test_qianfan_explicit_continuation_updates_only_its_original_card(self):
        self.accept_old()
        self.read(packet(403))
        before=self.a()
        interruption=self.qdata["content"][0]["text"]["event"].pop()["text"]["id"]
        self.qdata["content"][0]["text"]["node_results"][1]["node_status"]="success"
        nxt=replace(Q,execute_id="continuation-q")
        self.assertTrue(qf.record_external_resume(self.path,Q,nxt,interruption))
        self.assertEqual(qf.receive(self.path,qf.issue(self.path,nxt),nxt,self.qdata),"ended")
        self.assertEqual(self.facts()["千帆"]["执行"],"执行已结束")
        self.assertEqual(self.a(),before)

    def test_qianfan_wrong_scope_never_borrows_sibling_fact(self):
        with connect(self.path) as db:
            db.execute("UPDATE qianfan_reads SET grant_epoch='another-generation' WHERE task=?",(TASK,))
        self.assertIsNone(self.facts()["千帆"])
        self.assertEqual(self.read(),"fresh")
        self.assertIsNone(self.facts()["千帆"])

    def test_qianfan_revoked_stays_hidden_while_bailian_recovers(self):
        with open_db(self.path) as ledger, tx_bridge(ledger):
            self.assertEqual(project(ledger,GRANT,99,"revoked"),"revoked")
        self.assertIsNone(self.facts()["千帆"])
        self.accept_old()
        self.assertIsNone(self.facts()["千帆"])

    def test_parallel_same_ticket_is_consumed_once(self):
        ticket=self.issue()
        with ThreadPoolExecutor(max_workers=3) as pool:
            results=list(pool.map(lambda _:lab.receive(self.path,ticket,packet()),range(3)))
        self.assertEqual(sorted(results),["fresh","unchanged","unchanged"])
        with connect(self.path) as db:
            self.assertEqual(db.execute("SELECT issued,issue_result,historical_pass_seq FROM fresh_pilot").fetchone(),
                             (ticket.sequence,"fresh",None))

    def test_loopback_http_reattaches_only_an_independent_view(self):
        from http.client import HTTPConnection
        from threading import Thread
        from wsgiref.simple_server import WSGIRequestHandler, make_server
        class Quiet(WSGIRequestHandler):
            def log_message(self,*args):
                pass
        self.accept_old()
        self.read(packet(403))
        before=self.path.read_bytes()
        with make_server("127.0.0.1",0,lab.app_for(self.path),handler_class=Quiet) as s:
            work=Thread(target=s.serve_forever,kwargs={"poll_interval":0.01})
            work.start()
            try:
                responses=[]
                for method,route in (("GET","/desk"),("GET","/tablet"),("POST","/tablet")):
                    with_conn=HTTPConnection("127.0.0.1",s.server_port,timeout=3)
                    try:
                        with_conn.request(method,route)
                        answer=with_conn.getresponse()
                        responses.append((answer.status,answer.getheader("Cache-Control"),answer.read().decode()))
                    finally:
                        with_conn.close()
                self.assertEqual(responses[0],responses[1])
                self.assertEqual([x[:2] for x in responses],[(200,"no-store"),(200,"no-store"),(405,"no-store")])
                for label in ("本次来源拒绝读取","曾验收通过","等待你补充"):
                    self.assertIn(label,responses[0][2])
                self.assertEqual(self.path.read_bytes(),before)
            finally:
                s.shutdown()
                work.join(3)
