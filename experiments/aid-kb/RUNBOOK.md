# RUNBOOK：辅具知识库 A/B 实验执行手册

> 面向：用户（许隆鑫，建分支/提交/供 Key）+ ZCode（组装/分析）。预计总耗时 2-3 小时（不含三路起草，起草已在 2026-11-07 完成）。

## 0. 前置确认

- [ ] 终评已结束，master 无冻结压力
- [ ] `git fetch origin && git rev-parse origin/master` = `6669843` 或更新（若 PR #23 等已先合并：rebase 本实验分支后**重跑基线**）
- [ ] 百炼业务空间 CSV（apiKey/apiHost/openAiCompatible/dashScope/workspaceId）在手

## 1. 建分支与放置材料（用户操作，~10min）

```bash
cd /d/Xu\ Data/竞赛/天猫ai黑客松/secondsight        # 主仓库（多 worktree 根）
git fetch origin
git worktree add ../secondsight-aid-kb -b experiment/aid-kb origin/master
```

把工作区 `资料/experiments-aid-kb/` 下的文件复制进 `secondsight-aid-kb/experiments/aid-kb/`：
`cases-experiment.json`、`expected.md`、`PROTOCOL.md`、`TESTS-ADAPTATION.md`、`run_ab.py`、`sources-experiment.json`（ZCode 组装后提供）、`drafts/`（可选，留档）。
**注意**：`expected.md` 只进仓库目录、永不进任何模型上下文；判分前李俊洁只拿盲标转录文件。

## 2. 代码与测试适配（ZCode 起草补丁 → 用户应用提交，~30min）

1. 按 `TESTS-ADAPTATION.md` §1 改 `_category`（约 10 行）
2. 按 §2-3 改 `test_sources.py` + 新增实验语料测试
3. 跑测试（在 `secondsight-aid-kb/`）：

```bash
.\.venv\Scripts\python.exe -m unittest discover -s tests -p 'test_*.py' -v   # 若无 .venv 先按 README 装
node --test tests/*.test.cjs
```

4. 全绿后用户提交：`git add -A && git commit -m "experiment: aid knowledge-base A/B (protocol frozen v1.1)"`

## 3. 跑 A/B（用户供 CSV，ZCode 执行，~40min）

```bash
cd secondsight-aid-kb
$STAMP=$(date -u +%Y%m%dT%H%M%SZ)
.\.venv\Scripts\python.exe experiments\aid-kb\run_ab.py \
  --config-csv <你的CSV路径> \
  --cases experiments\aid-kb\cases-experiment.json \
  --catalog-a data\sources.json \
  --catalog-b experiments\aid-kb\sources-experiment.json \
  --output experiments\aid-kb\results\$STAMP-seedA --seed-label A
# seed B 同命令换 --output ...-seedB --seed-label B
```

- 首跑失败不重试（协议）；两 seed 共 80 次对话（20 题 × 2 语料 × 2 seed），qwen3.8-flash 预计总成本可忽略
- runner 自动校验题库 sha256=v1.1 冻结值，防漂移
- 产出：`results/<stamp>-seedA/{ab-results.json, blind_map.json}`（盲标映射跑完才生成）

## 4. 盲评（李俊洁，~1h）

1. ZCode 从两 seed 结果生成**盲评转录包**：`transcripts-{alpha,bravo}.md`（每题问/答/引用/警告，不带任何基线/实验标记）+ 判分表模板
2. 李俊洁持 `expected.md` 逐题判 pass/partial/fail/blocked，填表（不知 alpha/bravo 谁是谁）
3. 判分提交后，才允许打开 `blind_map.json` 对齐

## 5. 分析与决策（ZCode，~30min）

按 `PROTOCOL.md` §3 预注册指标出 `REPORT.md`：M1-M8 指标表、决策门对照、claims 数组、失败案例分析（如有）。达门 → 走 PR；未达 → 单轮迭代（只动语料）。

## 6. PR（效果达标后，用户提交）

- 分支：`experiment/aid-kb` → `master`，标题建议 `experiment: 辅具知识库 A/B 实验（语料 +N 条，含协议与结果）`
- 内容：`experiments/aid-kb/` 全套 + `data/sources.json` 合入新条目 + 测试适配 + `docs/v3.3-sources.md`/verification 记录更新
- PR 描述附 REPORT.md 结论与决策门达标情况

## 7. 数据隔离红线（执行中随时自查）

- master 的 `data/sources.json` 在 PR 合并前零改动
- `expected.md` 永不上传给任何模型、不进 prompt、不进 agent 上下文
- 结果目录首跑永不覆盖；`blind_map.json` 判分结束前不打开
- API Key 只经 CSV→环境变量注入进程，不进 git、不进日志
