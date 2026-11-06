"""Bounded, source-linked web summaries; never catalogue facts or seller claims."""
import asyncio
import copy
import hashlib
import ipaddress
import json
import re
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit


def search_query(result, action, text, previous_state=None):
    state = result.get('state', {})
    shopping = state.get('shopping') or {}
    if (action != 'turn' or state.get('domain') != 'aid' or not shopping.get('active')
            or shopping.get('entry_mode') == 'needs' or shopping.get('pending_question_key')):
        return None
    obj = next((o for o in shopping.get('objects', []) if o['id'] == shopping.get('current_object_id')), None)
    identity = (obj or {}).get('identity') or {}
    model = identity.get('model', '')
    if not isinstance(model, str) or not re.fullmatch(r'[\w .+()/-]{2,100}', model):
        return None
    if result.get('evidence') and not re.search(r'联网|网上|最新|查一下', text):
        return None
    patterns = {
        'smart_features': r'智能功能|智能', 'extended_length': r'展开|长度|多长',
        'telescopic': r'伸缩', 'weight': r'重量|多重',
        'total_price': r'价格|售价|多少钱', 'compatibility': r'兼容|适配什么'}
    explicit = [field for field, pattern in patterns.items() if re.search(pattern, text)]
    asked_fields = [field for field, pattern in patterns.items() if any(
        re.search(pattern, part) and re.search(r'吗|么|多少|多长|多重|什么|是否|能否|[？?]|查|核对', part)
        for part in re.split(r'[，,。；;\n]', text))]
    previous = (previous_state or {}).get('shopping') or {}
    old_obj = next((o for o in previous.get('objects', []) if o.get('id') == previous.get('current_object_id')), {})
    old_identity = old_obj.get('identity') or {}
    fresh_model = (model, identity.get('version', '')) != (old_identity.get('model'), old_identity.get('version', ''))
    lookup_request = bool(re.search(r'联网|网上|查询|查一下|重新查|最新|核对.*(?:参数|说明|功能|规格)', text))
    attribute_question = bool(asked_fields)
    newly_shown = fresh_model and (model.casefold() in text.casefold() or bool(state.get('images')))
    # Old unresolved fields are not an instruction to search every subsequent turn.
    if not (lookup_request or attribute_question or newly_shown):
        return None
    fields = sorted(set((explicit if lookup_request else asked_fields) or ['product_specifications']))
    # No personal history, budget, images or user utterance leaves this boundary.
    return json.dumps(dict(model=model, version=identity.get('version', ''),
        category=obj.get('category', 'unknown'), attributes=fields), ensure_ascii=False, sort_keys=True)


def public_url(value):
    if not isinstance(value, str) or len(value) > 2000:
        return False
    try:
        url = urlsplit(value)
        if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password:
            return False
        if url.hostname == 'localhost' or '.' not in url.hostname:
            return False
        try:
            return ipaddress.ip_address(url.hostname).is_global
        except ValueError:
            return True
    except ValueError:
        return False


def parse_search(data, query):
    output = data.get('output', {})
    if output['choices'][0].get('finish_reason') == 'length':
        raise ValueError('incomplete response')
    content = output['choices'][0]['message']['content']
    if isinstance(content, list):
        content = ''.join(item.get('text', '') for item in content if isinstance(item, dict))
    content = re.sub(r'^```(?:json)?\s*|\s*```$', '', content.strip())
    parsed = json.loads(content)
    expected = json.loads(query)['model']
    if parsed.get('model') != expected:
        raise ValueError('model mismatch')
    summary, indices = parsed.get('summary'), parsed.get('citations')
    if (not isinstance(summary, str) or not 1 <= len(summary) <= 700
            or not isinstance(indices, list) or not indices or len(indices) > 4
            or any(type(i) is not int for i in indices)):
        raise ValueError('invalid summary')
    available = {r['index']: r for r in output.get('search_info', {}).get('search_results', [])
                 if isinstance(r, dict) and type(r.get('index')) is int and public_url(r.get('url'))}
    if any(i not in available for i in indices):
        raise ValueError('untraceable citation')
    normalize = lambda value: re.sub(r'[^\w]', '', value).casefold()
    if not any(normalize(expected) in normalize(str(available[i].get('title', '')) + available[i]['url']) for i in indices):
        raise ValueError('sources do not identify the requested model')
    today = datetime.now(timezone.utc).date().isoformat()
    evidence = []
    for i in dict.fromkeys(indices):
        source = available[i]
        evidence.append(dict(source_id='web-' + hashlib.sha256(source['url'].encode()).hexdigest()[:20],
            title=str(source.get('title') or source['url'])[:300], url=source['url'],
            quote='联网模型综合摘要（不是网页逐字引文）：' + summary,
            location='检索日期' + today + '；摘要未独立逐字核验，未确认当前所售配置', verified_on=''))
    return summary, evidence


class ShoppingWeb:
    def __init__(self, call, timeout=12, ttl=300, failure_ttl=30):
        self.call, self.timeout, self.ttl = call, timeout, ttl
        self.cache = {}
        self.failed = {}
        self.failure_ttl = failure_ttl
        self.slots = asyncio.Semaphore(2)

    async def enhance(self, result, action, text, previous_state=None):
        query = search_query(result, action, text, previous_state)
        if not query:
            return result
        out = copy.deepcopy(result)
        state = out['state']
        started = time.monotonic()
        cached = False
        refresh = bool(re.search(r'重新|再查|刷新|最新', text))
        if not refresh and started - self.failed.get(query, float('-inf')) < self.failure_ttl:
            out['meta']['web_search'] = dict(status='cooldown', cached=False, latency_ms=0)
            return out
        try:
            entry = self.cache.get(query)
            if not refresh and entry and started - entry[0] < self.ttl:
                summary, evidence = copy.deepcopy(entry[1]); cached = True
            else:
                async def execute():
                    async with self.slots:
                        return await self.call(query)
                data = await asyncio.wait_for(execute(), self.timeout)
                summary, evidence = parse_search(data, query)
                if len(self.cache) >= 128:
                    self.cache.pop(next(iter(self.cache)))
                self.cache[query] = (time.monotonic(), (summary, evidence))
                self.failed.pop(query, None)
            answer = (out['answer'] + '\n联网资料补充：' + summary
                + '\n这些还没有独立核验，也不能直接代表你面前这件的配置。我们再对照商品标注，确认是不是同款同版本，好吗？')
            out['answer'] = out['speech'] = state['answer'] = answer
            out['evidence'] = state['evidence'] = [*out.get('evidence', []), *evidence]
            state['selected_source_ids'] = [e['source_id'] for e in state['evidence']]
            status = 'found'
        except asyncio.CancelledError:
            raise
        except Exception:
            if len(self.failed) >= 128:
                self.failed.pop(next(iter(self.failed)))
            self.failed[query] = time.monotonic()
            answer = out['answer'] + '\n联网资料这次暂时没核对到，我们可以继续用已有的商品说明。'
            out['answer'] = out['speech'] = state['answer'] = answer
            status = 'unavailable'
        if state.get('history') and state['history'][-1].get('role') == 'assistant':
            state['history'][-1]['text'] = out['answer']
        out['meta']['llm_calls'] += 0 if cached else 1
        out['meta']['web_search'] = dict(status=status, cached=cached,
            latency_ms=round((time.monotonic() - started) * 1000))
        return out
