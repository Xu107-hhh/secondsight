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


def recommendation_intent(text):
    """Recognize requests for selection, without treating a preference as a request."""
    for clause in re.split(r'[，,。；;\n]',text):
        if re.search(r'不(?:用|要|需要|必|想).*推荐|先不.*推荐|不能推荐|无法推荐|暂不推荐',clause):
            continue
        if '推荐' in clause and not re.search(r'(?:卖家|商家|客服|店员).{0,8}推荐',clause):
            return True
        if (re.search(r'哪种|哪些|什么|哪类',clause) and re.search(r'材质|材料',clause)
                and re.search(r'符合|适合|合适|更轻|结实|耐用|怎么选|比较好',clause)):
            return True
        if re.search(r'(?:哪[些个种款]|什么|几个|靠谱|可靠|值得).{0,8}品牌|品牌.{0,6}(?:哪个好|怎么选)',clause):
            return True
        if re.search(r'哪(?:一)?[个根件台款种].{0,12}(?:更适合|值得|合适|该买|要买|好)|帮我选|该买哪|值得买吗|适合买',clause):
            return True
        if re.search(r'帮我(?:挑挑|挑选|选选|选一下|挑一下)|怎么挑|怎么选|如何选|选什么|买什么|买哪|建议(?:你|您)?(?:选|买|考虑)|首选|优先考虑',clause):
            return True
    return False


def recommendation_query(result, action, text):
    state=result.get('state',{})
    if action!='turn' or state.get('domain')!='aid':
        return None
    if result.get('meta',{}).get('input_kind','relevant')!='relevant':
        return None
    if not (result.get('meta',{}).get('recommendation_required') or recommendation_intent(text) or recommendation_intent(result.get('answer',''))):
        return None
    import shopping_service
    current=state.get('shopping') or {}
    category=shopping_service.infer_category(text)
    if category=='unknown':
        category=current.get('category') or state.get('category') or 'unknown'
    labels=dict(cane='盲杖',magnifier='助视器',audio_player='听书机',braille_display='盲文点显器',
                wearable='视障辅助穿戴设备',injection_aid='注射辅助用品',other_aid='残障辅助用具')
    label=labels.get(category,'视障辅具')
    context=text+' '+ ' '.join(str(n.get('value','')) for n in current.get('needs',[]))
    objectives=[name for name,pattern in dict(lightweight=r'轻巧|轻便|轻量|轻一点',
        durability=r'结实|耐用|牢固',portable=r'便携|携带|带出门',easy_operation=r'易操作|操作简单|容易使用').items()
        if re.search(pattern,context)]
    attributes=[]
    if re.search(r'材质|材料',text):attributes.append('material_comparison')
    if re.search(r'品牌',text):attributes.append('brands')
    if not attributes:attributes=['product_recommendations']
    models=[o['identity']['model'] for o in current.get('objects',[]) if o.get('identity')
            and re.fullmatch(r'[\w .+()/-]{2,100}',o['identity'].get('model',''))]
    # Only public category/model labels and closed-list criteria leave this boundary.
    return json.dumps(dict(kind='recommendation',model=label,category=category,attributes=attributes,
                           objectives=objectives,models=models[:2]),ensure_ascii=False,sort_keys=True)


def search_query(result, action, text, previous_state=None):
    recommendation=recommendation_query(result,action,text)
    if recommendation:
        return recommendation
    if result.get('meta', {}).get('input_kind') in ('off_topic', 'unclear', 'help'):
        return None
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
    request = json.loads(query)
    expected = request['model']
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
    recommendation = request.get('kind')=='recommendation'
    if not recommendation and not any(normalize(expected) in normalize(str(available[i].get('title', '')) + available[i]['url']) for i in indices):
        raise ValueError('sources do not identify the requested model')
    candidates=[]
    candidate_sources={}
    if recommendation:
        records=parsed.get('candidates',[])
        if not isinstance(records,list) or len(records)>4:
            raise ValueError('invalid recommendations')
        for candidate in records:
            if not isinstance(candidate,dict):raise ValueError('invalid candidate')
            name,cites=candidate.get('name'),candidate.get('citations')
            if (not isinstance(name,str) or not 2<=len(name)<=80 or not normalize(name)
                    or not isinstance(cites,list) or not cites
                    or any(type(i) is not int or i not in indices for i in cites)
                    or name not in summary
                    or not any(normalize(name) in normalize(str(available[i].get('title',''))+available[i]['url']) for i in cites)):
                raise ValueError('candidate has no identifying cited source')
            candidates.append(name)
            for index in cites:candidate_sources.setdefault(index,[]).append(name)
        if any(field in request['attributes'] for field in ('brands','product_recommendations')) and not candidates:
            raise ValueError('no sourced recommendation candidates')
    today = datetime.now(timezone.utc).date().isoformat()
    evidence = []
    for i in dict.fromkeys(indices):
        source = available[i]
        evidence.append(dict(source_id='web-' + hashlib.sha256(source['url'].encode()).hexdigest()[:20],
            title=str(source.get('title') or source['url'])[:300], url=source['url'],
            quote='联网模型综合摘要（不是网页逐字引文）：' + summary,
            location='检索日期' + today + '；摘要未独立逐字核验，未确认当前所售配置', verified_on=''))
        if recommendation:
            evidence[-1]['recommendation_candidates']=candidate_sources.get(i,[])
    return summary, evidence


