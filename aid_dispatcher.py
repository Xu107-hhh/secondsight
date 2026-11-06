"""One task-local plan per turn; visual instructions remain model proposals."""
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field


class InputAssessment(BaseModel):
    """Routing metadata only; a guidance turn supplies no shopping records."""
    model_config = ConfigDict(extra='ignore', str_strip_whitespace=True)
    input_kind: Literal['relevant', 'unclear', 'off_topic', 'help'] = 'relevant'
    answer: str = Field(min_length=1, max_length=6000)


INPUT_RULES = (
    '\n先判断本轮输入与辅具选购是否相干，在同一个JSON顶层返回input_kind。'
    'relevant：正常选购、需求、体验、更正、停止或当前商品的简短追问，继续按选购schema输出。'
    '必须结合历史理解“重一点”“不知道”“不要了”等短答，不能仅因短或没有辅具关键词判为不相干。'
    'unclear：误识别、重复碎片、指代不明且上下文和当前图片均不能确定意思；'
    'off_topic：明确与选购无关的闲聊或误输入；help：询问本功能怎么用、为什么没给依据等使用问题。'
    '后三类只需返回input_kind和answer，不要求shopping_update、domain、goal；'
    'answer直接用自然中文回应，unclear温和请重说并问想了解哪一点，'
    'off_topic简短说明这里可帮助选辅具，再用一个问题引导说出辅具或使用困难；'
    'help先回应使用问题，再引导用户指出想核对的结论或继续选购。'
    'off_topic不要继续闲聊或反问无关话题，例如用户问午餐吃什么，不要再问他想吃什么。'
    'unclear只问一次，重说或关注点二选一，不连续提出两个问题。'
    '询问“为什么买辅具没给来源、帮我看看有来源”是在反馈本应用的回答依据，'
    '不是询问辅具产品联网技术，不解释底层联网原理，不用超出服务范围回避。'
    '应承认用户想核对依据；有可核实的具体结论时按已有资料说明，'
    '本轮未指定结论时可请指出哪一句或哪件商品，以便核对；'
    '不能臆测未引用的原因，不能把没有显示引用说成该结论已有可靠依据。'
    '不责怪用户，不说服务故障或请稍后重试，不编造已联网、已查到来源或故障原因，不作商品参数判断。'
    '这三类不提取事实、不修改或结束原选购、不要求反复补拍。'
    '背景中有人脸或非辅具画面，不代表用户的选购提问不相干；先按文字和历史判断。'
    '明确要求看普通物品、读字或查出行时沿用对应场景规则，不当成误输入；'
    '询问某件商品具体参数的来源仍是relevant，不用help绕过证据核验。'
    '此输入分流规则优先于前文要求必须输出shopping_update的规定。'
)


class VisualGuidance(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    target: str = Field(min_length=1, max_length=80)
    instruction: str = Field(min_length=1, max_length=160)
    action: Literal['reposition_camera', 'hold', 'fold_two_hands', 'experience', 'provide_text']
    image_ids: list[str] = Field(min_length=1, max_length=4)


class TurnPlan(BaseModel):
    route: Literal['finish', 'correction', 'needs', 'attributes', 'decision']
    fields: list[str] = Field(default_factory=list)
    identity_question: bool = False
    product_followup: bool = False


def plan(current, previous, update, text):
    import re
    fields = list(update.question_attributes or ([update.question_attribute] if update.question_attribute else []))
    obj = next((o for o in current['objects'] if o['id'] == current['current_object_id']), None)
    pending = previous.get('product_guidance') or {}
    display = bool(re.search(r'不知道型号|不清楚型号|没(?:有)?找(?:到|着)(?:型号|标签)|看不清(?:型号|标签)|标签看不清', text))
    returning_needs = update.entry_mode == 'needs' and not fields and not display and not update.constraints
    if (not fields and not returning_needs and (update.constraints or display) and obj
            and update.object_action == 'keep' and pending.get('object_id') == obj['id']
            and pending.get('identity') == obj.get('identity')):
        fields = list(pending.get('fields', []))
    identity = bool(obj and not obj.get('identity') and re.search(r'什么型号|哪个型号|型号是什么', text))
    product = bool(fields or identity or obj and (update.intent == 'compare' or update.compare_requested
                                                or update.seller_claims or update.details or update.visual_guidance))
    if not current['active']:
        route = 'finish'
    elif current.get('pending_question_key'):
        route = 'correction'
    elif current.get('entry_mode') == 'needs' and not product and update.intent != 'stop':
        route = 'needs'
    elif obj and fields:
        route = 'attributes'
    else:
        route = 'decision'
    return TurnPlan(route=route, fields=fields, identity_question=identity,
                    product_followup=product and route not in ('finish', 'correction', 'needs'))


def visual_followup(current, reply, proposal, image_ids):
    """Accept a bounded viewing request, never use it as product evidence."""
    if not proposal or not reply.get('missing'):
        return None
    if not set(proposal.image_ids).issubset(set(image_ids)):
        return None
    denied = {c['action'] for c in current.get('action_constraints', [])}
    if proposal.action in denied:
        return None
    # Also check language: an incorrect action label cannot bypass remembered limits.
    import re
    checks = {'reposition_camera': r'转|翻|镜头|对准|移动|拍',
              'hold': r'拿起|举起|握|拿住', 'fold_two_hands': r'双手|折叠|折起',
              'experience': r'试用|体验|试一试'}
    if any(re.search(checks[action], proposal.instruction) for action in denied if action in checks):
        return None
    if re.search(r'告诉我.{0,16}(?:金额|价格)|标签进入画面|看不到金额|确保.{0,12}(?:清晰|可见)|(?:找到|找出|辨认|读出).{0,8}(?:价签|标签|价格|型号)|对准.{0,16}(?:价格数字|价格区域|币种)', proposal.instruction):
        return None
    if proposal.instruction.count('？') + proposal.instruction.count('?') > 1:
        return None
    if proposal.instruction == current.get('last_visual_instruction'):
        return None
    return proposal.instruction


def conclusion_only(answer):
    """Specialist replies supply conclusions; dispatcher owns viewing requests."""
    import re
    sentences = re.findall(r'[^。！？?\n]+[。！？?]?|\n', answer)
    return ''.join(part for part in sentences if not (
        re.search(r'镜头|拍一张|截图.{0,8}金额', part)
        and re.search(r'请|建议|要查|如果|告诉我|慢慢|方便', part))).strip()
