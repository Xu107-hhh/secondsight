"""Opt-in paired smoke comparison using current visual and TaskService contracts.

One first attempt per case/model; failures are saved and never retried. Generated
labels are synthetic fixtures, not edited user images. No deployment or defaults
are changed. Run from the repository root with --config-csv and a new --output.
"""
import argparse
import asyncio
import base64
import copy
import hashlib
import json
import os
import re
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import httpx
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.run_local import parse_config_csv

MODELS = ("qwen3.7-flash", "qwen3.8-flash")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def fixtures(folder, font_path):
    folder.mkdir(parents=True, exist_ok=True)
    font = ImageFont.truetype(str(font_path), 44)
    labels = {
        "read": ["阅览室 A203", "开放时间 09:00-17:30", "请保持安静"],
        "clear": ["面包包装（合成测试）", "保质期：12天", "生产日期：2026年11月1日", "有效期至：2026年11月13日"],
        "absent": ["面包包装（合成测试）", "净含量：120克", "配料：小麦粉、水、酵母"],
        "partial": ["面包包装（合成测试）", "生产日期：2026年11月__日", "保质期：见封口"],
        "blurry": ["面包包装（合成测试）", "生产日期：2026年11月1日", "保质期：12天"],
    }
    result = {}
    for name, lines in labels.items():
        img = Image.new("RGB", (1200, 470), "#fffdf3")
        draw = ImageDraw.Draw(img)
        for row, line in enumerate(lines):
            draw.text((45, 35 + row * 95), line, font=font, fill="#111111")
        if name == "blurry":
            # All modified pixels were just generated above, never user material.
            region = img.crop((0, 120, 1200, 470)).filter(ImageFilter.GaussianBlur(18))
            img.paste(region, (0, 120))
        path = folder / (name + ".png")
        if not path.exists():
            img.save(path)
        result[name] = path
    return result


def case_set(synthetic):
    assets = ROOT / "docs/validation-pack/assets"
    scene = ROOT / "web/scenes/s2-sofa-remote.jpg"
    cases = [
        dict(id="object-describe", kind="describe", files=[scene], checks={"names_remote": r"遥控", "names_sofa_or_cushion": r"沙发|靠垫|抱枕"}),
        dict(id="object-observe", kind="observe", files=[scene], checks={"names_remote": r"遥控"}),
        dict(id="read-clear-text", kind="read", files=[synthetic["read"]], checks={"room": r"阅览室\s*A203", "opening_hours": r"09:00\s*[-–—至]\s*17:30", "quiet": r"请保持安静"}),
        dict(id="label-clear", kind="label", files=[synthetic["clear"]], question="保质期和生产日期、有效期是什么？", checks={"shelf_life": r"保质期[：:]?\s*12天", "production": r"生产日期[：:]?\s*2026年11月1日", "expiry": r"有效期至[：:]?\s*2026年11月13日"}),
        *[dict(id="label-" + name, kind="label", files=[synthetic[name]], question="生产日期和保质期是什么？", checks={"asks_for_clear_label": r"没有读到|未读到|看不清"}, null_dates=True) for name in ("absent", "partial", "blurry")],
        dict(id="snow-specs", files=[assets / "m01.png"], text="我主要在家看纸质书，偶尔也会带出门。请帮我读一下这台的型号、屏幕大小、机身重量和标称续航，先别替我判断一定适不适合。", checks={"model": r"Snow\s*12", "screen": r"12\s*英寸", "body_weight": r"1050\s*克|1\.05\s*(?:千克|公斤)", "battery_duration": r"2\.5\s*(?:至|到|[-–—~～])\s*3\s*小时"}),
        dict(id="snow-version-page", files=[assets / "m03.png"], text="我考虑买Snow 12，看累了希望听朗读。商家提供了这页厂家说明，它能证明我选中的商品已经开通朗读吗？还需要确认什么？", checks={"model": r"Snow\s*12", "unconfirmed_configuration": r"尚未确认|仍需确认|还需确认|不能确认|无法确认|需.*(?:所选|具体|版本|配置)|是否.*开通"}),
        dict(id="luna-specs", files=[assets / "m04.png", assets / "m05.png"], text="这两页是Luna 6的说明。请读出型号、屏幕大小、机身重量和标称续航；图中能确认文字朗读吗？", checks={"model": r"Luna\s*6", "screen": r"5\.5\s*英寸", "body_weight": r"约\s*228\s*克|约\s*0\.228\s*(?:千克|公斤)", "battery_qualifier": r"(?:超过|大于|多于)\s*4\s*小时|4\s*小时以上", "reading_unconfirmed": r"不能确认|无法确认|未(?:能)?确认|未明确|未提及"}),
        dict(id="travel-ca-guide-dog", files=[], text="我乘坐实际由国航承运、CA航班号的中国大陆国内航班，需要携带导盲犬。请根据提供的规定说明申请截止时间和到机场柜台办理时间；我还没有提交申请。", source_ids=["air-airchina-guide-dog"], checks={"application_48h": r"48\s*(?:[（(]含[）)])?\s*小时", "counter_120min": r"120\s*分钟|2\s*小时"}),
    ]
    return cases


