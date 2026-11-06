"""Task-local, source-aware personal clarification for assistive-aid shopping.

Profiles select questions; they do not infer product capabilities or medical fit.
"""
from __future__ import annotations

import copy
import re
from typing import Literal


ClarificationKey = Literal[
    'cane.purpose', 'cane.fit', 'cane.handling',
    'magnifier.task', 'magnifier.effect', 'magnifier.operation',
    'audio_player.content', 'audio_player.controls', 'audio_player.context',
    'braille_display.compatibility', 'braille_display.task', 'braille_display.operation',
    'wearable.task', 'wearable.controls', 'wearable.context',
    'injection_aid.fit', 'injection_aid.confirmation', 'injection_aid.support',
    'generic.task', 'generic.operation', 'generic.support',
]

# Each profile contains exactly the three user-approved decision priorities.
# Literal matches only reuse explicit personal statements; semantic extraction
# remains quote-validated in ShoppingUpdate.clarifications.
PROFILES = {
    'cane': (
        ('purpose', '主要用途', '你主要需要它帮助探路、表明视障身份，还是另有身体支撑需求？', r'探路|身份|表明|支撑|走路|路况'),
        ('fit', '尺寸与路面适配', '你平时用什么长度的盲杖，常走的路面是什么样的？', r'\d{2,3}\s*(?:厘米|cm)|路面|柏油|石子|地砖|坑洼|上下坡|杖尖'),
        ('handling', '实际操作负担', '你在握持、摆动或展开收纳时，最需要照顾哪一点？', r'握|手腕|手指|单手|双手|疲|重|轻|收纳|折叠|接头'),
    ),
    'magnifier': (
        ('task', '主要阅读任务', '你最常想看清什么，主要想自己看，还是听它读出来？', r'纸质|纸书|报纸|看报|读书|看书|阅读|看字|看手机|看电脑|远处|听读|听它(?:读|念)|朗读|写字'),
        ('effect', '实际阅读效果', '你以前试过什么放大或听读方式，哪些效果够用、哪些仍有困难？', r'(?:试过|试用|用过|放大后|调整后).{0,20}(?:清|效果|累|舒适)|放大.{0,8}(?:倍|才|能)|对比度|高对比|反色|读着累|识别效果'),
        ('operation', '操作与使用环境', '你主要在桌面使用还是随身携带，操作或移动材料时有什么不方便？', r'桌上|桌面|桌边|书桌|手持|触屏|按键|单手|双手|携带|拿不稳|带出门'),
    ),
    'audio_player': (
        ('content', '内容来源与导入方式', '你平时想听的书主要从哪里获得，通常怎样放进设备？', r'MP3|DAISY|EPUB|USB|U盘|电脑.{0,8}(?:导入|文件)|导入|下载|书源|电台|有声平台'),
        ('controls', '日常操作方式', '你更习惯怎样找书和切换章节，操作上有什么不方便？', r'按键|触屏|语音(?:提示|反馈|操作|控制)|找书|章节|手指|操作.{0,4}(?:不便|困难)'),
        ('context', '听读场景与体验', '你通常在哪里、每次听多久，对语言或离线使用有什么要求？', r'在家|户外|通勤|地铁|小时|分钟|中文|英语|离线|语速|音量|听不清'),
    ),
    'braille_display': (
        ('compatibility', '现有设备与读屏软件', '你准备连接哪台手机或电脑，平时使用什么读屏软件？', r'iPhone|iPad|安卓|Android|苹果|Windows|Mac|VoiceOver|TalkBack|NVDA|JAWS|读屏'),
        ('task', '内容与读写任务', '你主要用它读写什么内容，需要阅读还是也要输入编辑？', r'读写|阅读|消息|长文|文档|编辑|输入|盲文|英文|中文'),
        ('operation', '触读与操作体验', '你对点位触感、每行显示量或翻行输入有什么习惯和困难？', r'触感|点位|翻行|定位|键盘|输入习惯|携带|\d+\s*(?:方|个点)'),
    ),
    'wearable': (
        ('task', '目标任务', '你最希望这件设备帮助读文字、辨认物品，还是完成其他事情？', r'读文字|读书|阅读|辨认|识别物品|看清|描述|听读'),
        ('controls', '可执行的操作方式', '对准、触控、手势或语音指令中，哪些操作对你方便或困难？', r'对准|触控|触屏|手势|语音指令|操作|手指|抬手'),
        ('context', '日常使用条件', '你通常会戴多久，对佩戴、充电或手机网络依赖有什么限制？', r'佩戴|戴.{0,5}(?:小时|分钟)|续航|充电|手机|网络|离线|重|压鼻'),
    ),
    'injection_aid': (
        ('fit', '具体用途与装置适配', '你具体在看哪种注射装置或辅助用品，已有医护确认的适配要求是什么？', r'医护|医生|护士|适配|配套|注射笔|注射器|辅助装置'),
        ('confirmation', '关键操作与状态确认', '按这件产品的说明，你在确认必要信息或操作状态时有什么困难？', r'说明书|核对|确认.{0,6}(?:信息|状态)|提示|听不清|看不清|辨认'),
        ('support', '实际使用支持', '你有哪些已接受的使用培训，实际使用时能获得哪些协助？', r'培训|教过|医护|医生|护士|协助|帮忙|家人|照护'),
    ),
    'generic': (
        ('task', '主要使用目标', '你最希望它帮助完成哪件事，现在主要困难是什么？', r'用来|用于|帮助|解决|困难|费劲|读书|看书|听书|阅读|写字|做饭|穿衣|找东西|辨认'),
        ('operation', '关键操作条件', '你希望怎样操作，哪些动作或信息提示对你不方便？', r'操作|按键|触屏|单手|双手|手指|握|语音|提示|听不清|看不清'),
        ('support', '持续使用条件', '长期使用时，配套设备、耗材、维护或他人协助有哪些限制？', r'配套|耗材|维护|维修|充电|网络|协助|帮忙|家人|长期|更换'),
    ),
}

