from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from wsgiref.simple_server import make_server

from board import open_db, TASK, GRANT
from cue_origin import Creation, Grant, Selection, install, issue, consume, make_app, withdraw


BASE = Grant("mock-team", "mock-workspace", "mock-author", "mock-client",
             "mock-epoch", "standard-team-oauth", ("create_task",))
SELECT = Selection("mock-exact-original", "standard", True, True)
CREATE = Creation(*BASE.scope()[:4], SELECT.original_id, SELECT.kind, "local-original-create")
SLOT, OTHER = "synthetic-card", "other-card"


def response(status="running", stamp=31, **fields):
    task = dict(id=SELECT.original_id, task_type=SELECT.kind, updated_at=stamp, status=status,
                title="PRIVATE_FIXTURE_TITLE", task_url="https://example.invalid/dont-read",
                created_by_api_key=dict(id=BASE.client), share_visibility="team",
                owner=dict(id=BASE.account))
    task.update(fields)
    return dict(ok=True, request_id="opaque-fixture-request", task=task)


class CueOriginal(TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)/"board.sqlite"
        self.routes = {"/a": (SLOT, BASE.scope()), "/b": (SLOT, BASE.scope())}

    def setup(self, grant=BASE, selected=SELECT, creation=CREATE):
        install(self.path, {SLOT:(grant, selected, creation)})

    def call(self, route="/a", method="GET", query=""):
        results = []
        body = b"".join(make_app(self.path, self.routes)(
            {"REQUEST_METHOD":method, "PATH_INFO":route, "QUERY_STRING":query, "wsgi.input":BytesIO(b"")},
            lambda code, headers: results.append((code, dict(headers)))))
        return results[0], body.decode()

    def test_exact_existing_original_has_one_read_descriptor(self):
        self.setup()
        t = issue(self.path,SLOT,BASE)
        self.assertEqual(t.offline_request(), ("GET","task.detail",("task_id",SELECT.original_id)))
        self.assertEqual(consume(self.path,t,200,response()),"recorded")
        self.assertIn("原任务执行中",self.call()[1])

    def test_scope_is_required_exactly_without_unrelated_write(self):
        for scopes in ((), ("manage_all_tasks",), ("create_task","manage_all_tasks"),
                       ("create_task","connectors"), ["create_task"]):
            with self.subTest(scopes=scopes):
                self.setup_for_new_db(replace(BASE,scopes=scopes))
                self.assertIsNone(issue(self.path,SLOT,replace(BASE,scopes=scopes)))
                self.assertIn("改用人工对照",self.call()[1])

    def setup_for_new_db(self, grant=BASE, selected=SELECT, creation=CREATE):
        self.path.unlink(missing_ok=True)
        self.setup(grant,selected,creation)

    def test_trusted_oauth_api_key_and_personal_cannot_substitute(self):
        for mode in ("trusted-team","trusted-public","api-key","personal"):
            with self.subTest(mode=mode):
                g=replace(BASE,mode=mode)
                self.setup_for_new_db(g)
                self.assertIsNone(issue(self.path,SLOT,g))

    def test_current_grant_must_match_client_tenant_workspace_account_epoch(self):
        self.setup()
        self.assertIsNotNone(issue(self.path,SLOT,BASE))
        before=self.path.read_bytes()
        for key in ("tenant","workspace","account","client","epoch","mode"):
            self.assertIsNone(issue(self.path,SLOT,replace(BASE,**{key:"other-fixture"})))
        self.assertEqual(self.path.read_bytes(),before)

    def test_missing_or_user_claimed_creation_never_dispatches_read(self):
        for c in (None, replace(CREATE,provenance="imported-shared-url"),
                   replace(CREATE,provenance="task.detail-body"),
                   replace(CREATE,provenance="manual-task-title")):
            self.setup_for_new_db(creation=c)
            self.assertIsNone(issue(self.path,SLOT,BASE))
            self.assertIn("人工对照",self.call()[1])

    def test_same_owner_not_same_client_and_team_shares_are_not_proof(self):
        for key in ("tenant","workspace","account","client","original_id","kind"):
            self.setup_for_new_db(creation=replace(CREATE,**{key:"other-fixture"}))
            self.assertIsNone(issue(self.path,SLOT,BASE))

    def test_distinguish_main_alias_subtask_and_exact_project(self):
        for value in ("agent-default-main_task","agent-default","https://example.invalid/shared",
                      "requested-task?other=1"):
            self.setup_for_new_db(selected=replace(SELECT,original_id=value),
                                  creation=replace(CREATE,original_id=value))
            self.assertIsNone(issue(self.path,SLOT,BASE))
        self.setup_for_new_db(selected=replace(SELECT,kind="agent_subtask"),
                              creation=replace(CREATE,kind="agent_subtask"))
        t=issue(self.path,SLOT,BASE)
        self.assertEqual(consume(self.path,t,200,response()),"unverified")
        self.assertEqual(consume(self.path,t,200,response(task_type="agent_subtask")),"recorded")
        self.setup_for_new_db(selected=replace(SELECT,kind="project"),
                              creation=replace(CREATE,kind="project",project="mock-project"))
        t=issue(self.path,SLOT,BASE)
        self.assertEqual(consume(self.path,t,200,response(task_type="project", project_id="different")),"unverified")
        self.assertEqual(consume(self.path,t,200,response(task_type="project", project_id="mock-project")),"recorded")

    def test_user_explicit_consent_and_nonsensitive_decision_are_independent(self):
        for key in ("consent","nonsensitive"):
            for value in (False, 1, "yes"):
                self.setup_for_new_db(selected=replace(SELECT,**{key:value}))
                self.assertIsNone(issue(self.path,SLOT,BASE))

    def test_403_404_and_revoked_grant_do_not_requeue_or_probe(self):
        for status in (401,403,404):
            self.setup_for_new_db()
            old=issue(self.path,SLOT,BASE)
            now=issue(self.path,SLOT,BASE)
            self.assertEqual(consume(self.path,now,status,response()),"unavailable")
            self.assertIsNone(issue(self.path,SLOT,BASE))
            self.assertIsNone(issue(self.path,SLOT,replace(BASE,scopes=("manage_all_tasks",))))
            self.assertEqual(consume(self.path,old,200,response()),"unbound")
            self.assertIn("本次未核到原单",self.call()[1])

    def test_429_or_failure_is_not_a_provider_status_and_no_write(self):
        self.setup()
        t=issue(self.path,SLOT,BASE)
        old=self.path.read_bytes()
        for code in (429,500,302,True,"200"):
            self.assertEqual(consume(self.path,t,code,response()),"unverified")
        self.assertEqual(self.path.read_bytes(),old)
        self.assertIn("等待核对原任务",self.call()[1])

    def test_old_packet_cannot_overwrite_current_and_replay_no_writes(self):
        self.setup()
        old=issue(self.path,SLOT,BASE)
        new=issue(self.path,SLOT,BASE)
        self.assertEqual(consume(self.path,new,200,response("waiting",42)),"recorded")
        before=self.path.read_bytes()
        self.assertEqual(consume(self.path,old,200,response("running",43)),"stale")
        self.assertEqual(consume(self.path,new,200,response("stopped",44)),"stale")
        self.assertEqual(self.path.read_bytes(),before)
        self.assertIn("等你补充",self.call()[1])

    def test_response_scope_cannot_be_proved_by_body_identifiers_or_titles(self):
        self.setup()
        t=issue(self.path,SLOT,BASE)
        old=self.path.read_bytes()
        for bad in (response(id="agent-default-main_task"), response(id="other-original"),
                    response(owner=dict(id="someone-else")),
                    response(project_id="unselected"), response(task_type="project"),
                    response(status=[]), response(stamp=True), dict(ok=1,task=response()["task"])):
            self.assertEqual(consume(self.path,t,200,bad),"unverified")
        self.assertEqual(self.path.read_bytes(),old)

    def test_equal_stamp_with_conflicting_phase_and_older_provider_value_rejected(self):
        self.setup()
        t=issue(self.path,SLOT,BASE)
        self.assertEqual(consume(self.path,t,200,response("waiting",42)),"recorded")
        u=issue(self.path,SLOT,BASE)
        self.assertEqual(consume(self.path,u,200,response("running",41)),"unverified")
        self.assertEqual(consume(self.path,u,200,response("running",42)),"unverified")
        self.assertEqual(consume(self.path,u,200,response("running",43)),"recorded")

    def test_terminal_stage_does_not_accept_existing_artifact(self):
        self.setup()
        with open_db(self.path) as ledger:
            ledger.sync(TASK,GRANT,"verified","e"*64,source_seq=1)
            evidence=ledger.view(TASK,GRANT)
        t=issue(self.path,SLOT,BASE)
        self.assertEqual(consume(self.path,t,200,response("stopped",55)),"recorded")
        self.assertIn("主任务已停止",self.call()[1])
        self.assertIn("分别验收",self.call()[1])
        with open_db(self.path) as ledger:
            self.assertEqual(ledger.view(TASK,GRANT),evidence)
            self.assertEqual(evidence["review"],"pending")

    def test_revocation_clears_origin_and_invalidates_late_reply(self):
        self.setup()
        t=issue(self.path,SLOT,BASE)
        self.assertTrue(withdraw(self.path,SLOT,BASE))
        before=self.path.read_bytes()
        self.assertFalse(withdraw(self.path,SLOT,BASE))
        self.assertIsNone(issue(self.path,SLOT,BASE))
        self.assertEqual(consume(self.path,t,200,response()),"unbound")
        self.assertEqual(self.path.read_bytes(),before)
        self.assertEqual(self.call()[1],self.call("/b")[1])
        self.assertIn("已撤回授权",self.call()[1])

    def test_two_overlapping_local_refreshes_never_adopt_older_ticket(self):
        self.setup()
        with ThreadPoolExecutor(max_workers=2) as pool:
            a,b=sorted(pool.map(lambda _:issue(self.path,SLOT,BASE),range(2)),key=lambda x:x.issue_order)
        self.assertEqual((a.issue_order,b.issue_order),(1,2))
        self.assertEqual(consume(self.path,a,200,response()),"stale")
        self.assertEqual(consume(self.path,b,200,response("stopped",has_running_background_jobs=True)),"recorded")
        self.assertIn("后台仍在执行",self.call()[1])

    def test_another_workspace_never_uses_saved_original_from_first(self):
        g=replace(BASE,workspace="fixture-second-workspace")
        c=replace(CREATE,workspace=g.workspace)
        install(self.path,{SLOT:(BASE,SELECT,CREATE),OTHER:(g,SELECT,c)})
        self.routes["/b"]=(OTHER,g.scope())
        t=issue(self.path,SLOT,BASE)
        self.assertIsNone(issue(self.path,SLOT,g))
        self.assertEqual(consume(self.path,replace(t,slot=OTHER),200,response()),"unbound")
        other=issue(self.path,OTHER,g)
        self.assertEqual(other.issue_order,t.issue_order)
        self.assertEqual(consume(self.path,replace(t,slot=OTHER,grant=g),200,response()),"stale")
        self.assertEqual(consume(self.path,t,200,response()),"recorded")
        self.assertIn("原任务执行中",self.call()[1])
        self.assertIn("等待核对原任务",self.call("/b")[1])

    def test_real_loopback_readonly_two_routes_no_metadata_no_database_writes(self):
        self.setup()
        t=issue(self.path,SLOT,BASE)
        consume(self.path,t,200,response("waiting"))
        before=self.path.read_bytes()
        with make_server("127.0.0.1",0,make_app(self.path,self.routes)) as srv:
            worker=Thread(target=srv.serve_forever,daemon=True)
            worker.start()
            url=f"http://127.0.0.1:{srv.server_port}"
            try:
                blobs=[]
                for route in ("/a","/b"):
                    with urlopen(url+route+"?task_id=fake&client=spoofed",timeout=3) as res:
                        self.assertEqual(res.headers["Cache-Control"],"no-store")
                        blobs.append(res.read().decode())
                self.assertEqual(blobs[0],blobs[1])
                for x in (SELECT.original_id,BASE.client,BASE.account,"PRIVATE_FIXTURE_TITLE","example.invalid","spoofed"):
                    self.assertNotIn(x,blobs[0])
                self.assertIn("<h1>Cue 原单对照</h1>",blobs[0])
                self.assertNotIn("<form",blobs[0])
                with urlopen(Request(url+"/a",headers={"Accept":"application/json"}),timeout=3) as res:
                    self.assertEqual(res.headers.get_content_type(),"application/json")
                    self.assertIn("原任务等你补充",res.read().decode())
                with self.assertRaises(HTTPError) as err:
                    urlopen(Request(url+"/a",data=b"go",method="POST"),timeout=3)
                self.assertEqual(err.exception.code,405)
            finally:
                srv.shutdown()
                worker.join()
        self.assertEqual(self.path.read_bytes(),before)
