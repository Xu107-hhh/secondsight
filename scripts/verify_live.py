"""Sequential real-service release checks; outputs first answers, no signed states.
API timing is not phone speech latency. Run against a local or authorized preview.
"""
import argparse
import base64
import json
import math
import statistics
import time
from pathlib import Path

import httpx


def run(args):
    assets = Path(__file__).resolve().parents[1] / 'docs' / 'validation-pack' / 'assets'
    def image(name, number):
        path = assets / name
        mime = 'webp' if path.suffix == '.webp' else 'png'
        return {'id': 'photo-' + str(number), 'label': name,
                'data_url': f'data:image/{mime};base64,' + base64.b64encode(path.read_bytes()).decode()}
    report = {'origin': args.origin, 'environment': 'sequential HTTP real cloud calls; not a phone test', 'records': []}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    def save():
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    with httpx.Client(base_url=args.origin, timeout=70) as client:
        def post(label, route, payload):
            start = time.perf_counter()
            response = client.post(route, json=payload)
            ms = round((time.perf_counter() - start) * 1000)
            result = response.json()
            record = {'label': label, 'path': route, 'status': response.status_code, 'ms': ms, 'retry': 0,
                      'question': payload.get('text'), 'images': [x['label'] for x in payload.get('images', [])],
                      'result': {k: v for k, v in result.items() if k != 'state'}}
            report['records'].append(record); save()
            print(label, response.status_code, ms, flush=True)
            return result if response.is_success else None
        picture = image('m01.png', 1)
        for index in range(args.visual_rounds):
            kind = 'describe' if index % 2 == 0 else 'read'
            post(f'visual-{index + 1}-{kind}', '/task/visual', {'kind': kind, 'image': picture})
        tasks = [
            [('clear-parameters', ['m01.png'], '我主要在家看纸质书，偶尔也会带出门。请帮我读一下这台的型号、屏幕大小、机身重量和标称续航，先别替我判断一定适不适合。')],
            [('snow-first', ['m02.webp'], '我在考虑买这款Snow 12，在家看纸质书，看累了希望能听朗读。这台买来就能把文字读给我听吗？'),
             ('snow-supplement', ['m02.webp', 'm03.png'], '商家又发来这一页说明。请结合它看看，现在能确认我准备买的这一台吗，还缺什么信息？'),
             ('snow-simulated-seller', ['m02.webp', 'm03.png'], '我问清楚了，商品选项标的是不含OCR和文字转语音的版本，尚未升级。我还是希望看累了能听，接下来该确认什么？')],
            [('switch-start', ['m01.png'], '我主要在家看纸质书，偶尔带出门，读累了想听朗读。先记下这款的型号、屏幕、机身重量和标称续航，告诉我还有什么关键点不能确定。'),
             ('switch-luna', ['m01.png', 'm04.png', 'm05.png'], '我换成这款了。请更新当前型号和这些参数，算一下机身比上一款轻多少。我的阅读和听读需求没变，这款的朗读功能现在能确认吗？')],
        ]
        for task in tasks:
            state = None
            for label, names, question in task:
                payload = {'text': question, 'images': [image(name, i + 1) for i, name in enumerate(names)]}
                if state: payload['state'] = state
                result = post(label, '/task/turn', payload)
                if result: state = result.get('state')
        state = None
        for remaining, expected in [('24小时', '线上申请'), ('4小时', '现场提出申请'), ('6小时05分钟', '线上申请'),
                                    ('6小时', '线上申请'), ('5小时55分钟', '现场提出申请'), ('60分钟', '截止点'), ('59分钟', '常规申请时限已过')]:
            result = post('rail-' + remaining, '/task/turn', {'text': '我有高铁票，现在距发车还有' + remaining + '，怎么申请进站引导？', 'state': state})
            record = report['records'][-1]
            record['expected_channel_present'] = bool(result and expected in result.get('answer', ''))
            if result: state = result.get('state')
            save()
    report['timing'] = {}
    for route in ['/task/visual', '/task/turn']:
        samples = sorted(r['ms'] for r in report['records'] if r['path'] == route and r['status'] == 200)
        report['timing'][route] = {'successful_samples': len(samples), 'median_ms': statistics.median(samples) if samples else None,
                                    'p95_ms': samples[math.ceil(len(samples) * .95)-1] if samples else None}
    report['http_failures'] = sum(r['status'] != 200 for r in report['records'])
    save()
    print(json.dumps({'timing': report['timing'], 'http_failures': report['http_failures']}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', default='http://127.0.0.1:7890')
    parser.add_argument('--visual-rounds', type=int, default=20)
    parser.add_argument('--output', type=Path, required=True)
    run(parser.parse_args())
