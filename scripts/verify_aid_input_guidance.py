"""Synthetic text checks via the existing local model proxy; no personal images."""
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import httpx
from task_service import TaskService

CASES = [
    ('off_topic', '今天中午吃什么呢'),
    ('unclear', '这个这个这个那个然后就是'),
    ('help', '为什么买辅具有联网功能，但是没有给出来源和依据？帮我看看那个模块反而会给依据和来源。'),
    ('help', '买辅具这个功能怎么用'),
    ('relevant', '我想买听书机，还没有具体商品，平时在家听MP3。'),
    ('relevant', '不知道'),
    ('relevant', '先不买了'),
]

async def main():
    rows, state = [], None
    async with httpx.AsyncClient(timeout=55, trust_env=False) as client:
        for expected, text in CASES:
            captures = []
            async def complete(messages):
                res = await client.post('http://127.0.0.1:7893/llm', json=dict(
                    model='qwen3.8-flash', messages=messages, enable_thinking=False,
                    temperature=0.2, max_tokens=4096, response_format={'type': 'json_object'}))
                res.raise_for_status()
                raw = res.json()['choices'][0]['message']['content']
                captures.append(raw)
                return raw
            row = dict(text=text, expected=expected)
            try:
                result = await TaskService(complete, timeout=45, model_authored=True).process_turn(
                    dict(scene='aid', text=text, state=state))
                actual = result['meta'].get('input_kind', 'relevant')
                row.update(ok=actual == expected, actual=actual, answer=result['answer'], meta=result['meta'])
                if expected == 'relevant':
                    state = result['state']
            except Exception as error:
                row.update(ok=False, error=str(error))
            row['raw'] = captures
            rows.append(row)
            print(json.dumps({key: value for key, value in row.items() if key != 'raw'}, ensure_ascii=False), flush=True)
            out = ROOT / 'outputs/verification/2026-11-06-aid-input-guidance-live.json'
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(rows, ensure_ascii=False, indent=2))
    return 0 if all(row['ok'] for row in rows) else 1

if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