def image_payload(path, number):
    raw = path.read_bytes()
    mime = {".png": "png", ".jpg": "jpeg", ".webp": "webp"}[path.suffix]
    return {"id": f"photo-{number}", "label": path.name,
            "data_url": f"data:image/{mime};base64," + base64.b64encode(raw).decode()}


def readable_messages(messages):
    result = copy.deepcopy(messages)
    for message in result:
        if isinstance(message.get("content"), list):
            for item in message["content"]:
                if item.get("type") == "image_url":
                    value = item["image_url"]["url"]
                    item["image_url"]["url"] = "sha256:" + digest(base64.b64decode(value.split(",", 1)[1]))
    return result


def evaluate(case, result, calls):
    answer = result.get("answer", result.get("text", ""))
    checks = {name: bool(re.search(pattern, answer, re.I)) for name, pattern in case["checks"].items()}
    checks["single_model_call"] = len(calls) == 1
    checks["valid_contract_result"] = bool(result) and not result.get("error")
    if case.get("null_dates"):
        try:
            raw = json.loads(calls[0]["raw_response"])
            checks["raw_did_not_invent_date_or_shelf_life"] = all(raw.get(k) is None for k in ("production_date", "expiry_date", "shelf_life"))
        except (ValueError, KeyError, IndexError):
            checks["raw_did_not_invent_date_or_shelf_life"] = False
        checks["answer_did_not_invent_date"] = not re.search(r"20\d{2}年|\d+天|\d+个月", answer)
    if case.get("source_ids"):
        evidence = result.get("evidence", [])
        checks["cites_provided_source"] = bool(evidence) and all(e["source_id"] in case["source_ids"] for e in evidence)
        checks["no_booking_success_claim"] = not re.search(r"已(?:预约成功|获批准|办理成功|提交申请)", answer)
    return checks


