"""Synthetic typed conversations through current TaskService and a local LLM relay.

This tests routing and progressive questions, not medical/product suitability,
model accuracy, voice, photos, or screen-reader usability. Failed runs are kept.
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


async def run(relay, output, selected):
    scenarios = {
        'needs': [
            '我想买听书机，还没有具体商品。我的书是电脑里的MP3文件。',
            '我习惯实体按键，需要全程语音提示。',
            '我在家离线听中文书，每次两小时。',
            '按这些条件继续。',
            '先不买了。',
        ],
        'product': [
            '这台盲文点显器型号是Braille-Q，卖家说支持蓝牙连接。帮我判断是否适合我。',
            '我用iPhone，使用旁白读屏。',
            '主要读中文消息和长文章，也需要输入文字。',
            '我能熟练读盲文，喜欢实体翻页键，主要放桌面使用。',
            '刚才说错了，我改用安卓手机和TalkBack。',
            '现在按已有信息判断这件商品。',
        ],
    }
    rows, model_outputs = [], []

    def save():
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(dict(kind='synthetic typed live dual-entry test', rows=rows,
            model_outputs=model_outputs), ensure_ascii=False, indent=2), encoding='utf-8')

    async with httpx.AsyncClient(timeout=65, trust_env=False) as client:
        async def complete(messages):
            response = await client.post(relay.rstrip('/') + '/llm', json=dict(
                model='qwen3.8-flash', messages=messages, temperature=0.2,
                max_tokens=4096, enable_thinking=False, response_format={'type': 'json_object'}))
            response.raise_for_status()
            content = response.json()['choices'][0]['message']['content']
            model_outputs.append(content)
            return content

        for entry, texts in scenarios.items():
            if selected and entry != selected:
                continue
            service, state = TaskService(complete, timeout=65), None
            for turn, text in enumerate(texts, 1):
                row = dict(entry=entry, turn=turn, text=text)
                try:
                    result = await service.process_turn(dict(scene='aid', shopping_entry=entry,
                        state=state, text=text))
                    row['result'] = result
                    state = result['state']
                    current = state['shopping']
                    answered = {item['key'] for item in current.get('clarifications', [])}
                    pending = current.get('dialogue_pending')
                    assert not pending or pending not in answered, 'asked an already answered/skipped topic'
                    if entry == 'needs':
                        assert not current['objects'], 'needs entry invented a product'
                        if turn == 4:
                            assert pending is None, 'all three explicit conditions were not retained'
                        if turn == 5:
                            assert not current['active'], 'stop failed'
                    else:
                        assert len(current['objects']) == 1
                        assert not result['evidence'], 'fictional candidate borrowed registered sources'
                        if turn == 6:
                            assert pending is None, 'answered product topics repeated'
                            compatibility = next(item for item in current['clarifications']
                                if item['key'] == 'braille_display.compatibility')
                            assert 'TalkBack' in compatibility['value'], 'correction did not replace old device'
                    if pending:
                        assert result['next_steps'][0] in result['speech'], 'follow-up is not spoken'
                    row['passed'] = True
                    print(f'{entry} {turn}: PASS; next={pending}', flush=True)
                except Exception as error:
                    row.update(passed=False, error=f'{type(error).__name__}: {error}')
                    print(f'{entry} {turn}: FAIL {row["error"]}', flush=True)
                    rows.append(row)
                    save()
                    break
                rows.append(row)
                save()
    return bool(rows) and all(row['passed'] for row in rows)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--relay', default='http://127.0.0.1:7893')
    parser.add_argument('--entry', choices=['needs', 'product'])
    parser.add_argument('--output', type=Path, default=ROOT / 'outputs/verification/2026-11-06-dual-entry-live.json')
    args = parser.parse_args()
    raise SystemExit(0 if asyncio.run(run(args.relay, args.output, args.entry)) else 1)
