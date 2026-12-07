import unittest
from dataclasses import replace
from hashlib import sha256

from artifact_readback import KIND, Pin, Scope, verify

SCOPE = Scope("fixture-account", "fixture-workspace", "cn-beijing", "sesn_fixture",
              "ccarenv_fixture")
PATH = "/workspace/outputs/report.bin"
RAW = bytes((0, 255, 128, 10))
PIN = Pin(SCOPE, "turn_current", "artifact_current", PATH, sha256(RAW).hexdigest())


def row(id=PIN.artifact_id, turn=PIN.turn_id, size=len(RAW), **extra):
    return dict(id=id, object=KIND, turn_id=turn, path=PATH, size_bytes=size,
                session_id=SCOPE.session_id, environment_id=SCOPE.environment_id) | extra


def page(*rows, more=False):
    ids = [r["id"] for r in rows]
    return dict(object="list", data=list(rows), has_more=more,
                first_id=ids[0] if ids else None, last_id=ids[-1] if ids else None)


OLD = row("artifact_old", "turn_old")
CURRENT = row()
NEWER = row("artifact_newer", "turn_later")


class Reader:
    def __init__(self, *, pages=None, metadata=(200, CURRENT),
                 content=(200, "application/octet-stream", (RAW[:2], RAW[2:])),
                 scope=SCOPE):
        self.scope, self.metadata, self.content = scope, metadata, content
        self.pages = {None: (200, page(NEWER, more=True)),
                      NEWER["id"]: (200, page(CURRENT, OLD))} if pages is None else pages
        self.calls = []

    def list_page(self, *, after, limit, order):
        self.calls.append(("GET list", after, limit, order))
        return self.pages[after]

    def get_metadata(self, id):
        self.calls.append(("GET metadata", id))
        return self.metadata

    def get_content(self, id):
        self.calls.append(("GET content", id))
        return self.content


class Readback(unittest.TestCase):
    def test_exact_id_only_not_same_path_or_latest(self):
        client = Reader()
        proof = verify(PIN, client)
        self.assertEqual(proof.status, "verified")
        self.assertEqual(proof.observed_sha256, PIN.expected_sha256)
        self.assertEqual(client.calls, [
            ("GET list", None, 100, "desc"),
            ("GET list", NEWER["id"], 100, "desc"),
            ("GET metadata", PIN.artifact_id),
            ("GET content", PIN.artifact_id),
        ])

    def test_listing_boundaries(self):
        cases = [
            ("old only", {None: (200, page(OLD))}, "original-version-missing"),
            ("empty", {None: (200, page())}, "original-version-missing"),
            ("not enabled", {None: (404, {})}, "list-http"),
            ("missing later page", {None: (200, page(CURRENT, more=True)),
                PIN.artifact_id: (404, {})}, "list-http"),
            ("duplicates", {None: (200, page(CURRENT, more=True)),
                PIN.artifact_id: (200, page(CURRENT))}, "duplicate-artifact-id"),
            ("wrong cursor", {None: (200, page(CURRENT) | {"last_id": "artifact_other"})},
                "bad-page-cursor"),
            ("empty but more", {None: (200, page(more=True))}, "bad-page-cursor"),
            ("wrong turn", {None: (200, page(row(turn="turn_other")))}, "wrong-version-lineage"),
            ("wrong path", {None: (200, page(row(path="other")))}, "wrong-version-lineage"),
            ("wrong env", {None: (200, page(row(environment_id="other")))}, "list-scope-mismatch"),
            ("wrong session", {None: (200, page(row(session_id="other")))}, "list-scope-mismatch"),
        ]
        for name, pages, reason in cases:
            with self.subTest(name=name):
                client = Reader(pages=pages)
                proof = verify(PIN, client)
                self.assertEqual((proof.status, proof.reason), ("pending", reason))
                self.assertTrue(all(c[0] == "GET list" for c in client.calls))

    def test_page_cap(self):
        self.assertEqual(verify(PIN, Reader(), max_pages=1).reason, "pagination-budget")

    def test_account_workspace_region_must_match_before_read(self):
        for key in ("account", "workspace", "region", "session_id", "environment_id"):
            with self.subTest(key=key):
                client = Reader(scope=replace(SCOPE, **{key: "other"}))
                self.assertEqual(verify(PIN, client).reason, "wrong-reader-scope")
                self.assertEqual(client.calls, [])

    def test_metadata_disagreement_never_fetches_bytes(self):
        for metadata, reason in [((404, {}), "metadata-http"),
                                  ((200, OLD), "metadata-changed"),
                                  ((200, row(size=3)), "metadata-changed")]:
            with self.subTest(reason=reason):
                client = Reader(metadata=metadata)
                self.assertEqual(verify(PIN, client).reason, reason)
                self.assertFalse(any(c[0] == "GET content" for c in client.calls))

    def test_download_failures_and_same_length_wrong_bytes(self):
        for body, reason in [
            ((404, "application/json", (b"{}",)), "content-response"),
            ((200, "application/json", (b"oops",)), "content-response"),
            ((206, "application/octet-stream", (RAW,)), "content-response"),
            ((200, "application/octet-stream", (RAW[:3],)), "file-length"),
            ((200, "application/octet-stream", (RAW, b"a")), "file-length"),
            ((200, "application/octet-stream", (b"", RAW)), "bad-binary-chunk"),
            ((200, "application/octet-stream", ("text",)), "bad-binary-chunk"),
            ((200, "application/octet-stream", (b"oops",)), "digest-mismatch"),
        ]:
            with self.subTest(reason=reason):
                result = verify(PIN, Reader(content=body))
                self.assertEqual((result.status, result.reason), ("pending", reason))

    def test_stream_drop_changes_only_artifact_status(self):
        def cut():
            yield RAW[:1]
            raise ConnectionResetError
        client = Reader(content=(200, "application/octet-stream", cut()))
        self.assertEqual(verify(PIN, client).reason, "read-interrupted")
        self.assertEqual(sum(c[0] == "GET content" for c in client.calls), 1)

    def test_digest_not_invented(self):
        result = verify(replace(PIN, expected_sha256=None), Reader())
        self.assertEqual((result.status, result.reason), ("pending", "no-independent-digest"))
        self.assertEqual(result.observed_sha256, PIN.expected_sha256)

    def test_size_budget_before_download(self):
        client = Reader()
        self.assertEqual(verify(PIN, client, max_bytes=3).reason, "file-budget")
        self.assertEqual(client.calls[-1][0], "GET metadata")

    def test_explicit_zero_length_and_independent_hash(self):
        # Synthetic format test. Provider publication of empty files is unverified.
        empty = row(size=0)
        client = Reader(pages={None: (200, page(empty))}, metadata=(200, empty),
                        content=(200, "application/octet-stream", ()))
        self.assertEqual(verify(replace(PIN, expected_sha256=sha256(b"").hexdigest()),
                                client, max_bytes=0).status, "verified")


if __name__ == "__main__":
    unittest.main()