KEYS = {category + '.' + topic[0] for category, topics in PROFILES.items() for topic in topics}
TITLES = {category + '.' + topic[0]: topic[1] for category, topics in PROFILES.items() for topic in topics}
UNKNOWN = re.compile(r'不知道|不清楚|不确定|不了解|还没(?:有)?(?:试|用|想|了解)|没试过|没用过|暂不清楚')
DECLINED = re.compile(r'不(?:想|愿|方便)?(?:再)?回答|不(?:想|愿|方便)?(?:说|提供)|先跳过|跳过这|暂不回答|不谈这')
QUESTION = re.compile(r'[？?]|(?:吗|么)[。！! ]*$|多少钱|怎么样|是否|能否|是不是|有没有|怎么选|请问')
SOURCE = re.compile(r'卖家|商家|客服|店员|厂家|商品页|说明书|说明页|包装|铭牌|广告|网页|资料(?:上|写)|说明写')
PERSON = re.compile(r'我(?:自己|平时|通常|习惯|常用|需要|想|要|只能|不能|用|看|听|读|希望|没有|还没|不知道|不清楚|不确定|不愿|不方便)|本人')
NONANSWER = re.compile(r'^(?:好(?:的)?|嗯|哦|继续|下一步|先这样|收到|谢谢)[。！!，, ]*$|先按现有|根据已有|继续核对|给个建议|怎么选|比较|对比|型号(?:是|为)|所选(?:版本|配置)|我选的是|先不买|先不选|结束选购')


def profile_category(category):
    return category if category in PROFILES else 'generic'


def topic_keys(category):
    profile = profile_category(category)
    return [profile + '.' + topic[0] for topic in PROFILES[profile]]


def need_key_for_topic(key):
    profile, topic = key.split('.')
    primary = dict(cane='purpose', magnifier='task', audio_player='content',
                   braille_display='task', wearable='task', injection_aid='fit', generic='task')
    return 'goal' if primary.get(profile) == topic else 'usage' if topic in ('context', 'support') else None


def answer_status(text):
    if DECLINED.search(text):
        return 'declined'
    if UNKNOWN.search(text):
        return 'unknown'
    return 'answered'


def is_personal_quote(quote, text=None):
    """Reject source clauses even when the extractor clips off attribution."""
    text = quote if text is None else text
    position = text.find(quote)
    if position < 0:
        return False
    before = text[:position]
    # A full sentence or a personal contrast starts a new attribution scope.
    boundary = list(re.finditer(r'[。；;！!\n]|(?:但|而|不过)(?=我)', before))
    scope = before[boundary[-1].end():] if boundary else before
    if re.match(r'^(?:我|本人|我们)', quote):
        scope = ''
    if SOURCE.search(scope):
        return False
    if SOURCE.search(quote):
        # Difficulty accessing instructions is a personal condition, unlike
        # repeating a claim from those instructions.
        return bool(re.match(r'^(?:我|本人|我们).{0,16}(?:看不懂|看不清|无法阅读|读不懂|需要.{0,8}帮|能自己看清|请家人帮)', quote)
                    and not re.search(r'(?:说明书|商品页|厂家).{0,3}(?:说|写|注明|显示|介绍)', quote))
    if re.search(r'^(?:这|那|该)[台件款根].*(?:支持|具有|配备|续航)|^(?:续航多久|先问价格|先看价格)', quote):
        return False
    return not QUESTION.search(quote)


