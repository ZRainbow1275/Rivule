from dataclasses import fields, replace
from unittest import TestCase
from a2a_recovery import Binding, Task, SubscribeResult, BoardRow, recover

ORIGIN = Binding("fixture-owner", "fixture-board", "epoch-a", "fixture-pa",
                 "tenant-a", "task-a", "context-a")
REVIEW = "你曾验收通过"
UNVERIFIED = BoardRow("原任务状态未核验", REVIEW)
UNSUPPORTED = SubscribeResult(error="UnsupportedOperationError")


class Fake:
    def __init__(self, initial=Task(ORIGIN, "working"), response=UNSUPPORTED,
                 fallback=Task(ORIGIN, "completed")):
        self.sequence = {"get": [initial, fallback], "subscribe": [response]}
        self.calls = []
        self.active = True

    def pop(self, tag, origin):
        self.calls.append((tag, origin))
        assert origin == ORIGIN
        item = self.sequence[tag].pop(0)
        if callable(item):
            return item()
        if isinstance(item, Exception):
            raise item
        return item

    def get_task(self, origin):
        return self.pop("get", origin)

    def subscribe_first(self, origin):
        return self.pop("subscribe", origin)


class Recovery(TestCase):
    def run_case(self, fake, expected, calls, gate=None, review=REVIEW):
        if gate is None:
            gate = lambda scope: scope == ORIGIN and fake.active
        self.assertEqual(recover(ORIGIN, fake, gate, review), expected)
        self.assertEqual(fake.calls, [(name, ORIGIN) for name in calls])

    def test_terminal_race_reads_original_once(self):
        self.run_case(Fake(), BoardRow("执行已完成", REVIEW), ["get", "subscribe", "get"])

    def test_no_stream_still_working(self):
        self.run_case(Fake(fallback=Task(ORIGIN, "working")), BoardRow("工作中", REVIEW),
                      ["get", "subscribe", "get"])

    def test_no_stream_now_needs_input_or_auth(self):
        for state, label in (("input-required", "等待你补充"), ("auth-required", "等待授权")):
            with self.subTest(state=state):
                self.run_case(Fake(fallback=Task(ORIGIN, state)), BoardRow(label, REVIEW),
                              ["get", "subscribe", "get"])

    def test_non_success_terminal_states_keep_review_separate(self):
        for state, label in (("failed", "执行失败"), ("canceled", "已取消"), ("rejected", "已拒绝")):
            with self.subTest(state=state):
                self.run_case(Fake(fallback=Task(ORIGIN, state)), BoardRow(label, REVIEW),
                              ["get", "subscribe", "get"])

    def test_terminal_initial_is_final_without_subscribe(self):
        self.run_case(Fake(initial=Task(ORIGIN, "completed")), BoardRow("执行已完成", REVIEW), ["get"])

    def test_stream_current_snapshot_supersedes_prior_read(self):
        self.run_case(Fake(response=SubscribeResult(first=Task(ORIGIN, "input-required"))),
                      BoardRow("等待你补充", REVIEW), ["get", "subscribe"])

    def test_first_event_is_a_task_not_an_artifact_or_status_update(self):
        self.run_case(Fake(response=SubscribeResult(first={"kind": "artifact-update"})),
                      UNVERIFIED, ["get", "subscribe"])

    def test_status_not_in_pinned_protocol(self):
        self.run_case(Fake(fallback=Task(ORIGIN, "done")), UNVERIFIED, ["get", "subscribe", "get"])

    def test_wrong_binding_on_fallback(self):
        for f in fields(ORIGIN):
            with self.subTest(field=f.name):
                wrong = replace(ORIGIN, **{f.name: "same-title-different-scope"})
                self.run_case(Fake(fallback=Task(wrong, "completed")), UNVERIFIED,
                              ["get", "subscribe", "get"])

    def test_wrong_binding_on_first_event_does_not_fallback(self):
        wrong = replace(ORIGIN, original_id="wrong")
        self.run_case(Fake(response=SubscribeResult(first=Task(wrong, "completed"))),
                      UNVERIFIED, ["get", "subscribe"])

    def test_wrong_initial_not_subscribed(self):
        wrong = replace(ORIGIN, tenant="wrong")
        self.run_case(Fake(initial=Task(wrong, "working")), UNVERIFIED, ["get"])

    def test_missing_or_unavailable_original(self):
        for result in (None, TimeoutError("not shown")):
            self.run_case(Fake(fallback=result), UNVERIFIED, ["get", "subscribe", "get"])

    def test_other_subscription_error_not_treated_as_unsupported(self):
        self.run_case(Fake(response=SubscribeResult(error="TaskNotFoundError")),
                      UNVERIFIED, ["get", "subscribe"])

    def test_unsupported_with_conflicting_event_is_not_valid_error(self):
        self.run_case(Fake(response=SubscribeResult(first=Task(ORIGIN, "completed"),
                      error="UnsupportedOperationError")), UNVERIFIED, ["get", "subscribe"])

    def test_transport_exception_is_not_success_or_fallback(self):
        self.run_case(Fake(response=TimeoutError("not shown")), UNVERIFIED, ["get", "subscribe"])

    def test_denied_or_ambiguous_grant_does_not_read(self):
        for grant in (False, None, 1):
            self.run_case(Fake(), None, [], lambda _: grant)

    def test_revoked_in_subscribe_has_no_fallback(self):
        f = Fake()
        def revoke():
            f.active = False
            return UNSUPPORTED
        f.sequence["subscribe"] = [revoke]
        self.run_case(f, None, ["get", "subscribe"])

    def test_new_refresh_retires_old_response(self):
        f = Fake()
        tag = {"generation": 8}
        def advance():
            tag["generation"] = 9
            return Task(ORIGIN, "completed")
        f.sequence["get"][1] = advance
        self.run_case(f, None, ["get", "subscribe", "get"], lambda _: tag["generation"] == 8)

    def test_withdrawn_artifact_not_reopened_on_execution_completion(self):
        self.run_case(Fake(), BoardRow("执行已完成", "产物已撤回"), ["get", "subscribe", "get"],
                      review="产物已撤回")
