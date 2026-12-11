"""Emit a small deterministic trace from the actual two-card SQLite projection."""
from dataclasses import replace
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import fresh_board as lab
import qianfan_readback as qf
from test_fresh_board import F, ORIGINAL, OWNER, Q, packet, invoke


def trace(path):
    cases=[]
    raw=json.loads(F.read_text())
    qf.install(path,Q)
    qf.receive(path,qf.issue(path,Q),Q,raw)
    lab.install(path,ORIGINAL,Q)

    def take(label, reply):
        before=path.read_bytes()
        left,right=invoke(path),invoke(path,"/tablet")
        assert left==right and left[0]=="200 OK" and path.read_bytes()==before
        cases.append({"步骤":label,"写入结果":reply,"两端一致":True,"读取写入":0,**lab.view(path,OWNER)})

    assert lab.receive(path,lab.issue(path,ORIGINAL),packet())=="fresh"
    assert lab.fixture_prior_pass(path,ORIGINAL)
    take("已验收的一版产物","初始验收记录")
    delayed=lab.issue(path,ORIGINAL)
    current=lab.issue(path,ORIGINAL)
    take("打开已选原单，开始下一次只读核验","尚未收到回执")
    take("最新回读返回 403",lab.receive(path,current,packet(403)))
    before=path.read_bytes()
    take("旧成功回包迟到",lab.receive(path,delayed,packet()))
    assert path.read_bytes()==before
    take("新一次独立核对又读到相同原件",lab.receive(path,lab.issue(path,ORIGINAL),packet()))
    hold=raw["content"][0]["text"]["event"].pop()["text"]["id"]
    raw["content"][0]["text"]["node_results"][1]["node_status"]="success"
    later=replace(Q,execute_id="continuation-q")
    assert qf.record_external_resume(path,Q,later,hold)
    take("千帆按已知中断回执继续并独立结束",qf.receive(path,qf.issue(path,later),later,raw))
    assert lab.revoke(path,ORIGINAL)
    take("明确撤销百炼当前授权","该卡隐藏")
    return cases


if __name__=="__main__":
    with TemporaryDirectory() as d:
        print(json.dumps(trace(Path(d)/"fixture.sqlite"),ensure_ascii=False,indent=2))
