"""Synthetic multi-turn business acceptance with the current code and local LLM.

Uses no credentials and no real product claims. This is a text smoke test,
not an accuracy, stability, imagery, voice or accessibility evaluation.
"""
import argparse
import asyncio
import json
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from task_service import TaskService


async def run(relay, output):
    steps = [
        ('needs', '我想买智能眼镜，还没有商品。我主要用它辨认物品，我需要语音指令，我每天佩戴两小时，预算500元以内。'),
        ('first', '第一件智能眼镜型号是Device-A。卖家说支持语音指令，卖家说到手总价450元包邮。'),
        ('second', '另一件智能眼镜型号是Device-B。卖家说不支持语音指令，卖家说到手总价480元包邮。'),
        ('compare', '按我前面说的需求比较这两件，哪些条件符合，哪些仍需核实？'),
        ('correct', '更正第二件：撤回之前不支持语音指令的卖家说法。第二件的卖家说支持语音指令。'),
        ('needs_return', '先放下这两件商品，回到我的使用需求，按之前的条件整理就好。'),
        ('stop', '先不买了。'),
    ]
    rows, raw_outputs = [], []

    def save():
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(dict(kind='synthetic typed business-flow smoke test',
            rows=rows, model_outputs=raw_outputs), ensure_ascii=False, indent=2), encoding='utf-8')

    async with httpx.AsyncClient(timeout=60, trust_env=False) as client:
        async def complete(messages):
            response = await client.post(relay.rstrip('/') + '/llm', json=dict(
                model='qwen3.8-flash', messages=messages, temperature=0.2, max_tokens=4096,
                enable_thinking=False, response_format={'type': 'json_object'}))
            response.raise_for_status()
            raw = response.json()['choices'][0]['message']['content']
            raw_outputs.append(raw)
            return raw

        service, state = TaskService(complete, timeout=60), None
        for step, text in steps:
            row = dict(step=step, text=text)
            try:
                result = await service.process_turn(dict(scene='aid', state=state, text=text))
                state = result['state']
                row['result'] = result
                shopping = state['shopping']
                assert len(shopping['objects']) <= 2, 'candidate capacity exceeded'
                assert not result['evidence'], 'synthetic candidates borrowed official sources'
                if step == 'needs':
                    assert not shopping['objects'], 'needs-only input created a product'
                if step in ('second', 'compare', 'correct', 'needs_return'):
                    assert len(shopping['objects']) == 2, 'candidate lost or duplicated'
                if step == 'compare':
                    assert '语音指令' in result['answer'], 'recorded operation condition was lost'
                    assert any('第二件' in gap and '冲突' in gap for gap in result['missing']), 'explicit negative material was not matched'
                    assert '两件候选共同的使用目标' not in result['missing'], 'known task was lost'
                if step == 'correct':
                    claims = shopping['objects'][1]['seller_claims'] + shopping['objects'][1].get('details', [])
                    assert not any('不支持语音指令' in c['value'] for c in claims), 'withdrawn claim survived correction'
                if step == 'needs_return':
                    assert shopping['entry_mode'] == 'needs', 'failed to return to needs'
                    assert 'Device-' not in result['answer'], 'old product material interrupted needs'
                if step == 'stop':
                    assert not shopping['active'] and result['meta']['llm_calls'] == 0, 'stop depends on model'
                row['passed'] = True
                print(f'{step}: PASS', flush=True)
            except Exception as error:
                row.update(passed=False, error=f'{type(error).__name__}: {error}')
                print(f'{step}: FAIL {row["error"]}', flush=True)
                rows.append(row)
                save()
                return False
            rows.append(row)
            save()
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--relay', default='http://127.0.0.1:7893')
    parser.add_argument('--output', type=Path, default=ROOT / 'outputs/verification/2026-11-06-converged-business-live.json')
    args = parser.parse_args()
    raise SystemExit(0 if asyncio.run(run(args.relay, args.output)) else 1)
