# 两份原件都通过，才释放定稿校对

基于实验分支 5d282b3d187d632aff65972616c8025b80ad9caf 的 `dependent-originals-board` 冷重建目录，替换 `dependent_board.py`，加入 `test_join_board.py`；用标准 Python 执行 `PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -q`。预期 63 项通过，其中 5 项专项覆盖双前置汇合。

合成两张同平台同编号、不同工作区的原单。只通过一张时，定稿校对仅列未解决的前置；通知送达不代替人工验收。两张通过后显示「尚未开始」。后来撤掉读权，隐去那张原单；遇到证据冲突也重新等待。读入前后的两入口用同一规则；SQLite WAL 测试保证每次读取在同一快照内。原有三个步骤原样保留。

仅标准库、临时回环 HTTP 与合成 SQLite；不提供任何真实账号、派工、外送或生产操作。
