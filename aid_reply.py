"""Model-authored prose with bounded acceptance checks, never template fallback."""
import json
import re
from pydantic import BaseModel, ConfigDict, Field
import aid_dialogue


class Draft(BaseModel):
    model_config = ConfigDict(extra='ignore')
    answer: str = Field(min_length=1, max_length=6000)
    followup_topic: str | None = Field(default=None, max_length=80)


class RecommendationDraft(Draft):
    recommended_brands: list[str] = Field(default_factory=list,max_length=4)


RULES = (
    '\n输出紧凑JSON，不缩进、不罗列默认空字段。最终answer由你完整生成并直接播报，不写正在核对，不等待程序补句。'
    'JSON必须含answer、domain=aid、goal=视障辅具选购、shopping_update；其他默认空数组/null省略。'
    'sources是服务端厂家资料，只用于回答和引用，绝不能复制进seller_claims或details冒充本轮卖家/用户材料。'
    '问题只写一个问号，不另加第二个举例问句。followup_topic是JSON顶层字段，不在shopping_update内。'
    '通常2至3短句、80至140字，保留数值、否定、来源与适用条件；复杂问题可更长，不截断。'
    '不介绍用户没问、也没选中的其他型号；预算和尺寸是用户条件，不是商品已知参数。'
    '用你称呼，语气自然不客套；先回应本轮需要，说明对用户日常任务的实际影响；尊重已有习惯，考虑操作、学习和持续费用，'
    '不宣传新技术、不劝买、不由视障身份猜能力。未验证功能/耐用/开通不能承诺。'
    '偏好边界不清且实物只部分涉及该偏好时，先简述已见差异，再温和确认一次是否接受；'
    '例如不想要某颜色与双色商品，不能只报颜色或直接断言不适合。明确任何该颜色都不要则尊重，不再劝说。'
    '只描述清晰可见外观，不猜比例、位置或材质；像耐心导购，帮助选择，不为成交淡化顾虑。'
    '一个必要追问或展示引导直接写在answer中；不要求用户自己找价签、读型号或核参数。'
    '先利用已有材料回答；已有明确需求、正在判断具体商品且缺证据时，本轮优先问有没有其他相关图片/商品说明，帮用户找所需信息；'
    '仅在补材料无助判断、已无更多材料或需求本身含糊时澄清需求，不以偏好原因追问替代补证。'
    '结合材料来源和实物是否可操作选择下一步：卖家图/网页图/截图优先问有无其他相关图片或商品说明，由你找尺寸等信息；'
    '不默认用户持有实物，不让其靠近、转动、补拍或试用。明确实物在手且方便操作时，才结合画面温和引导。来源不明时不猜，先请求已有材料。'
    '其他图片未必能确定尺寸；只有清晰标注或可靠参照才下结论，不凭照片比例承诺精确尺寸，也不据细杆外观猜伸缩结构。'
    '尊重后续更正和已知限制，不预设未见标签位置；没有更多材料时给出判断边界或换可行办法，不反复索图。'
    '明确材料来源/实物条件时务必用shopping_update.details记录材料场景，value和quote保留本轮原话、origin=user_text；不是商品规格。'
    '旧条件在shopping_context中沿用，不在shopping_update重抄；没有本轮图片不能重复输出旧图observations。'
    '没有本轮图片时省略visual_guidance；不让用户自己找参数。'
    '有个人追问时额外返回followup_topic=对应clarifications主题key；'
    '商品展示/资料问题填product，无追问省略。已答/未知/拒答主题不重复追问。'
    '需求阶段不自行介绍通用功能或推测导入方式；从用户实际困难继续。缺规格时接收商品材料，由你读。'
    '例如缺价格长度，可说：这两项还没看到，方便把商品说明发来吗？我来找标注，再按你的条件判断。'
    '不能要求用户提供/确认/读出具体长度和价格；如果他已经知道或主动提供，正常使用。'
    'next_steps可省略，不把完整历史条件再念一遍。needs回切不播旧商品资料。'
)


