"""Offline reproducibility gate: refusing to silently skip older lab tests."""
import hashlib
import pathlib
import sys
import unittest

from record_evidence import trace
from tempfile import TemporaryDirectory
import json

here=pathlib.Path(__file__).resolve().parent
records=(here/"prior-files.tsv").read_text().splitlines()
if len(records)!=47:
    raise SystemExit("Expected all 47 previous files")
names=set()
for row in records:
    digest, name, repo_path=row.split("\t")
    if name in names or pathlib.Path(name).name!=name:
        raise SystemExit("Non-unique or non-local snapshot file")
    names.add(name)
    if hashlib.sha256((here/name).read_bytes()).hexdigest()!=digest:
        raise SystemExit("Prior file mismatch: "+name)
suite=unittest.defaultTestLoader.discover(str(here))
if suite.countTestCases()!=266:
    raise SystemExit(f"Expected 266 tests, found {suite.countTestCases()}")
result=unittest.TextTestRunner(verbosity=1).run(suite)
if not result.wasSuccessful() or result.testsRun!=266 or result.skipped:
    raise SystemExit("Incomplete test replay")
with TemporaryDirectory() as d:
    proof=json.dumps(trace(pathlib.Path(d)/"fixture.sqlite"),ensure_ascii=False,indent=2)+"\n"
    if (here/"trace.json").read_text()!=proof:
        raise SystemExit("Observable trace differs")
print("47 prior files, 266 tests, identical projection trace.")
