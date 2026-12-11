from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from sqlite3 import connect
from tempfile import TemporaryDirectory
import unittest

import pilot_triage as p

B=p.Case("d-b","viewer-test","bailian","cn-beijing","epoch-one","choice-b")
X=p.Case("d-x","viewer-test","xiaodou","cn-app","epoch-one","choice-x")
PASS=p.Observation("match","match","match")
PART=p.Observation("match","match","unseen")
MISMATCH=p.Observation("different","unseen","unseen")
NO_ID=p.Observation("not-shown","unseen","match")
BR="/pilot/bailian"; XR="/pilot/xiaodou"

class FirstPilot(unittest.TestCase):
    def setUp(self):
        t=TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.f=Path(t.name)/"fixture.sqlite"
        p.install(self.f,(B,X))
    def bytes(self):
        return self.f.read_bytes()
    def record(self,case=B,value=PASS):
        return p.record(self.f,p.stage(self.f,case),value)
    def assert_separate(self,route=BR):
        d=p.card(self.f,route)
        self.assertEqual(d["automatic"],"自动回读未实测")
        self.assertEqual(d["review"],"人工验收未作出")
    def test_origin_match_unlocks_only_manual(self):
        self.assertEqual(self.record(),"recorded")
        self.assertIn("原号、状态和产物已人工对照",p.face(self.f,BR))
        self.assert_separate()
    def test_pending_has_no_automatic_or_review(self):
        p.stage(self.f,B)
        self.assertIn("本次等待人工核对",p.face(self.f,BR))
        self.assert_separate()
    def test_missing_field_stays_partial(self):
        self.record(value=PART)
        self.assertIn("部分字段待人工核对",p.face(self.f,BR))
    def test_unshown_status_or_artifact_stays_partial(self):
        self.record(value=p.Observation("match","not-shown","match"))
        self.assertIn("部分字段待人工核对",p.face(self.f,BR))
    def test_identifier_mismatch_does_not_claim_other_fields(self):
        self.record(value=MISMATCH)
        self.assertIn("本次对照不一致",p.face(self.f,BR))
        self.assert_separate()
    def test_wrong_id_and_matching_status_rejected(self):
        t=p.stage(self.f,B)
        before=self.bytes()
        self.assertEqual(p.record(self.f,t,p.Observation("unseen","match","unseen")),"invalid")
        self.assertEqual(self.bytes(),before)
    def test_a_matching_marker_does_not_hide_a_status_mismatch(self):
        t=p.stage(self.f,B)
        self.assertEqual(p.record(self.f,t,p.Observation("match","different","match")),"recorded")
        self.assertIn("本次对照不一致",p.face(self.f,BR))
        self.assert_separate()
    def test_mismatch_on_verified_origin_is_reported(self):
        self.record(value=p.Observation("match","match","different"))
        self.assertIn("本次对照不一致",p.face(self.f,BR))
    def test_all_three_not_present_even_after_revisit(self):
        self.record(value=p.Observation("unseen","unseen","unseen"))
        self.assertIn("部分字段待人工核对",p.face(self.f,BR))
        self.assert_separate()
    def test_exact_same_observation_idempotent(self):
        t=p.stage(self.f,B)
        p.record(self.f,t,PASS)
        before=self.bytes()
        self.assertEqual(p.record(self.f,t,PASS),"unchanged")
        self.assertEqual(self.bytes(),before)
    def test_conflicting_same_ticket_does_not_overwrite(self):
        t=p.stage(self.f,B)
        p.record(self.f,t,PART)
        before=self.bytes()
        self.assertEqual(p.record(self.f,t,PASS),"conflict")
        self.assertEqual(self.bytes(),before)
        self.assertIn("部分字段",p.face(self.f,BR))
    def test_second_screen_ticket_invalidates_first(self):
        a,b=p.stage(self.f,B),p.stage(self.f,B)
        before=self.bytes()
        self.assertEqual(p.record(self.f,a,PASS),"superseded")
        self.assertEqual(self.bytes(),before)
        self.assertEqual(p.record(self.f,b,PART),"recorded")
    def test_late_older_result_never_overwrites_newer(self):
        a,b=p.stage(self.f,B),p.stage(self.f,B)
        p.record(self.f,b,PART)
        self.assertEqual(p.record(self.f,a,PASS),"superseded")
        self.assertIn("部分字段",p.face(self.f,BR))
    def test_operation_uses_selected_owner_region_provider_epoch_and_ref(self):
        t=p.stage(self.f,B)
        for c in (replace(B,owner="wrong-owner"),replace(B,region="cn-app"),replace(B,epoch="other-epoch"),
                  replace(B,ref="other-ref"),replace(B,slot=X.slot)):
            with self.subTest(c=c):
                before=self.bytes()
                self.assertIsNone(p.stage(self.f,c))
                self.assertIn(p.record(self.f,replace(t,case=c),PASS),("wrong-selection","invalid"))
                self.assertEqual(self.bytes(),before)
    def test_swapped_leg_never_operates_even_with_same_nonce(self):
        t=p.stage(self.f,B)
        self.assertEqual(p.record(self.f,replace(t,case=X),NO_ID),"superseded")
        self.assertIn("所选记录待人工核对",p.face(self.f,XR))
    def test_revisit_after_success_requests_a_new_confirm(self):
        self.record()
        p.stage(self.f,B)
        self.assertIn("本次等待人工核对",p.face(self.f,BR))
        self.assertNotIn("已人工对照",p.face(self.f,BR))
    def test_revocation_clears_visible_record_and_pending_ticket(self):
        self.record()
        t=p.stage(self.f,B)
        self.assertTrue(p.clear(self.f,B))
        self.assertIsNone(p.face(self.f,BR))
        self.assertEqual(p.record(self.f,t,PASS),"wrong-selection")
        self.assertIsNotNone(p.face(self.f,XR))
    def test_reselection_requires_explicit_clear(self):
        new=replace(B,ref="choice-other",epoch="epoch-two")
        self.assertFalse(p.replace(self.f,B,new))
        self.assertTrue(p.clear(self.f,B))
        self.assertTrue(p.replace(self.f,B,new))
        self.assertIsNone(p.stage(self.f,B))
        self.assertIn("所选记录待人工核对",p.face(self.f,BR))
    def test_retired_epoch_cannot_become_current_again(self):
        new=replace(B,ref="choice-other",epoch="epoch-two")
        p.clear(self.f,B);p.replace(self.f,B,new);p.clear(self.f,new)
        self.assertFalse(p.replace(self.f,new,B))
    def test_xiaodou_manual_marker_never_fabricates_original_or_status(self):
        t=p.stage(self.f,X)
        self.assertEqual(p.record(self.f,t,PASS),"invalid")
        self.assertEqual(p.record(self.f,t,p.Observation("not-shown","match","match")),"invalid")
        self.assertEqual(p.record(self.f,t,NO_ID),"recorded")
        self.assertIn("人工交接已登记",p.face(self.f,XR))
        self.assertNotIn("原号、状态和产物",p.face(self.f,XR))
        self.assert_separate(XR)
    def test_separate_providers_do_not_spill_observations(self):
        b=p.stage(self.f,B);self.record(X,NO_ID)
        self.assertIn("等待",p.face(self.f,BR))
        self.assertEqual(p.record(self.f,b,PASS),"recorded")
        self.assertIn("人工交接已登记",p.face(self.f,XR))
    def test_read_paths_never_insert_or_adopt_query_preferences(self):
        self.record()
        before=self.bytes()
        for _ in range(3):
            self.assertIsNotNone(p.face(self.f,BR))
            self.assertIsNone(p.face(self.f,BR+"?review=accepted"))
            self.assertIsNone(p.face(self.f,"//"+BR.lstrip("/")))
        self.assertEqual(before,self.bytes())
    def test_user_data_or_credentials_are_not_accepted_as_evidence(self):
        t=p.stage(self.f,B)
        before=self.bytes()
        for v in (p.Observation("match","match","<script>"),
                  p.Observation("match","match","SECRET-test-plaintext"),
                  p.Observation("match","match",{"artifact":"raw text"}),
                  {"origin":"match","status":"match","artifact":"match"}):
            self.assertEqual(p.record(self.f,t,v),"invalid")
        self.assertEqual(before,self.bytes())
        html=p.face(self.f,BR)
        for label in (t.challenge,B.ref,B.owner,B.epoch,"raw text","SECRET"):
            self.assertNotIn(label,html)
    def test_two_same_attempt_writers_leave_one_non_overwritten_record(self):
        t=p.stage(self.f,B)
        with ThreadPoolExecutor(max_workers=2) as pool:
            a=list(pool.map(lambda v:p.record(self.f,t,v),[PASS,PART]))
        self.assertCountEqual(a,["recorded","conflict"])
        self.assert_separate()
    def test_strings_that_look_like_api_key_or_remote_receipt_do_not_enable_any_mode(self):
        t=p.stage(self.f,B)
        self.assertEqual(p.record(self.f,t,p.Observation("match","match","READONLY_KEY")),"invalid")
        self.assertEqual(p.CAPABILITIES["bailian"]["read_mode"],"manual")
        self.assertEqual(p.CAPABILITIES["xiaodou"]["read_mode"],"manual")
        self.assert_separate()
    def test_ticket_shape_is_fail_closed(self):
        t=p.stage(self.f,B)
        for forged in (replace(t,sequence=True),replace(t,challenge="<script>"),replace(t,sequence=2**64)):
            self.assertEqual(p.record(self.f,forged,PASS),"invalid")
        self.assertEqual(p.record(self.f,replace(t,challenge="f"*32),PASS),"superseded")
    def test_no_prefix_routing_with_same_slot(self):
        foreign=Path(self.f.parent)/"foreign.sqlite"
        p.install(foreign,(replace(B,provider="xiaodou",region="cn-app"),))
        self.assertIsNone(p.face(foreign,BR))
    def test_installed_rows_contain_only_selection_and_fixed_categorical_flags(self):
        self.record()
        with connect(self.f) as db:
            row=db.execute("SELECT origin,step,artifact FROM triage_slot WHERE slot=?",(B.slot,)).fetchone()
            cols={r[1] for r in db.execute("PRAGMA table_info(triage_slot)")}
        self.assertEqual(row,("match","match","match"))
        self.assertFalse({"password","secret","access_token","artifact_body","provider_task_id"} & cols)

class BoardIsolation(unittest.TestCase):
    def test_manual_new_card_cannot_touch_the_existing_readback_and_review(self):
        import json
        import fresh_board as existing
        import qianfan_readback as qf
        from test_fresh_board import F, ORIGINAL, OWNER, Q, packet, invoke
        with TemporaryDirectory() as t:
            f=Path(t)/"two-tables.sqlite"
            qf.install(f,Q)
            qf.receive(f,qf.issue(f,Q),Q,json.loads(F.read_text()))
            existing.install(f,ORIGINAL,Q)
            self.assertEqual(existing.receive(f,existing.issue(f,ORIGINAL),packet()),"fresh")
            self.assertTrue(existing.fixture_prior_pass(f,ORIGINAL))
            self.assertEqual(existing.receive(f,existing.issue(f,ORIGINAL),packet(403)),"permission")
            old=invoke(f)
            p.install(f,(B,X))
            self.assertEqual(p.record(f,p.stage(f,B),PASS),"recorded")
            self.assertEqual(p.record(f,p.stage(f,X),NO_ID),"recorded")
            self.assertEqual(old,invoke(f))
            self.assertTrue(p.clear(f,B))
            self.assertEqual(old,invoke(f))

if __name__=="__main__":
    unittest.main()
