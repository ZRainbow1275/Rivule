"""Read-only experimental verifier for Bailian compatible Agents artifacts."""
from dataclasses import dataclass
from hashlib import sha256
from hmac import compare_digest

KIND = "agent.session.artifact"


@dataclass(frozen=True)
class Scope:
    account: str
    workspace: str
    region: str
    session_id: str
    environment_id: str


@dataclass(frozen=True)
class Pin:
    scope: Scope
    turn_id: str
    artifact_id: str
    path: str
    expected_sha256: str | None


@dataclass(frozen=True)
class Result:
    status: str
    reason: str
    observed_sha256: str | None = None


class Pending(Exception):
    pass


def required(test, reason):
    if not test:
        raise Pending(reason)


def identity(row):
    required(isinstance(row, dict), "bad-metadata")
    keys = ("id", "session_id", "environment_id", "turn_id", "path")
    values = tuple(row.get(k) for k in keys)
    required(row.get("object") == KIND and
             all(isinstance(v, str) and v for v in values), "bad-metadata")
    length = row.get("size_bytes")
    required(type(length) is int and length >= 0, "bad-metadata")
    return (*values, length)


def verify(pin, reader, *, max_pages=8, max_bytes=32 * 1024 * 1024):
    """Reader is locally bound to an authorized scope; only GET-like methods exist.

    The expected digest is from a separate trusted manifest, not the response.
    A verified result authenticates file bytes, not task execution or acceptance.
    """
    try:
        required(type(max_pages) is int and 0 < max_pages <= 100 and
                 type(max_bytes) is int and 0 <= max_bytes <= 256 * 1024 * 1024,
                 "bad-budget")
        required(all(isinstance(v, str) and v for v in (
            pin.scope.account, pin.scope.workspace, pin.scope.region,
            pin.scope.session_id, pin.scope.environment_id,
            pin.turn_id, pin.artifact_id, pin.path)), "bad-pin")
        expected = pin.expected_sha256
        required(expected is None or (isinstance(expected, str) and
                 len(expected) == 64 and all(c in "0123456789abcdef" for c in expected)),
                 "bad-digest-pin")
        required(reader.scope == pin.scope, "wrong-reader-scope")
        wanted = (pin.artifact_id, pin.scope.session_id, pin.scope.environment_id,
                  pin.turn_id, pin.path)
        cursor = None
        seen = set()
        found = None
        for _ in range(max_pages):
            code, page = reader.list_page(after=cursor, limit=100, order="desc")
            required(code == 200, "list-http")
            required(isinstance(page, dict) and page.get("object") == "list" and
                     isinstance(page.get("data"), list) and len(page["data"]) <= 100 and
                     type(page.get("has_more")) is bool, "bad-page")
            rows = [identity(row) for row in page["data"]]
            required(page.get("first_id") == (rows[0][0] if rows else None) and
                     page.get("last_id") == (rows[-1][0] if rows else None), "bad-page-cursor")
            required(bool(rows) or not page["has_more"], "bad-page-cursor")
            for row in rows:
                required(row[1:3] == wanted[1:3], "list-scope-mismatch")
                required(row[0] not in seen, "duplicate-artifact-id")
                seen.add(row[0])
                if row[0] == pin.artifact_id:
                    required(row[:5] == wanted, "wrong-version-lineage")
                    found = row
            if not page["has_more"]:
                break
            cursor = page["last_id"]
        else:
            raise Pending("pagination-budget")
        required(found is not None, "original-version-missing")
        code, meta = reader.get_metadata(pin.artifact_id)
        required(code == 200, "metadata-http")
        required(identity(meta) == found, "metadata-changed")
        required(found[-1] <= max_bytes, "file-budget")
        code, mime, chunks = reader.get_content(pin.artifact_id)
        required(code == 200 and isinstance(mime, str) and
                 mime.strip().lower() == "application/octet-stream", "content-response")
        h = sha256()
        count = 0
        for chunk in chunks:
            required(isinstance(chunk, bytes) and bool(chunk), "bad-binary-chunk")
            count += len(chunk)
            required(count <= found[-1], "file-length")
            h.update(chunk)
        required(count == found[-1], "file-length")
        digest = h.hexdigest()
        if expected is None:
            return Result("pending", "no-independent-digest", digest)
        if not compare_digest(expected, digest):
            return Result("pending", "digest-mismatch", digest)
        return Result("verified", "exact-version-and-bytes", digest)
    except Pending as exc:
        return Result("pending", str(exc))
    except (OSError, TimeoutError):
        return Result("pending", "read-interrupted")