def affirmative(pattern, text):
    for match in re.finditer(pattern, text):
        prefix = re.split(r'[，,。；;！？?\n]',text[max(0, match.start()-16):match.start()])[-1]
        if not re.search(r'(?:不能|无法|尚未|不确定|没法|并非|不保证|不|不用|无需|不必)(?:确认|断定|保证|认为|说|方便|建议|确定)?$', prefix):
            return True
    return False


def catalogue_constraints(current, products, sources):
    """Scoped categorical facts only; unknown entries remain unknown."""
    import shopping_service as shopping
    constraints = []
    for obj in current.get('objects', []):
        if not obj.get('identity'):
            continue
        for field in ('foldable', 'telescopic', 'smart_features'):
            fact = shopping.attribute_result(obj['identity'], field, products, sources,
                                            category=obj.get('category'))
            constraints.append(dict(object_id=obj['id'], model=obj['identity']['model'],
                                    field=field, status=fact['status'], value=fact['value']))
    return constraints


def categorical_errors(answer, current, constraints):
    """Catch explicit capability reversals; quoted reports/questions are not assertions.

    This finite capability check does not claim to validate arbitrary prose.
    """
    patterns = {
        'foldable': (r'(?:能|可以|可|支持|能够)折叠|折叠(?:式|款|盲杖)',
                     r'(?:不能|不可以|无法|不可|不支持|没法)折叠|不(?:是|属于)折叠'),
        'telescopic': (r'(?:能|可以|可|支持|能够)伸缩|伸缩(?:式|款|盲杖)',
                      r'(?:不能|不可以|无法|不可|不支持|没法)伸缩|不(?:是|属于)伸缩'),
        'smart_features': (r'(?:有|具备|支持|带有)智能功能',
                           r'(?:没有|无|不具备|不支持)智能功能'),
    }
    failures = []
    for clause in re.split(r'[，,。；;！!\n]|但是|不过|而且|并且|但|而', answer):
        if re.search(r'如果|假如|是否|能否|吗|么|[？?]|不确定|待核|尚未|未确认|不能确认|无法确认|卖家.{0,6}(?:说|称|回复)|你(?:说|提到)|(?:需要|希望|想要|要求)(?:能|可以|支持|可)', clause):
            continue
        target = current.get('current_object_id')
        named = {c['object_id'] for c in constraints if re.search(
            r'(?<![A-Za-z0-9_])' + re.escape(c['model']) + r'(?![A-Za-z0-9_])', clause, re.I)}
        if re.search(r'第一[根件款台]|前一[根件款台]', clause):
            named.add('A')
        if re.search(r'第二[根件款台]', clause):
            named.add('B')
        for label in ('A','B'):
            if re.search(r'(?<![A-Za-z0-9_])'+label+r'(?![A-Za-z0-9_])',clause):
                named.add(label)
        targets = named or {target}
        for constraint in constraints:
            if constraint['object_id'] not in targets:
                continue
            positive, negative = patterns[constraint['field']]
            double_negative = re.search(r'(?:不是|并非|不代表|不等于)(?:不能|不可以|无法|不可|不支持|没法)(?:折叠|伸缩)',clause)
            asserted = True if double_negative and re.search(negative,clause) else False if re.search(negative, clause) else True if re.search(positive, clause) else None
            if asserted is None:
                continue
            known = constraint['status'] == 'supported' and isinstance(constraint['value'], bool)
            if known and asserted != constraint['value']:
                failures.append('能力结论与型号核验不一致：' + constraint['model'] + '/' + constraint['field'])
    return list(dict.fromkeys(failures))