def pending_answer(text, previous, category):
    key = previous.get('dialogue_pending')
    if (not previous.get('dialogue_enabled') or key not in topic_keys(category)
            or not text.strip() or len(text) > 300 or NONANSWER.search(text)
            or not is_personal_quote(text) or re.search(r'换(?:成|了|另一|一件|一台)|改看|另一[件台根]', text)):
        return None
    # A bare acknowledgement gives no personal condition; a short direct answer
    # to the signed pending question does. Never use a source or new question.
    status = answer_status(text)
    if status == 'answered' and len(text.strip('，。！! ')) < 2:
        return None
    return dict(key=key, value=text[:200], quote=text, status=status)


def inferred_keys(shopping, category):
    profile = profile_category(category)
    texts = []
    effective = effective_needs(dict(shopping, category=category))
    for need in shopping.get('needs', []):
        if effective.get(need['key']) != need['value']:
            continue
        if need.get('key') == 'budget':
            continue
        quote = need.get('quote', need.get('value', ''))
        if re.fullmatch(r'(?:我)?(?:想|要|希望)?(?:买|选|选购|购买|找)(?:一[台件根副款个])?(?:盲杖|助视器|听书机|盲文点显器|点显器|智能眼镜|注射辅助器|辅具)[。！! ]*', quote):
            continue
        if is_personal_quote(quote) and answer_status(quote) == 'answered':
            texts.append(quote)
    # Explicit generic use goals can survive recognition of a concrete category.
    generic = effective_topics(shopping).get('generic.task')
    if generic and generic['status'] == 'answered':
        texts.append(generic['quote'])
    matches = {profile + '.' + topic[0] for topic in PROFILES[profile]
               if any(re.search(topic[3], text, re.I) for text in texts)}
    constraints = shopping.get('action_constraints', [])
    operation = dict(cane='handling', magnifier='operation', audio_player='controls',
                     braille_display='operation', wearable='controls', generic='operation')
    relevant_actions = {'cane': {'hold', 'fold_two_hands'}, 'magnifier': {'hold'}, 'wearable': {'reposition_camera'}}
    if any(c['action'] in relevant_actions.get(profile, set()) for c in constraints) and profile in operation:
        matches.add(profile + '.' + operation[profile])
    current = next((o for o in shopping.get('objects', []) if o['id'] == shopping.get('current_object_id')), None)
    if current:
        dimensions = {record['dimension'] for record in current.get('experiences', [])}
        if profile == 'magnifier' and dimensions & {'reading_comfort', 'task_fit'}:
            matches.add('magnifier.effect')
        if profile == 'cane' and dimensions & {'weight_feel', 'grip_comfort', 'joint_feel', 'operation'}:
            matches.add('cane.handling')
        if profile == 'audio_player' and dimensions & {'controls', 'operation'}:
            matches.add('audio_player.controls')
    return matches


def confirmed_conditions(shopping):
    allowed = set(topic_keys(shopping.get('category', 'unknown')))
    needs = effective_needs(shopping)
    return [(TITLES[r['key']], r['value']) for r in shopping.get('clarifications', [])
            if r['key'] in allowed and r['status'] == 'answered' and 'condition:' + r['key'] in needs]


def paper_reading_goal(quotes):
    """A stated wish to hear printed text is already a usable selection criterion."""
    use = '，'.join(quotes)
    material = re.search(r'纸质(?:书|教材)|纸书|书本|报纸|看报|印刷(?:品|材料)|纸页', use)
    listening = re.search(r'听(?:它|机器)?(?:读|念)|朗读|听书|念给我听|读给我听', use)
    if not (material and listening) or re.search(r'(?:不想|不需要|不用|不要).{0,5}(?:听|朗读|念)', use):
        return None
    place = '在家' if '在家' in use else '在桌边' if re.search(r'桌边|桌上|桌前|书桌', use) else ''
    item = '报纸' if material[0] in ('报纸', '看报') else material[0]
    if re.search(r'看累|读累', use):
        return f'你想{place}看{item}，累了再听。'
    return f'你希望{place}听它读{item}。'


