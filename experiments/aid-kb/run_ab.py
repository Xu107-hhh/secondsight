"""辅具知识库 A/B 实验 runner（改编自 scripts/compare_flash_models.py）。

配对变量从"模型"换成"语料目录"：catalog-alpha / catalog-bravo（盲标，映射跑完才写入
blind_map.json）。纯文本多轮题；每题每目录只跑首次、不重试；输出目录已存在即中止。
题库 sha256 与 PROTOCOL 冻结值不符即中止（防题库漂移）。

用法（在仓库根）：
  .\\.venv\\Scripts\\python.exe experiments\\aid-kb\\run_ab.py ^
    --config-csv <百炼CSV> ^
    --cases experiments\\aid-kb\\cases-experiment.json ^
    --catalog-a data\\sources.json ^
    --catalog-b experiments\\aid-kb\\sources-experiment.json ^
    --output experiments\\aid-kb\\results\\<UTC时间戳>-seedA ^
    --seed-label A
"""
import argparse
import asyncio
import hashlib
import json
import os
import random
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.run_local import parse_config_csv  # noqa: E402

MODEL = os.environ.get("AB_MODEL", "qwen3.8-flash")
# PROTOCOL.md §6 冻结值（v1.1）。题库改动必须先修订协议再更新此值。
FROZEN_CASES_SHA = "da5f353fd10258c97b521614bc10ac0cf9c4e0eac06d56655aec6f0420cce416"


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def json_bytes(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def verify_evidence(evidence, sources):
    """独立复核：quote 必须是所选条目 text 的子串（与服务端 _evidence 双保险）。"""
    results = []
    for item in evidence or []:
        source = sources.get(item.get("source_id"))
        ok = bool(source) and (not item.get("quote") or item["quote"] in source["text"])
        results.append({"source_id": item.get("source_id"), "quote_valid": ok})
    return results


async def run(args):
    cases_bytes = args.cases.read_bytes()
    cases_sha = digest(cases_bytes)
    if cases_sha != FROZEN_CASES_SHA:
        raise SystemExit(f"题库 sha256 与冻结值不符（{cases_sha}），中止。先修订 PROTOCOL 再运行。")
    cases = json.loads(cases_bytes.decode("utf-8"))
    if args.output.exists():
        raise SystemExit("输出目录已存在；首跑永不覆盖，请换新目录。")

    config = parse_config_csv(args.config_csv.read_text(encoding="utf-8-sig"))
    os.environ.update(config)
    os.environ["NO_PROXY"] = "localhost,127.0.0.1,.aliyuncs.com"
    import server  # noqa: F401  (确保 UPSTREAM 等配置就绪)
    from task_service import TaskError, TaskService

    # 盲标分配：跑完才落盘 blind_map.json，判分人先看不到。
    labels = ["catalog-alpha", "catalog-bravo"]
    rng = random.Random(datetime.now(timezone.utc).timestamp())
    mapping = dict(zip(labels, rng.sample([str(args.catalog_a.resolve()), str(args.catalog_b.resolve())], 2)))
    catalog_paths = {label: Path(path) for label, path in mapping.items()}

    report = {
        "started_at": datetime.now(timezone.utc).isoformat(),
        "seed_label": args.seed_label,
        "source_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "cases_sha256": cases_sha,
        "catalog_sha256": {label: digest(p.read_bytes()) for label, p in catalog_paths.items()},
        "source_file_sha256": {name: digest((ROOT / name).read_bytes())
                               for name in ("server.py", "task_service.py")},
        "protocol": {"model": MODEL, "temperature": 0.2, "response_format": "json_object",
                     "retries": 0, "per_case": "首跑不重试；多轮题逐轮原文提问并回传 state",
                     "raw_response_trust": "Untrusted test output, retained as data only",
                     "blind_labels": "映射在运行结束后写入 blind_map.json"},
        "records": [],
    }
    args.output.mkdir(parents=True, exist_ok=False)

    def save():
        (args.output / "ab-results.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    services = {}
    async with httpx.AsyncClient(timeout=60) as client:
        def make_complete(record):
            async def complete(messages, *, max_tokens=4096):
                call = {"messages_sha256": digest(json_bytes(messages))}
                record["tokens_prompt"].append(None)
                payload = {"model": MODEL, "messages": messages, "temperature": 0.2,
                           "max_tokens": max_tokens, "response_format": {"type": "json_object"},
                           "enable_thinking": False}
                started = time.perf_counter()
                response = await client.post(server.UPSTREAM, json=payload,
                                             headers={"Authorization": "Bearer " + config["DASHSCOPE_API_KEY"]})
                call["http_status"] = response.status_code
                if not response.is_success:
                    call["error"] = "upstream_http_error"
                    raise TaskError(502, "Upstream request failed; HTTP status recorded.")
                data = response.json()
                usage = data.get("usage") or {}
                call["prompt_tokens"] = usage.get("prompt_tokens")
                call["completion_tokens"] = usage.get("completion_tokens")
                record["tokens_prompt"][-1] = usage.get("prompt_tokens")
                record["tokens_completion"] = record.get("tokens_completion", [])
                record["tokens_completion"].append(usage.get("completion_tokens"))
                call["duration_ms"] = round((time.perf_counter() - started) * 1000)
                record["calls"].append(call)
                return data["choices"][0]["message"]["content"]
            return complete

        for index, case in enumerate(cases):
            order = labels[::1 if index % 2 == 0 else -1]  # 每题交替顺序，抵消次序效应
            for label in order:
                if label not in services:
                    services[label] = TaskService(None, model=MODEL, timeout=55,
                                                  sources_path=catalog_paths[label])
                service = services[label]
                service.complete = None  # 由每题注入（保持与 compare 脚本同构）
                record = {"case_id": case["id"], "group": case["group"], "catalog": label,
                          "turns": [], "calls": [], "tokens_prompt": [], "tokens_completion": [],
                          "status": "finished"}
                service.complete = make_complete(record)
                state = None
                started = time.perf_counter()
                try:
                    for turn in case["turns"]:
                        payload = {"state": state, "text": turn["text"], "images": []}
                        result = await service.process_turn(payload)
                        state = result.get("state")
                        entry = {
                            "question": turn["text"],
                            "answer": result.get("answer", ""),
                            "speech": result.get("speech", ""),
                            "evidence": result.get("evidence", []),
                            "evidence_recheck": verify_evidence(result.get("evidence"), service.sources),
                            "missing": result.get("missing", []),
                            "next_steps": result.get("next_steps", []),
                            "warnings": result.get("warnings", []),
                            "domain": (result.get("state") or {}).get("domain") if isinstance(result.get("state"), dict) else None,
                            "turn_ms": None,
                        }
                        record["turns"].append(entry)
                except Exception as error:  # noqa: BLE001 首跑失败留档不重试
                    record["status"] = "error"
                    record["error"] = {"type": type(error).__name__,
                                       "status": getattr(error, "status_code", None),
                                       "detail": getattr(error, "detail", "Contract execution failed; no retry.")}
                record["duration_ms"] = round((time.perf_counter() - started) * 1000)
                record["prompt_tokens_total"] = sum(t for t in record["tokens_prompt"] if t) or None
                record["completion_tokens_total"] = sum(t for t in record["tokens_completion"] if t) or None
                record["cited_source_ids"] = sorted({e["source_id"] for t in record["turns"]
                                                     for e in t["evidence"]})
                record["all_quotes_valid"] = all(v["quote_valid"] for t in record["turns"]
                                                 for v in t["evidence_recheck"])
                report["records"].append(record)
                save()
                print(case["id"], label, record["duration_ms"], record["status"], flush=True)

    report["summary"] = {}
    for label in labels:
        rows = [r for r in report["records"] if r["catalog"] == label]
        by_group = {}
        for group in ("ob", "ex", "rg"):
            g = [r for r in rows if r["group"] == group]
            by_group[group] = {"cases": len(g),
                               "cited_any": sum(1 for r in g if r["cited_source_ids"]),
                               "all_quotes_valid": sum(1 for r in g if r["all_quotes_valid"])}
        report["summary"][label] = {
            "cases": len(rows), "by_group": by_group,
            "median_duration_ms": statistics.median(r["duration_ms"] for r in rows),
            "prompt_tokens_total": sum(r["prompt_tokens_total"] or 0 for r in rows),
            "completion_tokens_total": sum(r["completion_tokens_total"] or 0 for r in rows),
            "error_case_ids": [r["case_id"] for r in rows if r["status"] == "error"],
        }
    report["finished_at"] = datetime.now(timezone.utc).isoformat()
    report["source_files_unchanged_during_run"] = all(
        digest((ROOT / name).read_bytes()) == report["source_file_sha256"][name]
        for name in ("server.py", "task_service.py"))
    save()
    (args.output / "blind_map.json").write_text(
        json.dumps({"alpha": str(catalog_paths["catalog-alpha"]),
                    "bravo": str(catalog_paths["catalog-bravo"]),
                    "written_at": report["finished_at"]}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-csv", required=True, type=Path)
    parser.add_argument("--cases", required=True, type=Path)
    parser.add_argument("--catalog-a", required=True, type=Path)
    parser.add_argument("--catalog-b", required=True, type=Path)
    parser.add_argument("--output", required=True, type=lambda v: Path(v).resolve())
    parser.add_argument("--seed-label", default="A")
    asyncio.run(run(parser.parse_args()))