def errors(draft, result, previous, text, constraints=()):
    answer = draft.answer.strip()
    current = result['state']['shopping']
    failures = categorical_errors(answer, current, constraints)
    if answer in ('正在核对', '正在核对。') or re.search(r'https?://', answer):
        failures.append('答复必须完整且不含未验证链接')
    if affirmative(r'保证(?:适合|安全|结实|耐用)|放心买|肯定适合', answer):
        failures.append('不能保证适用性或劝买')
    if (answer.count('？') + answer.count('?') > 2
            or re.search(r'[？?].*(?:另外|还有|此外).*[？?]', answer)):
        failures.append('去掉另外/还有引出的第二个问题，只保留一个追问主题')
    denied = {c['action'] for c in current.get('action_constraints', [])}
    for action, pattern in {'reposition_camera':r'(?:请|方便|可以|把|慢慢).{0,18}(?:转动|移动镜头|对准|翻转)',
                            'hold':r'(?:请|方便|可以|把).{0,12}(?:拿起|举起|握住)',
                            'experience':r'(?:请|可以|先).{0,10}(?:试用|体验一下)'}.items():
        if action in denied and affirmative(pattern, answer):
            failures.append('引导动作违反已知限制:'+action)
    if re.search(r'(?:你|您).{0,8}(?:提供|告诉).{0,16}(?:展开长度和价格|长度和价格|价格和长度|具体参数)', answer):
        failures.append('请求商品说明/画面，由系统找价格长度；不能要求用户自己提供具体参数')
    if affirmative(r'(?:建议您|建议你|建议|请您|请你|请|您先|你先).{0,16}(?:查看|确认|核对).{0,12}(?:规格|参数|长度|价格)', answer):
        failures.append('由系统核对商品信息，不能交给用户自己查参数')
    if re.search(r'(?:请|你先|需要你).{0,12}(?:找到|读出|辨认).{0,8}(?:价签|型号|参数|价格)', answer):
        failures.append('系统负责寻找和读取信息，用户只需展示')
    for field, pattern in {'telescopic':r'(?:这根|这款|它)(?:是|能|可以|支持).{0,3}伸缩',
                           'reading_activation':r'(?:已经|已)(?:开通|激活)朗读'}.items():
        if any(field in str(v) for v in current.get('dispatch', {}).get('fields', [])) and result['missing'] and affirmative(pattern, answer):
            failures.append('不能把待核实属性写成确定结论:'+field)
    verified_evidence = [e for e in result.get('evidence',[]) if not e.get('source_id','').startswith('web-')]
    if re.search(r'厂家(?:确认|资料表明|资料显示)|官方(?:确认|资料显示|资料表明)', answer) and not verified_evidence:
        failures.append('没有经核验来源，不能把转述或观察升级为官方确认')
    if any('到手总价' in gap or '到手价' in gap for gap in result['missing']):
        if re.search(r'(?:售价|价格|到手价)(?:为|是|只有|只要|约)?\s*\d+(?:\.\d+)?元|(?:这根|这款|它)(?:只要|售价|卖|是)\s*\d+(?:\.\d+)?元', answer):
            failures.append('用户预算不是商品价格，缺少价格证据不能报售价')
    # Detect new numeric claims with units; do not treat arbitrary state IDs as evidence.
    support = text + '\n' + result['answer']
    import shopping_service as shopping
    for need in current.get('needs', []):
        if need['key'] == 'budget':
            ceiling = shopping._budget_yuan(need['value'])
            if ceiling is not None:
                support += f' {ceiling:g}元'
    amounts = re.findall(r'\d+(?:\.\d+)?\s*(?:元|厘米|英寸|公斤|千克|克|小时|分钟|米)', answer)
    for amount in amounts:
        if amount.replace(' ', '') not in support.replace(' ', ''):
            failures.append('数值需要当前原话或核验支持:'+amount)
    topic = draft.followup_topic
    if topic and topic != 'product':
        known = aid_dialogue.inferred_keys(current, current['category']) | {
            r['key'] for r in current.get('clarifications', [])}
        if topic not in aid_dialogue.topic_keys(current['category']) or topic in known:
            failures.append('追问主题无效或已经回答:'+topic)
    rejection = re.search(r'(?:不想要|不喜欢|不要)([红蓝黄黑白绿粉紫棕橙灰])色', text)
    if rejection and not re.search(r'任何|一点|只要带|都不要|都不接受',text):
        material = json.dumps(current.get('objects',[]),ensure_ascii=False) + text
        colour = rejection[1]
        mixed = bool(re.search(r'相间|双色',material) and colour in material)
        if mixed and re.search(r'不符合|不适合|换一|其他.{0,6}(?:款|颜色)',answer) and not re.search(r'接受|介意.{0,12}还是|带.{0,6}也',answer):
            failures.append('偏好范围未明确：先说实物为双色，再确认是不接受纯色还是任何该颜色，不直接判不适合')
    if current.get('entry_mode') == 'needs' and re.search(r'先不看|先放下|理清需求', text):
        for obj in current.get('objects', []):
            model = (obj.get('identity') or {}).get('model')
            if model and model in answer:
                failures.append('回需求时不复述旧候选')
    return list(dict.fromkeys(failures))


