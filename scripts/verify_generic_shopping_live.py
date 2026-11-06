"""Opt-in synthetic text flows against the current TaskService and a local LLM relay.

No credentials are read or written. This is a small real-model integration check,
not an accuracy benchmark, product verification, or phone/accessibility test.
"""
import argparse
import asyncio
import json
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from task_service import TaskService  # noqa: E402


async def run(url, output, selected=None):
    scenarios = {
        'audio_player': [
            '我想买听书机，每天在家听书，预算500元以内，还没有看具体商品。',
            '现在看中这台听书机，型号是Book-A。卖家说支持USB导入，卖家说到手总价450元包邮。',
            '换另一台听书机，型号是Book-B。卖家说只支持联网下载，卖家说到手总价480元包邮。',
            '比较这两台，我更在意USB导入，下一步怎么选？',
            '先不买了。',
        ],
        'braille_display': [
            '想买盲文点显器，还没确定型号，主要想连接我的手机阅读。',
            '这台点显器型号是Braille-Q。卖家说支持蓝牙连接，但没有说支持哪个手机系统和读屏软件。怎么判断是否适合我？',
        ],
        'magnifier': [
            '想买Snow 12，到手就能朗读纸质书吗？',
            '我选的是不含朗读版，需要另购升级。',
        ],
        'cane': [
            '我想买盲杖，旧的接头容易松，目前没有具体候选。',
            '现在看中这根，型号是PAS，它能折叠吗，重量是多少？',
        ],
        'other_aid': [
            '我想买方便视障者操作的注射辅助器，只想比较操作提示功能，还没看具体商品。',
            '这件辅助器的型号是Assist-A。卖家说有语音按键提示。',
            '换另一件辅助器，型号是Assist-B。卖家说只有提示音，没有语音按键提示。',
            '比较这两件，我更在意语音按键提示，现有材料能确认到哪一步？',
            '先不买了。',
        ],
    }
    if selected:
        unknown = set(selected) - scenarios.keys()
        if unknown:
            raise ValueError('Unknown scenarios: ' + ', '.join(sorted(unknown)))
        scenarios = {key: value for key, value in scenarios.items() if key in selected}
    rows = []
    raw_outputs = []
    async with httpx.AsyncClient(timeout=65, trust_env=False) as client:
        async def complete(messages):
            response = await client.post(url.rstrip('/') + '/llm', json=dict(
                model='qwen3.8-flash', messages=messages, temperature=0.2,
                max_tokens=4096, enable_thinking=False, response_format={'type': 'json_object'}))
            response.raise_for_status()
            content = response.json()['choices'][0]['message']['content']
            raw_outputs.append(content)
            return content
        for name, texts in scenarios.items():
            service, state = TaskService(complete, timeout=65), None
            for index, text in enumerate(texts):
                try:
                    result = await service.process_turn(dict(scene='aid', state=state, text=text))
                    state = result['state']
                    row = dict(scenario=name, turn=index + 1, text=text, result=result)
                    current = state['shopping']
                    if index == 0 and name != 'magnifier':
                        assert current['active'] and not current['objects'], 'needs-only input created a candidate'
                    if name == 'audio_player' and index == 3:
                        assert len(current['objects']) == 2 and 'USB' in result['answer']
                        assert not result['evidence'], 'unregistered synthetic products borrowed official sources'
                        assert any(n['key'] == 'priority' and n['value'] == 'USB导入' for n in current['needs'])
                        assert not any('第一件' in gap and 'USB导入' in gap for gap in result['missing']), 'first candidate material was not matched to the priority'
                    if name == 'audio_player' and index == 4:
                        assert not current['active'], 'stop did not end shopping'
                    if name == 'magnifier':
                        assert current['active'] and '激活' in result['answer'], 'configuration checks missing'
                    if name == 'cane' and index == 1:
                        assert '可以折叠' in result['answer'] and '重量' in result['answer']
                        assert any(e['source_id'] == 'aid-ambutech-pas' for e in result['evidence'])
                    if name == 'other_aid' and index == 3:
                        assert len(current['objects']) == 2 and '语音按键提示' in result['answer']
                        assert not result['evidence'], 'unknown aids borrowed registered model specifications'
                        assert '需求冲突' in result['answer'], 'explicitly negative material was not compared to the priority'
                    if name == 'other_aid' and index == 4:
                        assert not current['active'], 'stop did not end shopping'
                    row['passed'] = True
                    print(f'{name} turn {index + 1}: PASS', flush=True)
                except Exception as error:
                    row = dict(scenario=name, turn=index + 1, text=text, passed=False,
                               error=type(error).__name__ + ': ' + str(error))
                    print(f'{name} turn {index + 1}: FAIL {row["error"]}', flush=True)
                    rows.append(row)
                    break
                rows.append(row)
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_text(json.dumps(dict(kind='synthetic typed real-model smoke test', rows=rows,
                    model_outputs=raw_outputs), ensure_ascii=False, indent=2), encoding='utf-8')
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(dict(kind='synthetic typed real-model smoke test', rows=rows,
        model_outputs=raw_outputs), ensure_ascii=False, indent=2), encoding='utf-8')
    return all(row['passed'] for row in rows) and len(rows) == sum(map(len, scenarios.values()))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--relay', default='http://127.0.0.1:7893')
    parser.add_argument('--output', type=Path, default=ROOT / 'outputs/verification/2026-11-06-generic-shopping-live.json')
    parser.add_argument('--scenario', action='append', help='Run only the named scenario; repeat to select several.')
    options = parser.parse_args()
    raise SystemExit(0 if asyncio.run(run(options.relay, options.output, options.scenario)) else 1)
