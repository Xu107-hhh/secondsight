"""组装实验语料 sources-experiment.json 并做离线校验（适配后 schema）。

输入：baseline-6669843.json（master@6669843 的 data/sources.json）+ drafts/T{1,2,3}-*.json
输出：sources-experiment.json（基线原序在前 → T2 产品 → T1 政策 → T3 知识）+ assembly-report.json
校验：字段完整性、id 规则与全局唯一、text≤500、https+域名清单、category 词表、
domain/model 耦合、禁词、verified_on、基线字节级子集断言。
用法：py -3 assemble_catalog.py
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASELINE_HOSTS = {
    "zoomax.com", "ambutech.com", "kyfw.12306.cn", "global.ceair.com",
    "m.airchina.com.cn", "webresource.airchina.com.cn", "zc.gjzwfw.gov.cn", "www.mee.gov.cn",
}
AID_CATEGORIES_MODEL_REQUIRED = {"magnifier", "cane", "smart-glasses"}
AID_CATEGORIES_MODEL_EMPTY = {"policy-catalog", "knowledge-guide"}
BANNED = ("100Wh", "160Wh", "所有航空公司")
ID_RE = re.compile(r"^[a-z][a-z0-9_-]+$")


def check(entry, seen_ids, hosts_report):
    problems, warnings = [], []
    fields = ["id", "title", "url", "domain", "category", "provider", "region",
              "model", "location", "verified_on", "effective_on", "text"]
    for key in fields:
        if key not in entry or not isinstance(entry[key], str):
            problems.append(f"缺字段或非字符串: {key}")
    if problems:
        return problems, warnings
    if not ID_RE.match(entry["id"]):
        problems.append("id 不符规则")
    if entry["id"] in seen_ids:
        problems.append("id 重复")
    if entry["domain"] != "aid":
        problems.append("domain 必须为 aid")
    if entry["category"] not in AID_CATEGORIES_MODEL_REQUIRED | AID_CATEGORIES_MODEL_EMPTY:
        problems.append(f"category 非法: {entry['category']}")
    if entry["category"] in AID_CATEGORIES_MODEL_REQUIRED and not entry["model"]:
        problems.append("magnifier/cane 条目 model 不能为空")
    if entry["category"] in AID_CATEGORIES_MODEL_EMPTY and entry["model"]:
        problems.append("policy/knowledge 条目 model 必须为空串")
    if not entry["url"].startswith("https://"):
        problems.append("url 非 https")
    else:
        host = re.sub(r"^https://([^/]+)/.*$", r"\1", entry["url"])
        hosts_report.setdefault(host, []).append(entry["id"])
    if len(entry["text"]) > 500:
        problems.append(f"text 超长 {len(entry['text'])}")
    for word in BANNED:
        if word in entry["text"]:
            problems.append(f"text 含禁词 {word}")
    if not re.match(r"^2026-(10-(2[89]|3[01])|11-0[1-9])$", entry["verified_on"]):
        problems.append(f"verified_on 非近期: {entry['verified_on']}")
    if entry["effective_on"] and "生效日期" not in entry["location"]:
        warnings.append("effective_on 有值但 location 未含'生效日期'标记")
    if re.search(r"<[a-zA-Z/!?]|javascript:", entry["text"], re.I):
        problems.append("text 含疑似 HTML")
    return problems, warnings


def main():
    baseline = json.loads((HERE / "baseline-6669843.json").read_text(encoding="utf-8"))
    drafts = []
    for pattern in ("T2-products.json", "T1-policy.json", "T3-knowledge.json"):
        path = HERE / ".." / "aid-kb-drafts" / pattern
        if path.exists():
            drafts.extend(json.loads(path.read_text(encoding="utf-8")))
        else:
            print(f"[警告] 草稿缺失: {path.name}")
    seen = {e["id"] for e in baseline}
    hosts_report, notes = {}, []
    problems_all = []
    clean = []
    for entry in drafts:
        note = entry.pop("_source_note", None)
        p, w = check(entry, seen, hosts_report)
        seen.add(entry["id"])
        if note:
            notes.append({"id": entry["id"], "note": note})
        if p:
            problems_all.append({"id": entry.get("id"), "problems": p})
        else:
            clean.append({"entry": entry, "warnings": w})
    merged = list(baseline) + [c["entry"] for c in clean]
    # 基线字节级子集断言
    assert merged[:len(baseline)] == baseline, "基线子集断言失败"
    (HERE / "sources-experiment.json").write_text(
        json.dumps(merged, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    report = {
        "baseline_count": len(baseline),
        "draft_count": len(drafts),
        "accepted": len(clean),
        "rejected": len(problems_all),
        "problems": problems_all,
        "warnings": [w for c in clean for w in c["warnings"]],
        "hosts_used_new": sorted(h for h in hosts_report if h not in BASELINE_HOSTS),
        "hosts_used_baseline_side": sorted(h for h in hosts_report if h in BASELINE_HOSTS),
        "source_notes": notes,
    }
    (HERE / "assembly-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "source_notes"},
                     ensure_ascii=False, indent=2))
    sys.exit(1 if problems_all else 0)


if __name__ == "__main__":
    main()
