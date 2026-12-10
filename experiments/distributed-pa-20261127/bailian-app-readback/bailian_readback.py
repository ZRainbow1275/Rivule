"""Offline mapping of Bailian Beijing application Responses GET; no transport."""
from dataclasses import dataclass
import hashlib
import json
import re

# This is the documented Agent/Workflow Responses API, not the model Task API.
FAMILY = 'bailian-app-responses-v2'
REGION = 'cn-beijing'
STATUSES = {
    'queued': 'queued', 'running': 'running', 'completed': 'provider-completed',
    'failed': 'provider-failed', 'cancelled': 'provider-cancelled',
}
TERMINAL = {'provider-completed', 'provider-failed', 'provider-cancelled'}
RANK = {'queued': 1, 'running': 2, **dict.fromkeys(TERMINAL, 3)}
KEY = re.compile(r'[A-Za-z0-9_-]{1,128}\Z')

@dataclass(frozen=True)
class Scope:
    family: str
    region: str
    workspace: str
    app: str
    principal: str
    grant: str

@dataclass(frozen=True)
class Original:
    scope: Scope
    response_id: str
    created_at: int

@dataclass(frozen=True)
class Capture:
    # All fields except body are trusted bridge context, not provider JSON or URL input.
    scope: Scope
    response_id: str
    http_status: int | None
    body: dict | None

@dataclass(frozen=True)
class Readback:
    state: str
    original: bool = False
    execution: str | None = None
    digest: str | None = None
    # The read-only path does not authorize review, another run, or external notifications.
    review: str = 'not-reviewed'
    can_resubmit: bool = False

def _valid_scope(s):
    return isinstance(s, Scope) and s.family==FAMILY and s.region==REGION and all(
        isinstance(x,str) and KEY.fullmatch(x) for x in (s.workspace,s.app,s.principal,s.grant))

def _valid_original(o):
    return isinstance(o,Original) and _valid_scope(o.scope) and (
        isinstance(o.response_id,str) and KEY.fullmatch(o.response_id)) and (
        type(o.created_at) is int and o.created_at>0)

def get_path(approved_scope, original):
    """Relative path only, from a pinned scoped receipt. No secrets or network."""
    if approved_scope != getattr(original,'scope',None) or not _valid_original(original):
        return None
    return f'/api/v2/apps/agent/{original.scope.app}/compatible-mode/v1/responses/{original.response_id}'

def _text_digest(output):
    # Only plain completed assistant text is in scope. Never fetch annotations, URLs, or files.
    # Positional JSON boundaries preserve differences between split text/messages.
    if not isinstance(output,list) or not output or len(output)>32:
        return None
    messages=[]; size=0; any_text=False
    for msg in output:
        if (not isinstance(msg,dict) or msg.get('type')!='message'
            or msg.get('role')!='assistant' or msg.get('status')!='completed'):
            return None
        chunks=msg.get('content')
        if not isinstance(chunks,list) or not chunks or len(chunks)>64:
            return None
        texts=[]
        for chunk in chunks:
            if not isinstance(chunk,dict) or chunk.get('type')!='output_text' or chunk.get('annotations',[])!=[]:
                return None
            v=chunk.get('text')
            if not isinstance(v,str) or len(v)>32768:
                return None
            try:
                size+=len(v.encode('utf-8'))
            except UnicodeEncodeError:
                return None
            if size>65536:
                return None
            texts.append(v); any_text=any_text or bool(v.strip())
        messages.append(texts)
    if not any_text:
        return None
    canonical=json.dumps(messages,ensure_ascii=False,separators=(',',':')).encode('utf-8')
    return hashlib.sha256(b'rivule:bailian:ordered-output-text:v1\0'+canonical).hexdigest()

def project(approved_scope, original, readbacks):
    """Pure, in-order replay. Reuse only with records from the exact same grant and connector.
    A missing/blocked GET never changes the acceptance of a pinned original.
    """
    if not _valid_scope(approved_scope):
        return Readback('unavailable')
    if original is None:
        return Readback('waiting-for-original-id')
    if get_path(approved_scope,original) is None:
        return Readback('unavailable')
    execution=digest=None; stale=False; conflicting=False; changed=False
    for cap in readbacks:
        if not isinstance(cap,Capture) or cap.scope!=approved_scope or cap.response_id!=original.response_id:
            # Not part of the selected history; ignore, rather than borrow.
            continue
        stale=True
        if type(cap.http_status) is not int or cap.http_status!=200 or not isinstance(cap.body,dict):
            continue
        body=cap.body
        if (body.get('object')!='response' or body.get('id')!=original.response_id
            or type(body.get('created_at')) is not int or body['created_at']!=original.created_at):
            continue
        state=body.get('status')
        if not isinstance(state,str) or state not in STATUSES:
            continue
        next_state=STATUSES[state]
        if execution in TERMINAL and next_state in TERMINAL and execution!=next_state:
            conflicting=True
        if execution and RANK[next_state]<RANK[execution]:
            continue
        if conflicting:
            continue
        execution=next_state
        stale=False
        if execution=='provider-completed':
            next_digest=_text_digest(body.get('output'))
            if next_digest is None:
                stale=True
            elif digest is not None and digest!=next_digest:
                changed=True
            else:
                digest=next_digest
    if conflicting:
        return Readback('readback-conflict',True)
    if changed:
        return Readback('artifact-changed',True,execution)
    if execution=='provider-completed' and digest is None:
        return Readback('output-needs-check',True,execution)
    if execution is None or stale:
        return Readback('original-readback-unconfirmed',True,execution) # no stale artifact exposed as current
    return Readback('original-status',True,execution,digest)
