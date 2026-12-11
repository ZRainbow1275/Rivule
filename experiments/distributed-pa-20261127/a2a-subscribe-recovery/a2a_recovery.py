"""Offline A2A 1.0 subscription handoff. No client, dispatch or write methods."""
from dataclasses import dataclass
from typing import Callable, Literal, Protocol

LABELS = {
    "submitted": "已提交",
    "working": "工作中",
    "input-required": "等待你补充",
    "auth-required": "等待授权",
    "completed": "执行已完成",
    "failed": "执行失败",
    "canceled": "已取消",
    "rejected": "已拒绝",
}
TERMINAL = {"completed", "failed", "canceled", "rejected"}
ArtifactReview = Literal["无验收记录", "你曾验收通过", "产物已撤回"]


@dataclass(frozen=True)
class Binding:
    # All identities come from the trusted local original-task receipt.
    owner: str
    workspace: str
    grant_epoch: str
    source: str
    tenant: str
    original_id: str
    context_id: str


@dataclass(frozen=True)
class Task:
    origin: Binding  # stamped by trusted connection wrapper, not inferred from a title
    state: str


@dataclass(frozen=True)
class SubscribeResult:
    first: Task | None = None
    error: str | None = None


@dataclass(frozen=True)
class BoardRow:
    execution: str
    review: ArtifactReview


class ReadOnly(Protocol):
    def get_task(self, origin: Binding) -> Task | None: ...
    def subscribe_first(self, origin: Binding) -> SubscribeResult: ...


def recover(original: Binding, adapter: ReadOnly, still_current: Callable[[Binding], bool],
            review: ArtifactReview) -> BoardRow | None:
    """Recheck the same grant and local request generation before and after I/O.

    still_current is supplied by the trusted caller: it checks grant/identity,
    exact scope, and the local board refresh generation. None is not a visible row.
    Store neither provider event bodies nor capabilities in this projection.
    """
    def alive() -> bool:
        try:
            return still_current(original) is True
        except Exception:
            return False

    def state(obj) -> str | None:
        if type(obj) is Task and obj.origin == original and type(obj.state) is str:
            if obj.state in LABELS:
                return obj.state
        return None

    def read_once(callback):
        if not alive():
            return None
        try:
            return callback(original)
        except Exception:
            return None

    if not alive():
        return None
    initial = state(read_once(adapter.get_task))
    if not alive():
        return None
    result = initial
    if initial is not None and initial not in TERMINAL:
        response = read_once(adapter.subscribe_first)
        if not alive():
            return None
        result = None
        if type(response) is SubscribeResult:
            if response.error is None:
                result = state(response.first)
            elif response.error == "UnsupportedOperationError" and response.first is None:
                # This error alone tells us neither outcome nor streaming support.
                result = state(read_once(adapter.get_task))
    if not alive():
        return None
    return BoardRow(LABELS.get(result, "原任务状态未核验"), review)
