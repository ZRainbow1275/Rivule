"""Cold proof that includes all former checks and both pilot trace versions."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import unittest
from pilot_trace import trace as pilot
from record_evidence import trace as prior

here=Path(__file__).resolve().parent
lines=(here/"pilot-prior.tsv").read_text().splitlines()
assert len(lines)==55,"55 inherited leaves required"
seen=set()
for line in lines:
    sha,name,path=line.split("\t")
    assert name not in seen and Path(name).name==name
    seen.add(name)
    assert sha256((here/name).read_bytes()).hexdigest()==sha,name
suite=unittest.defaultTestLoader.discover(str(here))
assert suite.countTestCases()==295,suite.countTestCases()
r=unittest.TextTestRunner().run(suite)
assert r.wasSuccessful() and r.testsRun==295 and not r.skipped
with TemporaryDirectory() as d:
    for name,run in (("pilot-trace.json",pilot),("trace.json",prior)):
        data=json.dumps(run(Path(d)/(name+".sqlite")),ensure_ascii=False,indent=2)+"\n"
        assert (here/name).read_text()==data,name
        print(name,sha256(data.encode()).hexdigest())
print("55 inherited leaves, 295 tests, two exact observable traces.")