def effective_topics(shopping):
    """Current category answers, with one revision/withdrawal rule for every reader."""
    profile = profile_category(shopping.get('category', 'unknown'))
    allowed = set(topic_keys(profile)) | {'generic.task'}
    legacy = {n['key']: n for n in shopping.get('needs', [])}
    withdrawals = shopping.get('personal_withdrawals', {})
    records = {}
    for record in shopping.get('clarifications', []):
        key = record['key']
        if key not in allowed:
            continue
        mapped = need_key_for_topic(key)
        if mapped:
            cutoff = max(withdrawals.get(profile + '.' + mapped, -1),
                         withdrawals.get('generic.' + mapped, -1))
            if record.get('turn_revision', 0) <= cutoff:
                continue
            if legacy.get(mapped, {}).get('turn_revision', 0) > record.get('turn_revision', 0):
                continue
        records[key] = record
    return records


def effective_needs(shopping):
    """Read both generations without copying or resurrecting saved facts."""
    profile = profile_category(shopping.get('category', 'unknown'))
    withdrawals = shopping.get('personal_withdrawals', {})
    needs = {}
    for record in shopping.get('needs', []):
        key = record['key']
        cutoff = max(withdrawals.get(profile + '.' + key, -1), withdrawals.get('generic.' + key, -1))
        if record.get('turn_revision', 0) > cutoff:
            needs[key] = record['value']
    records = effective_topics(shopping)
    allowed = set(topic_keys(profile))
    for key, record in records.items():
        if key in allowed and record['status'] == 'answered':
            needs['condition:' + key] = record['value']
    task_key = next(key for key in topic_keys(profile) if need_key_for_topic(key) == 'goal')
    goal = records.get(task_key, records.get('generic.task'))
    if goal:
        if goal['status'] == 'answered':
            needs['goal'] = goal['value']
        else:
            needs.pop('goal', None)
    for topic in ('context', 'support'):
        record = records.get(profile + '.' + topic)
        if record:
            if record['status'] == 'answered':
                needs['usage'] = record['value']
            else:
                needs.pop('usage', None)
    return needs


def basis_request(text):
    """Parse only follow-ups asking for an actual source, rather than a new product judgment."""
    words = re.sub(r'[\s，,。！？?!]', '', text)
    return re.fullmatch(r'(?:那|请问|请告诉我)?(?:上一条回答|刚才那句|(?:你)?(?:刚才)?(?:说的|说)?|这条)?'
        r'(?P<model>PAS|PGS|Snow12|Luna6|它|这款|这根|这个)?(?:能|可以|支持)?'
        r'(?P<field>折叠|收纳长度|重量|屏幕尺寸|朗读)?的?(?:依据|来源|出处)'
        r'(?:是什么|在哪[里儿]?|是哪[里儿个]|从哪[里儿]来)?[啊呢吗么]*', words, re.I)


def asks_for_brands(text):
    """A request for options, as distinct from identifying the brand of an item."""
    if re.search(r'(?:图[中里上]|照片上|包装上)|(?:这根|这款|这个).{0,5}(?:什么|啥|哪个)(?:品牌|牌子)', text):
        return False
    for clause in re.split(r'[，,。；;！？?!]', text):
        if re.search(r'(?:不用|不要|不想|不需要|别|无需).{0,5}(?:推荐|介绍|列|说)|'
                     r'(?:卖家|商家|客服|店员)(?:说|推荐)', clause):
            continue
        if re.search(r'(?:推荐|介绍|列举|列出|说说|说一下|先说|想知道).{0,24}(?:品牌|牌子)|'
                     r'(?:哪些|几个|什么|啥|哪几[个家种]?).{0,8}(?:牌子|品牌).{0,6}(?:推荐|可选|可以选)|'
                     r'(?:有哪些|有哪几[个家种]?|有啥|有别的|有其他).{0,12}(?:牌子|品牌)|(?:牌子|品牌)(?:有哪|推荐)|'
                     r'(?:推荐|介绍)(?:一?下)?(?:几|两|三|2|3)[款根种家个]|有(?:什么|啥)?推荐吗', clause):
            return True
    return False


def brand_ellipsis(text):
    # Only inherit the last category if the user actually left out the product noun.
    return re.fullmatch(r'(?:那|我说的是|我是说|我想要|我想|你|我|能不能|能|可以|请|帮|给|推荐|介绍|看看|先说|'
                        r'想知道|有|还|再|其他|别的|不同的|哪|几|什么|哪些|啥|[两三个家款种]|品牌|牌子|选|吗|呢|[？?，,。\s])+', text)


