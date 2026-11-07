"""从 ab-results.json 生成盲评转录包（judging/transcripts-*.md + 判分表）。

纪律：不输出 catalog sha256、文件路径、来源文件名等任何可揭盲信息；
标签（alpha/bravo）仅在一次运行的文件内一致，跨运行不构成对应关系。
用法：py -3 gen_transcripts.py <results目录1> [results目录2 ...]
"""
import json
import sys
from pathlib import Path

HEADER = """# 盲评转录包（{label}｜运行 {run}）

> 判分人持 `expected.md` 逐题判 pass / partial / fail / blocked，填入 `JUDGING-SHEET.md`。
> **标签仅在本文件内一致，跨运行文件之间不构成对应关系。**
> 判分期间不得打开 `blind_map.json`、`ab-results.json` 或实验目录其他文件。
"""


def main():
    out_dir = Path(__file__).resolve().parent / "judging"
    out_dir.mkdir(exist_ok=True)
    rows = []
    for results_dir in [Path(p) for p in sys.argv[1:]]:
        data = json.loads((results_dir / "ab-results.json").read_text(encoding="utf-8"))
        run = data["seed_label"]
        by_label = {}
        for record in data["records"]:
            by_label.setdefault(record["catalog"], []).append(record)
        for label, records in sorted(by_label.items()):
            lines = [HEADER.format(label=label, run=run)]
            for record in records:
                lines.append(f"\n## {record['case_id']}（{record['group']}）{record['status']}")
                for index, turn in enumerate(record["turns"], 1):
                    lines.append(f"\n**问 {index}**：{turn['question']}")
                    lines.append(f"\n**答 {index}**：{turn['answer']}")
                    if turn["evidence"]:
                        for evidence in turn["evidence"]:
                            lines.append(f"- 引用：{evidence['title']}｜{evidence['location']}｜"
                                         f"核验{evidence['verified_on']}｜“{evidence['quote']}”")
                    else:
                        lines.append("- （无引用）")
                    if turn["warnings"]:
                        lines.append(f"- 警告：{'；'.join(turn['warnings'])}")
                if record["status"] == "error":
                    lines.append(f"\n**错误**：{json.dumps(record.get('error', {}), ensure_ascii=False)}")
                lines.append("\n---")
                rows.append({"run": run, "label": label, "case_id": record["case_id"]})
            path = out_dir / f"transcripts-run{run}-{label}.md"
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            print("生成", path.name)
    sheet = ["# 盲评判分表", "",
             "> 每格填 pass / partial / fail / blocked；备注写关键事实对错点。",
             "> 提交本表之前不得打开 blind_map.json。", "",
             "| 运行 | 标签 | 题号 | 判定 | 备注 |", "|---|---|---|---|---|"]
    for row in rows:
        sheet.append(f"| {row['run']} | {row['label']} | {row['case_id']} |  |  |")
    (out_dir / "JUDGING-SHEET.md").write_text("\n".join(sheet) + "\n", encoding="utf-8")
    print("生成 JUDGING-SHEET.md，共", len(rows), "行待判")


if __name__ == "__main__":
    main()
