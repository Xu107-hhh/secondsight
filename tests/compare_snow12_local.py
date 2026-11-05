"""Compare two running local builds using the same Snow 12 product photos."""

import argparse
import asyncio
import base64
import json
import time
from pathlib import Path

import httpx


QUESTION = "这台 Snow 12 到手能朗读吗？请核对图片的已选套餐。"


async def compare(client, origin, label, path):
    mime = {".jpg": "jpeg", ".jpeg": "jpeg", ".png": "png", ".webp": "webp"}[path.suffix.lower()]
    photo = "data:image/" + mime + ";base64," + base64.b64encode(path.read_bytes()).decode("ascii")
    body = {"text": QUESTION, "focus_image_id": "photo-1", "action": "turn",
            "images": [{"id": "photo-1", "label": "同一张辅具商品截图", "data_url": photo}]}
    started = time.monotonic()
    response = await client.post(origin.rstrip("/") + "/task/turn", json=body)
    elapsed = round((time.monotonic() - started) * 1000)
    result = response.json()
    return {"input": path.name, "version": label, "status": response.status_code, "ms": elapsed,
            "answer": result.get("answer", result.get("detail")),
            "evidence": result.get("evidence", []), "meta": result.get("meta")}


async def run(args):
    records = []
    async with httpx.AsyncClient(timeout=65) as client:
        for path in args.image:
            records.extend(await asyncio.gather(compare(client, args.baseline, "baseline", path),
                                                compare(client, args.candidate, "candidate", path)))
    report = json.dumps({"question": QUESTION, "records": records}, ensure_ascii=False, indent=2)
    args.output.write_text(report + "\n", encoding="utf-8")
    for result in records:
        print(result["version"], result["status"], result["ms"], result["meta"])
    if any(item["status"] != 200 for item in records):
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path, nargs="+")
    parser.add_argument("--baseline", default="http://127.0.0.1:7887")
    parser.add_argument("--candidate", default="http://127.0.0.1:7888")
    parser.add_argument("--output", type=Path, required=True)
    asyncio.run(run(parser.parse_args()))