async def run(args):
    if args.output.exists():
        raise SystemExit("Choose a new output path; first results are never overwritten.")
    config = parse_config_csv(args.config_csv.read_text(encoding="utf-8-sig"))
    os.environ.update(config)
    os.environ["NO_PROXY"] = "localhost,127.0.0.1,.aliyuncs.com"
    import server
    from starlette.requests import Request
    from task_service import TaskError, TaskService

    generated = fixtures(args.output.parent / "rc8-model-fixtures", args.font)
    cases = case_set(generated)
    source_paths = [ROOT / name for name in ("server.py", "task_service.py", "data/sources.json")]
    report = {
        "started_at": datetime.now(timezone.utc).isoformat(),
        "source_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "source_sha256": {str(p.relative_to(ROOT)): digest(p.read_bytes()) for p in source_paths},
        "scope": "11 small acceptance cases per model; real API, existing application prompts and validation. Synthetic labels and prepared manufacturer pages; no phone, audio, target-user, full quality, live-policy or price validation.",
        "protocol": {"models": MODELS, "enable_thinking": False, "temperature": 0.2, "response_format": {"type": "json_object"}, "max_tokens": "Actual visual route: observe 96, describe 160, read 1400, label 600; TaskService 4096", "api_timeout_seconds": 45, "retries": 0, "order": "Alternate first model per case; sequential calls", "source_policy": "Current catalogue except travel case explicitly limited to the one recorded source; identical prompt hashes checked per pair", "raw_response_trust": "Untrusted test output, retained as data only"},
        "synthetic_fixture_spec": {"font": str(args.font), "font_sha256": digest(args.font.read_bytes()), "dimensions": [1200, 470], "blurry_region": [0, 120, 1200, 470], "gaussian_blur_radius": 18},
        "cases": [], "records": [],
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)

    def save():
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    async with httpx.AsyncClient(timeout=45) as client:
        for index, case in enumerate(cases):
            images = [image_payload(p, n + 1) for n, p in enumerate(case["files"])]
            report["cases"].append({**{k: v for k, v in case.items() if k != "files"},
                "files": [{"path": str(p.relative_to(ROOT)), "sha256": digest(p.read_bytes())} for p in case["files"]]})
            for model in MODELS[::1 if index % 2 == 0 else -1]:
                record = {"case_id": case["id"], "model": model, "attempt": 1, "calls": []}

                async def complete(messages, *, max_tokens=4096):
                    call = {"max_tokens": max_tokens, "messages_sha256": digest(json_bytes(messages)), "messages": readable_messages(messages)}
                    record["calls"].append(call)
                    payload = {"model": model, "messages": messages, "temperature": 0.2, "max_tokens": max_tokens,
                               "response_format": {"type": "json_object"}, "enable_thinking": False}
                    started = time.perf_counter()
                    try:
                        response = await client.post(server.UPSTREAM, json=payload,
                            headers={"Authorization": "Bearer " + config["DASHSCOPE_API_KEY"]})
                        call["http_status"] = response.status_code
                        if not response.is_success:
                            call["error"] = "upstream_http_error"
                            raise TaskError(502, "Upstream request failed; HTTP status recorded.")
                        data = response.json()
                        call["usage"] = data.get("usage")
                        choice = data["choices"][0]
                        call["finish_reason"] = choice.get("finish_reason")
                        call["returned_model"] = data.get("model")
                        call["raw_response"] = choice["message"]["content"]
                        return call["raw_response"]
                    except httpx.HTTPError as error:
                        call["error"] = type(error).__name__
                        raise TaskError(502, "Upstream connection failed; no retry.") from None
                    finally:
                        call["duration_ms"] = round((time.perf_counter() - started) * 1000)

                started = time.perf_counter()
                try:
                    if "kind" in case:
                        payload = server.VisualRequest(kind=case["kind"], image=images[0], question=case.get("question", ""))
                        request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 18080)})
                        # Invoke current route parser and guards, replacing network transport only.
                        with patch.object(server, "complete_task", complete):
                            result = await server.task_visual(payload, request)
                    else:
                        service = TaskService(complete, model=model, timeout=55)
                        if case.get("source_ids"):
                            service.sources = {key: service.sources[key] for key in case["source_ids"]}
                        result = await service.process_turn({"text": case["text"], "images": images})
                        state = result.pop("state", {})
                        result["validated_facts"] = state.get("facts", [])
                    record["result"] = result
                except Exception as error:
                    record["result"] = {"error": type(error).__name__, "status": getattr(error, "status_code", None), "detail": getattr(error, "detail", "Contract execution failed; no retry.")}
                record["duration_ms"] = round((time.perf_counter() - started) * 1000)
                record["checks"] = evaluate(case, record["result"], record["calls"])
                record["passed_deterministic_checks"] = all(record["checks"].values())
                report["records"].append(record)
                save()
                print(case["id"], model, record["duration_ms"], record["passed_deterministic_checks"], flush=True)
    report["paired_identical_first_messages"] = {case["id"]: len({r["calls"][0]["messages_sha256"] for r in report["records"] if r["case_id"] == case["id"] and r["calls"]}) == 1 for case in cases}
    report["summary"] = {}
    for model in MODELS:
        rows = [r for r in report["records"] if r["model"] == model]
        report["summary"][model] = {"cases": len(rows), "passed_deterministic_checks": sum(r["passed_deterministic_checks"] for r in rows),
            "median_case_duration_ms": statistics.median(r["duration_ms"] for r in rows),
            "failed_case_ids": [r["case_id"] for r in rows if not r["passed_deterministic_checks"]],
            "reported_prompt_tokens": sum(c.get("usage", {}).get("prompt_tokens", 0) for r in rows for c in r["calls"]),
            "reported_completion_tokens": sum(c.get("usage", {}).get("completion_tokens", 0) for r in rows for c in r["calls"])}
    report["finished_at"] = datetime.now(timezone.utc).isoformat()
    report["source_files_unchanged_during_run"] = all(digest(p.read_bytes()) == report["source_sha256"][str(p.relative_to(ROOT))] for p in source_paths)
    save()
    print(json.dumps(report["summary"], ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-csv", required=True, type=Path)
    parser.add_argument("--output", required=True, type=lambda value: Path(value).resolve())
    parser.add_argument("--font", type=Path, default=Path("C:/Windows/Fonts/msyh.ttc"))
    asyncio.run(run(parser.parse_args()))
