import dataclasses
import unittest
from bailian_readback import Capture, FAMILY, Original, REGION, Scope, get_path, project

S=Scope(FAMILY,REGION,'fixture-workspace','fixture-app','fixture-reader','fixture-grant-1')
O=Original(S,'fixture-response-id',42)
def message(*chunks):
    return {'type':'message','status':'completed','role':'assistant','content':[
        {'type':'output_text','text':s,'annotations':[]} for s in chunks]}
def capture(status,output=None,scope=S,id=O.response_id,created_at=42,http=200):
    return Capture(scope,id,http,{'object':'response','id':id,'created_at':created_at,'status':status,'output':output})
def read(*captures,scope=S,original=O):
    return project(scope,original,captures)

class BailianReadback(unittest.TestCase):
    def test_path_is_get_only_and_exact_original(self):
        self.assertEqual(get_path(S,O),'/api/v2/apps/agent/fixture-app/compatible-mode/v1/responses/fixture-response-id')
        self.assertIsNone(get_path(S,dataclasses.replace(O,response_id='../../other')))
        self.assertIsNone(get_path(dataclasses.replace(S,app='fixture-other'),O))

    def test_no_provider_id_no_read_or_retry(self):
        self.assertIsNone(get_path(S,None))
        for c in (capture('running'),capture('failed',http=404),capture('completed',[message('示例结果')])):
            v=read(c,original=None)
            self.assertEqual(v.state,'waiting-for-original-id')
            self.assertFalse(v.original or v.can_resubmit)

    def test_wrong_route_workspace_subject_grant_api_or_region_hide(self):
        for k,v in [('region','cn-shanghai'),('family','model-tasks'),('workspace','another'),('app','another'),
                    ('principal','another'),('grant','new-grant')]:
            other=dataclasses.replace(S,**{k:v})
            with self.subTest(k=k):
                self.assertEqual(read(capture('running'),scope=other).state,'unavailable')
                self.assertEqual(read(capture('completed',[message('错源')],scope=other)).state,'original-readback-unconfirmed')
                self.assertIsNone(get_path(other,O))

    def test_response_id_and_creation_epoch_must_match(self):
        body=capture('completed',[message('样稿')])
        for item in (capture('completed',[message('其他')],id='other'),capture('completed',[message('其他')],created_at=43),
                     dataclasses.replace(body,body={**body.body,'id':'other'}),
                     dataclasses.replace(body,body={**body.body,'object':'task'}),
                     dataclasses.replace(body,body={**body.body,'created_at':42.0})):
            self.assertEqual(read(item).state,'original-readback-unconfirmed')
            self.assertIsNone(read(item).digest)

    def test_empty_timeout_and_denied_are_not_submission_refusal(self):
        for code in (None,204,302,401,403,404,410,429,500,503):
            with self.subTest(code=code):
                p=read(capture('running'),capture('failed',http=code))
                self.assertEqual((p.state,p.original,p.execution,p.can_resubmit),
                                 ('original-readback-unconfirmed',True,'running',False))

    def test_same_original_can_recover_after_reconnect(self):
        a,b=capture('queued'),capture('completed',[message('非敏感离线样例')])
        p=read(a,capture('running',http=404),b)
        self.assertEqual(p,read(a,b))
        self.assertEqual((p.state,p.execution,p.review,p.can_resubmit),('original-status','provider-completed','not-reviewed',False))
        self.assertEqual(len(p.digest),64)

    def test_failed_and_cancelled_are_already_accepted_original_tasks(self):
        for s in ('failed','cancelled'):
            p=read(capture('queued'),capture(s))
            self.assertEqual((p.state,p.execution,p.original,p.can_resubmit),
                             ('original-status','provider-'+s,True,False))

    def test_stale_lower_state_never_regresses_terminal(self):
        result=capture('completed',[message('原稿')])
        last=read(result,capture('running'))
        self.assertEqual(last.execution,'provider-completed')
        self.assertEqual(last.state,'original-readback-unconfirmed')
        self.assertIsNone(last.digest)
        self.assertEqual(read(result,capture('running'),result),read(result))

    def test_conflicting_terminals_hold_original_and_hide_artifact(self):
        result=capture('completed',[message('原稿')])
        p=read(result,capture('cancelled'),result)
        self.assertEqual((p.state,p.original,p.digest,p.can_resubmit),('readback-conflict',True,None,False))

    def test_unsupported_structure_or_empty_result_is_not_artifact(self):
        weird=message('正文');weird['content'][0]['annotations']=[{'url':'https://example.invalid/never-fetch'}]
        for fmt in (None,[],[message(' ')],[weird],[{'type':'tool_call'}],[message('X'*32769)], [message('\ud800')]):
            p=read(capture('completed',fmt))
            self.assertEqual((p.state,p.digest,p.review),('output-needs-check',None,'not-reviewed'))

    def test_fingerprint_keeps_boundaries_and_ignores_untrusted_metadata(self):
        a=capture('completed',[message('甲','乙')])
        b=capture('completed',[message('甲乙')])
        c=capture('completed',[message('甲'),message('乙')])
        self.assertEqual(len({read(a).digest,read(b).digest,read(c).digest}),3)
        noisy=dataclasses.replace(a,body={**a.body,'metadata':{'approval':'passed'},'request_id':'changed'})
        self.assertEqual(read(a),read(noisy))
        self.assertEqual(read(a,noisy).review,'not-reviewed')

    def test_changed_completed_artifact_waits_for_review(self):
        a=capture('completed',[message('甲')])
        b=capture('completed',[message('乙')])
        p=read(a,b,a)
        self.assertEqual((p.state,p.digest,p.review,p.can_resubmit),('artifact-changed',None,'not-reviewed',False))

    def test_lookup_leaks_no_body_or_signed_annotations(self):
        p=read(capture('completed',[message('秘密样例')]))
        self.assertNotIn('秘密样例',repr(p))
        self.assertEqual(set(dataclasses.asdict(p)),{'state','original','execution','digest','review','can_resubmit'})

if __name__=='__main__':
    unittest.main()
