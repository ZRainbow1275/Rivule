"""Emit a deterministic trace; no original data, bearer keys or remote APIs."""
from dataclasses import replace
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import pilot_triage as p
from test_pilot_triage import B, X, BR, XR, PASS, PART, NO_ID

def trace(path):
    rows=[]
    p.install(path,(B,X))
    def step(name, outcome):
        before=path.read_bytes()
        b,x=p.card(path,BR),p.card(path,XR)
        for route in (BR,XR):
            p.face(path,route)
        assert path.read_bytes()==before
        rows.append(dict(stage=name,result=outcome,bailian=b,xiaodou=x))
    step("选定各自的合成记录","两边待人工核对")
    old=p.stage(path,B)
    now=p.stage(path,B)
    step("核对时少了产物",p.record(path,now,PART))
    step("较早完整结果姗姗来迟",p.record(path,old,PASS))
    step("小豆登记本人提供的交接标记",p.record(path,p.stage(path,X),NO_ID))
    step("新一次三项核对俱全",p.record(path,p.stage(path,B),PASS))
    assert p.clear(path,B)
    step("收回本次选择","百炼卡隐藏")
    new=replace(B,ref="choice-new",epoch="epoch-two")
    assert p.replace(path,B,new)
    step("另选一条记录","不继承原有人工结果")
    return rows

if __name__=="__main__":
    with TemporaryDirectory() as d:
        print(json.dumps(trace(Path(d)/"fixture.sqlite"),ensure_ascii=False,indent=2))
