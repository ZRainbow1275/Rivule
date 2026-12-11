from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from unittest import TestCase
import json

import make_demo as demo


def fixture():
    return json.loads((demo.HERE/'qianfan_fixture.json').read_text())


def report():
    return demo.render((demo.HERE/'template.html').read_text(), fixture())


class Inspect(HTMLParser):
    def __init__(self, page):
        super().__init__()
        self.tags = []
        self.feed(page)

    def handle_starttag(self, name, attrs):
        self.tags.append((name, dict(attrs)))


class Pilot(TestCase):
    def setUp(self):
        self.start = fixture()
        self.cases = {x[0]: x for x in demo.cases(self.start)}

    def red(self, name):
        return demo.rows(self.cases[name], self.start)

    def test_two_platforms_have_distinct_workflow_signals(self):
        a, q = self.red('verified')
        self.assertEqual(a[1:4], ('执行已结束', '原件一致', '待人工验收'))
        self.assertEqual(q[1:4], ('等待你补充', '尚无可审产物', '未开始'))

    def test_same_id_changed_artifact_blocks_only_its_own_review(self):
        a, q = self.red('changed')
        a0, q0 = self.red('verified')
        self.assertEqual(a[:2], a0[:2])
        self.assertEqual(a[2:4], ('产物变更，待核对', '暂停验收'))
        self.assertEqual(q, q0)

    def test_unreachable_and_foreign_are_not_new_dispatch(self):
        for name in ('unseen', 'foreign'):
            with self.subTest(name=name):
                a, q = self.red(name)
                a0, q0 = self.red('verified')
                self.assertEqual(a[0], a0[0])
                self.assertEqual(a[1:4], ('本次状态待核对','暂不展示','暂停验收'))
                self.assertEqual(q, q0)

    def test_ambiguous_qianfan_does_not_clear_previous_wait_or_cross_contaminate(self):
        a, q = self.red('q-ambiguous')
        self.assertEqual(q[1:4], ('上次等待补充，本次待核对', '暂不展示', '未开始'))
        self.assertEqual(a, self.red('verified')[0])

    def test_explicit_new_execution_evidence_does_not_imply_an_artifact(self):
        a, q = self.red('q-ended')
        self.assertEqual(q[1:4], ('执行已结束', '尚无可审产物', '未开始'))
        self.assertEqual(a, self.red('verified')[0])

    def test_interaction_is_native_and_no_network_or_storage_surface(self):
        page = report()
        tags = Inspect(page).tags
        self.assertEqual([p['id'] for n,p in tags if n=='details'], list(self.cases))
        self.assertEqual([p['id'] for n,p in tags if n=='details' and 'open' in p], ['verified'])
        self.assertEqual({p['name'] for n,p in tags if n=='details'}, {'trial'})
        self.assertEqual([n for n,_ in tags].count('summary'), 6)
        self.assertEqual(set(n for n,p in tags if n in {'form','input','a','script','iframe','button','img','link'}), set())
        self.assertFalse(any({'href','src','action'} & p.keys() for _,p in tags))
        self.assertEqual(page.count('新建派工 0'), 6)
        self.assertEqual(page.count('验收写入 0'), 6)
        self.assertEqual(page.count('外送 0'), 6)
        self.assertIn("default-src 'none'", page)

    def test_render_is_repeatable_and_never_leaks_raw_fixtures(self):
        def snapshot(value):
            return sha256(value.encode()).digest()
        self.assertEqual(snapshot(report()), snapshot(report()))
        for token in ('fixture-ali','fixture-workspace','demo-exec-',demo.A,demo.B,'请补城市'):
            self.assertNotIn(token, report())
        self.assertEqual(Path('witness.html').read_text(), report())