def recommendation_unavailable(result, previous=None, evidence=()):
    """A required lookup failure must never reveal the ungrounded draft."""
    answer=('已联网取得一些资料，来源保留在下方，但本轮还没形成可靠的推荐结论，暂不列出品牌或材质排名。你已说明的需求会保留。' if evidence else
        '这次联网没有取得足够可核对的推荐依据，我先不给具体品牌或材质排名。可以稍后重试；你已说明的需求会保留。')
    result['answer']=result['speech']=result['state']['answer']=answer
    result['evidence']=result['state']['evidence']=list(evidence)
    result['state']['selected_source_ids']=[e['source_id'] for e in evidence]
    result['next_steps']=result['state']['next_steps']=[]
    result['missing']=result['state']['missing']=['基于联网资料的推荐结论' if evidence else '可追溯的联网推荐依据']
    current=result['state'].get('shopping') or {}
    current['dialogue_pending']=None
    current['dialogue_asked']=list((previous or {}).get('shopping',{}).get('dialogue_asked',[]))
    current['product_guidance']=None
    if result['state'].get('history') and result['state']['history'][-1].get('role')=='assistant':
        result['state']['history'][-1]['text']=answer
    return result


class ShoppingWeb:
    def __init__(self, call, timeout=12, ttl=300, failure_ttl=30, compose=None,recommendation_timeout=35):
        self.call, self.timeout, self.ttl = call, timeout, ttl
        self.cache = {}
        self.failed = {}
        self.failure_ttl = failure_ttl
        self.slots = asyncio.Semaphore(2)
        self.compose = compose
        self.recommendation_timeout=recommendation_timeout

    async def enhance(self, result, action, text, previous_state=None, *, deadline=None):
        query = search_query(result, action, text, previous_state)
        if not query:
            return result
        required=json.loads(query).get('kind')=='recommendation'
        out = copy.deepcopy(result)
        state = out['state']
        started = time.monotonic()
        search_timeout=self.recommendation_timeout if required else self.timeout
        deadline = deadline if deadline is not None else started + search_timeout + 12
        if deadline - started < 1:
            out['meta']['web_search'] = dict(status='budget_exhausted',cached=False,latency_ms=0)
            return recommendation_unavailable(out,previous_state) if required else out
        cached = False
        calls = 0
        retrieved_evidence=[]
        synthesis_failure=None
        refresh = bool(re.search(r'重新|再查|刷新|最新', text))
        if not refresh and started - self.failed.get(query, float('-inf')) < self.failure_ttl:
            out['meta']['web_search'] = dict(status='cooldown', cached=False, latency_ms=0)
            return recommendation_unavailable(out,previous_state) if required else out
        try:
            entry = self.cache.get(query)
            if not refresh and entry and started - entry[0] < self.ttl:
                summary, evidence = copy.deepcopy(entry[1]); cached = True
            else:
                async def execute():
                    async with self.slots:
                        return await self.call(query)
                calls += 1
                data = await asyncio.wait_for(execute(), min(search_timeout,deadline-time.monotonic()))
                summary, evidence = parse_search(data, query)
                if len(self.cache) >= 128:
                    self.cache.pop(next(iter(self.cache)))
                self.cache[query] = (time.monotonic(), (summary, evidence))
                self.failed.pop(query, None)
            authored = required or out.get('meta', {}).get('model_authored', False)
            if authored and not (re.search(r'资料|检索|网页|来源', summary) and re.search(r'确认|未核|不能|不确定|尚', summary)):
                raise ValueError('search reply missing source/scope limitations')
            retrieved_evidence=evidence
            if authored:
                remaining = min(12,deadline-time.monotonic())
                if self.compose is None:
                    status = 'synthesis_unavailable'
                elif remaining < 1:
                    status = 'budget_exhausted'
                else:
                    calls += 1
                    try:
                        out = await asyncio.wait_for(self.compose(out,summary,evidence,text,previous_state),remaining)
                        state = out['state']
                        status = 'found'
                    except asyncio.CancelledError:
                        raise
                    except Exception as error:
                        status = 'synthesis_failed'
                        reasons={'Recommendation brand is not in retrieved candidates':'brand_metadata',
                            'Unretrieved brand or model in recommendation':'unretrieved_name',
                            'Unretrieved Chinese brand in recommendation':'unretrieved_name',
                            'Unretrieved named recommendation':'unretrieved_name',
                            'Search qualification missing':'source_qualification',
                            'Search synthesis did not pass reply checks':'reply_checks'}
                        synthesis_failure='timeout' if isinstance(error,TimeoutError) else reasons.get(str(error),'invalid_synthesis')
            else:
                answer = ('我查到一些联网资料，检索摘要是：' + summary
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
            answer = out['answer'] if out.get('meta', {}).get('model_authored') else out['answer'] + '\n联网资料这次暂时没核对到，我们可以继续用已有的商品说明。'
            out['answer'] = out['speech'] = state['answer'] = answer
            status = 'unavailable'
        if state.get('history') and state['history'][-1].get('role') == 'assistant':
            state['history'][-1]['text'] = out['answer']
        if required and status!='found':
            out=recommendation_unavailable(out,previous_state,retrieved_evidence)
        out['meta']['llm_calls'] += calls
        out['meta']['web_search'] = dict(status=status, cached=cached,
            latency_ms=round((time.monotonic() - started) * 1000))
        if required:out['meta']['web_search']['required']=True
        if synthesis_failure:out['meta']['web_search']['synthesis_failure']=synthesis_failure
        return out
