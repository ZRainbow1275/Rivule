"""Generate UI signals from the already tested, disconnected file verifier."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]).resolve(strict=True)))
from artifact_readback import verify
from test_artifact_readback import PIN, Reader, OLD, page

cases = (
    ("same-path-old", Reader(pages={None: (200, page(OLD))})),
    ("wrong-bytes", Reader(content=(200, "application/octet-stream", (b"oops",)))),
    ("pinned-version", Reader()),
)
print(json.dumps({
    label: {"status": (result := verify(PIN, reader)).status, "reason": result.reason}
    for label, reader in cases
}))