def compact_context(current):
    """Keep correction IDs and user evidence; omit generated prose and duplicate caches."""
    def clean(value):
        if isinstance(value, dict):
            return {k:clean(v) for k,v in value.items() if k not in (
                'material','verified_facts','verified_images','verified_goal','verified_identity','turn_revision')}
        if isinstance(value,list):
            return [clean(v) for v in value]
        return value
    return clean(current)


def resolve_topic(draft, current):
    """Missing optional metadata must not add a whole model round-trip.

    Infer only a unique unanswered topic from the question clauses; ambiguous
    cases remain unassigned, with the actual question preserved in history.
    """
    if draft.followup_topic or not re.search(r'[？?]', draft.answer):
        return draft
    if current.get('dispatch', {}).get('product_followup'):
        return draft.model_copy(update={'followup_topic':'product'})
    questions = ''.join(re.findall(r'[^。！？?]*[？?]', draft.answer))
    profile = aid_dialogue.profile_category(current['category'])
    known = aid_dialogue.inferred_keys(current,current['category']) | {r['key'] for r in current.get('clarifications',[])}
    matches = [profile+'.'+topic[0] for topic in aid_dialogue.PROFILES[profile]
               if profile+'.'+topic[0] not in known and re.search(topic[3],questions,re.I)]
    if len(matches)==1:
        return draft.model_copy(update={'followup_topic':matches[0]})
    return draft


def normalize_optional_metadata(update, text, has_images, sources=()):
    """Repair literal metadata only; never invent a product or evidence value."""
    import copy
    result=copy.deepcopy(update)
    # A verbatim echo of a supplied catalogue is redundant reference material,
    # not a new seller/user record. Drop only exact, non-user textual echoes;
    # arbitrary invented quotes still reach the strict provenance validator.
    for key in ('seller_claims','details'):
        if isinstance(result.get(key),list):
            result[key]=[record for record in result[key] if not (
                isinstance(record,dict) and record.get('origin') in ('seller_text','user_text')
                and isinstance(record.get('quote'),str) and record['quote'].strip()
                and isinstance(record.get('value'),str) and record['value'] in record['quote']
                and record['quote'] not in text
                and any(record['quote'] in source.get('text','') for source in sources))]
    action_terms = {'experience':r'试|体验', 'hold':r'拿|握|举|抬|持',
                    'reposition_camera':r'镜头|拍|对准|转动|角度|相机', 'fold_two_hands':r'折|双手|收纳'}
    if isinstance(result.get('constraints'),list):
        result['constraints'] = [record for record in result['constraints'] if not (
            isinstance(record,dict) and record.get('action') in action_terms
            and not re.search(action_terms[record['action']],record.get('quote','')))]
    for record in result.get('needs',[]):
        quote=record.get('quote','') if isinstance(record,dict) else ''
        if (quote.startswith('我') and quote not in text and len(quote)>1
                and text.count(quote[1:])==1 and aid_dialogue.is_personal_quote(quote[1:],text)):
            record['quote']=quote[1:]
    if (result.get('entry_mode')=='needs' and result.get('candidate_present') is False
            and result.get('object_action') in ('new','replace')
            and re.search(r'先不看|先放下',text) and not has_images
            and not any(result.get(key) for key in ('identity','seller_claims','details','observations','remove_ids'))):
        result['object_action']='keep'
        result.pop('object_id',None)
        result.pop('object_quote',None)
    return result