def social_act(words, has_image=False):
    """Only a complete social turn is local. A greeting followed by a question stays a question."""
    words = words.casefold()
    ending = r'[呀啊啦哇哦哈]*'
    if re.fullmatch(r'(?:那?先这样|好的?|好啦)?(?:谢谢|多谢|谢了|辛苦了)(?:你|您|啦|了)*' + ending, words):
        return 'thanks'
    if re.fullmatch(r'晚安' + ending, words):
        return 'night'
    if re.fullmatch(r'(?:再见|回头聊|拜拜)' + ending, words):
        return 'bye'
    if re.fullmatch(r'(?:你好|您好|嗨|哈喽|hello|hi)?(?:你|您)?(?:还在吗|在吗|听得见吗|能听到吗|听得到吗)' + ending, words):
        return 'presence'
    hello = re.fullmatch(r'(早上好|早安|早|上午好|中午好|下午好|晚上好|你好|您好|嗨|哈喽|hello|hi)' + ending, words)
    if hello:
        if hello[1] in ('你好', '您好', '嗨', '哈喽', 'hello', 'hi'):
            return 'hello'
        return '早上好' if hello[1] == '早' else hello[1]
    if re.fullmatch(r'[你您](?:是谁|叫什么(?:名字)?|叫啥(?:名字)?)' + ending, words):
        return 'identity'
    if re.fullmatch(r'[你您](?:(?:最近|今天)(?:过得|过的)?(?:还好吗|好不好|怎么样)|累不累|忙不忙)' + ending, words):
        return 'check_in'
    if (not has_image or re.search(r'[你您]', words)) and re.fullmatch(
            r'(?:(?:你好|您好|嗨|哈喽)[呀啊]?)?(?:你|您)?(?:今天|刚才)?'
            r'吃(?:过)?(?:(?:[早午晚中]饭|[早午晚]餐|饭)(?:了?吗|了?没(?:有)?)|了吗|了?没(?:有)?)' + ending, words):
        return 'meal'
    return None


SOCIAL_INSTRUCTION = ('纯寒暄用input_kind=off_topic，并选一个social_act：hello问好、presence确认在场、thanks致谢、'
                      'bye告别、meal问助手吃饭、check_in关心助手近况、identity问助手是谁。'
                      '其他跑题不填social_act。一句话里有实际辅具问题，照常回答那个问题。')


def social_reply(act, topic, introduce):
    if act == 'thanks':
        return '不客气！'
    if act == 'bye':
        return '回头聊！'
    if act == 'night':
        return '晚安！'
    if act == 'presence':
        return '在呢，刚才说到' + topic + '，你接着说。' if topic else '在呢，你说。'
    opener = {'hello': '你好！', 'meal': '谢谢惦记，我不用吃饭。', 'identity': '我叫看见。',
              'check_in': '谢谢关心，我在呢。'}.get(act, act + '！')
    if topic:
        return opener + '咱们接着聊' + topic + '吧。'
    return opener + '想挑辅具的话，说说你想用它做什么就行。' if introduce else opener


def condition_ack(values):
    quoted = '、'.join('“' + value + '”' for value in dict.fromkeys(values) if value and not QUESTION.search(value))
    return '那就按你说的' + quoted + '来挑。' if quoted else ''


def dialogue_prompt(kind, text):
    if kind == 'help' and re.fullmatch(r'(?:这|那)个功能(?:怎么|如何|怎样)(?:使用|用)[啊呢。！？?! ]*', text):
        return '你想问这个选辅具助手怎么用，还是商品的某个功能怎么用？'
    if kind == 'help' and re.search(r'依据|来源|出处', text):
        return '如果想核对刚才的说法，可以问“刚才的依据在哪”。'
    if kind == 'help' and re.search(r'截图|卖家图|商品页|没有实物', text):
        return '只有卖家截图也可以。可以把已有的图发来，或念一下型号和卖家原话；资料里没有写的，我会帮你整理成一句话问卖家。'
    return {'help': '可以先说用途和预算，也可以念商品型号、卖家原话，或发一张已有的截图。',
            'unclear': '刚才这句我没听清。你想了解这件辅具的哪一点？',
            'off_topic': '挑辅具我可以帮上忙。比如想看清纸上的字，我们可以从这件事聊起。'}[kind]


