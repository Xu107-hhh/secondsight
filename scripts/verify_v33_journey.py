"""Opt-in real-model journey checks. Synthetic data; no reservation or user study."""
import argparse
import copy
import json
import subprocess
import time
from pathlib import Path

import httpx


def run(args):
    if args.output.exists():
        raise SystemExit('Use a new output path so first failures remain intact.')
    report = {'source_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(),
              'scope': 'Real API and real extraction model; synthetic itinerary, not phone/TalkBack/user testing.',
              'records': [], 'checks': {}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    def save():
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    with httpx.Client(base_url=args.origin, timeout=70) as client:
        def post(label, payload, expected=200):
            start = time.perf_counter()
            response = client.post('/task/turn', json=payload)
            data = response.json()
            report['records'].append({'label': label, 'question': payload.get('text'),
                                      'status': response.status_code, 'expected_status': expected,
                                      'ms': round((time.perf_counter() - start) * 1000),
                                      'result': {key: value for key, value in data.items() if key != 'state'}})
            save(); print(label, response.status_code, flush=True)
            if response.status_code != expected:
                raise RuntimeError(label + ': unexpected status (raw response saved)')
            return data
        def confirm(label, result):
            draft = result['travel_draft']
            return post(label, {'state': result['state'], 'text': '', 'travel_update': {
                key: draft[key] for key in ('task_id', 'base_revision', 'upserts', 'remove_ids')}})
        first = post('natural-two-legs', {'action': 'travel_draft', 'text':
            '我要核对两段中国大陆国内行程。第一段是24小时后从杭州东到上海虹桥的高铁，需要进站引导；'
            '第二段是30小时后从上海虹桥到北京首都的国内航班，东航实际承运，航班号MU5101，我要带导盲犬。'})
        report['checks']['draft_not_confirmed'] = not first['state'].get('journey', {}).get('legs')
        editable = copy.deepcopy(first)
        # The original question does not name the rail operator. This is an
        # explicit synthetic user correction on the confirmation card, not an
        # inference credited to the model. Preserve the original draft record.
        for entry in editable['travel_draft']['upserts']:
            if entry.get('mode') == 'rail' and entry.get('operator') is None:
                entry['operator'] = 'CR'
                report.setdefault('manual_clarifications', []).append({
                    'leg_id': entry['id'], 'field': 'operator', 'value': 'CR',
                    'source': 'Synthetic user explicitly confirms China Railway on the editable card'})
        first_confirmed = confirm('confirm-two-legs', editable)
        legs = first_confirmed['journey_view']['legs']
        report['checks']['two_legs'] = len(legs) == 2
        report['checks']['both_legs_have_guidance'] = all(leg['result']['status'] == 'has_guidance' for leg in legs)
        if len(legs) != 2:
            save(); raise RuntimeError('Extraction did not produce two legs; inspect saved first answer.')
        original_rail = next(leg for leg in legs if leg['mode'] == 'rail')
        change = post('natural-change-carrier', {'state': first_confirmed['state'], 'action': 'travel_draft',
            'text': '只把第二段航空的实际承运人改为国航，航班号改为CA1801，起飞时间和第一段铁路都不变。'})
        report['checks']['change_awaits_confirmation'] = change['state'] == first_confirmed['state']
        changed = confirm('confirm-carrier-change', change)
        rail = next(leg for leg in changed['journey_view']['legs'] if leg['mode'] == 'rail')
        air = next(leg for leg in changed['journey_view']['legs'] if leg['mode'] == 'air')
        report['checks']['rail_inputs_preserved'] = all(rail.get(k) == original_rail.get(k) for k in
            ('id', 'mode', 'operator', 'services', 'scope', 'departure_at', 'origin', 'destination'))
        report['checks']['ca_window_updated'] = '48小时' in air['result']['answer'] and '已过' in air['result']['answer']
        report['checks']['old_air_sources_removed'] = not any(e['source_id'].startswith('air-ceair') for e in air['result']['evidence'])
        revoke = post('natural-time-withdrawal', {'state': changed['state'], 'action': 'travel_draft',
            'text': '第二段飞机改签了，现在起飞日期时间不确定，请撤回旧起飞时间。'})
        withdrawn = confirm('confirm-time-withdrawal', revoke)
        air_after = next(leg for leg in withdrawn['journey_view']['legs'] if leg['mode'] == 'air')
        report['checks']['unknown_time_not_reused'] = air_after['departure_at'] is None and bool(air_after['result']['missing'])
        stale = dict(task_id=withdrawn['state']['id'], base_revision=first_confirmed['state']['revision'], upserts=[], remove_ids=[])
        post('reject-stale-confirmation', {'state': withdrawn['state'], 'travel_update': stale}, expected=409)
        report['checks']['stale_rejected'] = True
    report['passed'] = all(report['checks'].values())
    save(); print(json.dumps({'passed': report['passed'], 'checks': report['checks']}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', default='http://127.0.0.1:7893')
    parser.add_argument('--output', required=True, type=Path)
    run(parser.parse_args())