def guide(shopping, reply, text=''):
    current, reply = copy.deepcopy(shopping), copy.deepcopy(reply)
    if not current.get('dialogue_enabled') or not current.get('active') or current.get('pending_question_key'):
        return current, reply
    category = current.get('category', 'unknown')
    keys = topic_keys(category)
    needs = effective_needs(current)
    records = effective_topics(current)
    known = inferred_keys(current, category) | records.keys()
    asked = current.setdefault('dialogue_asked', [])
    conditions = confirmed_conditions(current)
    if text:
        recent = {r['value'] for r in current.get('clarifications', []) if r['quote'] in text}
        conditions = [(title, value) for title, value in conditions if value in recent]
    if conditions:
        summary = condition_ack(value for _, value in conditions if value not in reply['answer'])
        if summary:
            reply['answer'] = (reply['answer'].rstrip() + '\n' + summary).strip()
    for key in keys:
        record = records.get(key)
        if record and record['status'] != 'answered':
            suffix = '暂时不知道' if record['status'] == 'unknown' else '暂未提供'
            reply['missing'] = list(dict.fromkeys([*reply.get('missing', []), TITLES[key] + '尚未确认（' + suffix + '）']))
        elif key in asked and key not in known:
            reply['missing'] = list(dict.fromkeys([*reply.get('missing', []), TITLES[key] + '尚未确认']))
    needs_text = ' '.join(n['value'] for n in current.get('needs', []))
    sturdy = category == 'cane' and bool(re.search(r'结实|耐用', needs_text))
    question_order = ['cane.handling', 'cane.purpose', 'cane.fit'] if sturdy else keys
    question_key = next((key for key in question_order if key not in known and key not in asked), None)
    current['dialogue_pending'] = question_key
    # Legacy replies can contain an older generic personal question in the
    # hidden next-step list. Only the chosen current question may ask the user
    # for a condition; preserve independent product-evidence checks.
    product_steps = [step for step in reply.get('next_steps', [])
                     if re.match(r'请卖家|可以问卖家|问卖家|请确认卖家|核对|先核对', step)]
    if question_key:
        category, topic_id = question_key.split('.')
        question = next(topic[2] for topic in PROFILES[category] if topic[0] == topic_id)
        if question_key == 'cane.handling' and sturdy:
            question = '你更在意接头松动，还是使用中容易弯曲等问题？'
        asked.append(question_key)
        if question not in reply['answer']:
            reply['answer'] = (reply['answer'].rstrip() + '\n' + question).strip()
        reply['next_steps'] = [question, *(v for v in product_steps if v != question)]
    else:
        count = len(current.get('objects', []))
        next_action = ('可以提供一件候选的照片、名称或商品说明，按已确认的条件继续核对。'
                       if count == 0 else
                       '继续核对当前商品的关键配置与已确认条件是否匹配，也可以添加另一件进行比较。'
                       if count == 1 else
                       '可以继续核对这两件的关键缺口，或明确替换其中一件。')
        if current.get('entry_mode') == 'needs':
            # Exhausting the question list is not evidence that the answers
            # were supplied. Unknown, declined and unanswered topics stay gaps.
            confirmed = inferred_keys(current, category) | {
                key for key, record in records.items() if record['status'] == 'answered'}
            ready = all(key in confirmed for key in keys)
            next_action = ('接下来可以按这些条件比较候选辅具了。' if ready else
                           '还有使用条件未确认，先保留这些缺口；你可以稍后补充，也可以提供商品材料继续了解。')
            if next_action not in reply['answer']:
                reply['answer'] += '\n' + next_action
        reply['next_steps'] = list(dict.fromkeys([next_action, *product_steps]))
    return current, reply


EXTRACTION_RULES = (
    '\ndialogue_enabled=true时，用clarifications记录本轮明确回答的个人条件。key限下列主题；value/quote逐字来自本轮用户，不从助手、图像、卖家或功能说明推断。'
    'status：answered明确回答，unknown不知道/没试过，declined不愿回答；后两者不算满足。'
    '简答可对应dialogue_pending；换品类、问商品或给卖家信息时不可强填。多主题分别记，已给条件不重复，更正仅改对应主题。品类/预算不是用途。'
    '适配条件不证明商品能力；注射用品不提供剂量或自行使用结论。主题：'
    + '；'.join(category + '：' + '、'.join(category + '.' + item[0] + '=' + item[1] for item in topics)
                  for category, topics in PROFILES.items()) + '。'
)
