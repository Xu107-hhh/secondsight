"""One semantic turn protocol, with signed memory and bounded evidence tools.

The model interprets dialogue; it never owns fact IDs, source text, or approval.
Travel answers select registered passages instead of freely paraphrasing policy.
Product claims still pass through TaskService's existing identity/SKU verifier.
"""
from __future__ import annotations

import base64
import copy
import hashlib
import json
import uuid
from typing import Any, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from aid_dialogue import is_personal_quote
from travel_rules import GENERAL_MODES, source_evidence, source_preparation_steps, travel_information


class ProtocolModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="ignore")
    empty_values: ClassVar[dict] = {}

    @model_validator(mode="before")
    @classmethod
    def normalize_empty_options(cls, value):
        if isinstance(value, dict):
            value = dict(value)
            for field, empty in cls.empty_values.items():
                if field in value and value[field] is None:
                    value[field] = copy.deepcopy(empty)
        return value


class Topic(ProtocolModel):
    empty_values = dict(label="", quote="")
    label: str = Field(default="", max_length=120)
    changed: bool = False
    quote: str = Field(default="", max_length=600)
    new_goal: bool | None = None


class Pending(ProtocolModel):
    text: str = Field(min_length=1, max_length=300)
    kind: Literal["clarification", "materials", "scope"] = "clarification"


class Delta(ProtocolModel):
    op: Literal["set", "remove"] = "set"
    key: str = Field(min_length=1, max_length=48)
    value: str = Field(default="", max_length=300)
    quote: str = Field(min_length=1, max_length=600)
    ref_id: str | None = Field(default=None, max_length=80)
    target_quote: str | None = Field(default=None, max_length=300)
    kind: Literal["preference", "condition", "completion"] = "preference"

    @model_validator(mode="before")
    @classmethod
    def empty_removal_value(cls, value):
        if isinstance(value, dict) and value.get("value") is None:
            return dict(value, value="")
        return value


class Query(ProtocolModel):
    mode: Literal["rail", "air", "metro", "bus", "taxi", "coach", "ferry", "walk"]
    service: Literal["visual_assistance", "guide_dog", "cabin_aids", "transfer", "unsupported"]
    operator: Literal["CR", "MU", "FM", "CA", "OTHER"] | None = None
    scope: Literal["mainland_domestic", "other", "unknown"] = "unknown"
    quote: str = Field(default="", max_length=600)


class Plan(ProtocolModel):
    empty_values = dict(goal="", question="", answer="", view="answer", answer_basis="general")
    act: Literal["ask", "reply", "update", "correct", "switch", "details", "end"]
    lane: Literal["advice", "product", "travel", "look"]
    goal: str = Field(default="", max_length=200)
    question: str = Field(default="", max_length=300)
    topic: Topic | None = None
    # Validate optional patches independently: one bad preference is not a failed turn.
    deltas: list[Any] | None = Field(default=None, max_length=24)
    pending: Any = None
    answer: str = Field(default="", max_length=6000)
    query: Any = None
    look_observation: Any = None
    product_query: Any = None
    view: Literal["answer", "evidence", "steps"] = "answer"
    object_ref: Any = None
    answer_basis: str = Field(default="general", max_length=40)


class ObjectReference(ProtocolModel):
    model: str = Field(min_length=1, max_length=100)
    quote: str = Field(min_length=1, max_length=600)
    attribution: Literal["user", "seller"] = "user"

class AdviceReply(ProtocolModel):
    answer: str = Field(min_length=1, max_length=6000)
    pending: Any = None


class LookObservation(ProtocolModel):
    status: Literal["clear", "unclear", "not_visible", "conversation"]
    visible: bool = False
    image_ids: list[str] = Field(default_factory=list, max_length=4)


class TravelReply(ProtocolModel):
    empty_values = dict(acknowledgement="none", step_ids=[], next_action="none", question="none", missing_info="none")
    acknowledgement: Literal["none", "noted", "ready", "corrected", "scope_changed"] = "none"
    step_ids: list[str] = Field(default_factory=list, max_length=16)
    next_action: Literal["none", "contact_operator", "check_materials"] = "none"
    question: Literal["none", "materials", "operator", "scope"] = "none"
    missing_info: Literal["none", "local_contact", "uncovered_question"] = "none"


TURN_PROMPT = """你是帮助视障用户的连续对话助手。只输出JSON，不输出markdown围栏。
字段：act=ask/reply/update/correct/switch/details/end；lane=advice/product/travel/look；
goal=当前未解决目标；question=本轮真正要解决的问题；topic={label,changed,quote,new_goal:false}；
deltas=[{op:set/remove,key,value,quote,ref_id:null,kind:preference/condition/completion}]；
pending=null或{text:answer中实际已问的问题原文,kind:clarification/materials/scope}；answer=面向用户的简洁正文；
query=null或{mode:rail/air/metro/bus/taxi/coach/ferry/walk,
service:visual_assistance/guide_dog/cabin_aids/transfer/unsupported,
operator:null/CR/MU/FM/CA/OTHER,scope:mainland_domestic/other/unknown,quote:本轮原话}。
look_observation=null或{status:clear/unclear/not_visible/conversation,visible:false,image_ids:[]}。
product_query=null或{attributes:[需核实的产品属性],intent:attribute/compare,category:可选品类}。
view=answer/evidence/steps，要求刚才依据/来源用evidence，完整准备步骤用steps，保持当前topic。
view仅是复用旧输出的辅助信息；只有act=details且无新条件/更正/范围变化时使用。
新的试用方法、确认准备情况和切换行程都要正常回答，不因出现步骤相关意图就复用旧清单。
object_ref=null或{model:用户本轮明确提到的型号,quote:包含该型号的本轮原话,attribution:user/seller}。
明确提到候选型号即使走advice也记object_ref，只归因于用户自述或用户转述卖家，不证明实物或配置。
answer_basis=general/reported_object；依据具体商品的用户自述或卖家说法作条件判断时用reported_object。
这种判断始终保留‘按你转述的卖家说明/若这项说明属实’的归因，不能把口述改写成厂家已确认。
按语义理解当前输入与成对问答，scene只是提示。先回答用户当前问题，持续推进goal；
回答上一问后回到原问题，不重复问已知条件、不按固定档案提问，不必每轮提问。
按当轮要完成的判断选择lane，不能因历史中有商品、当前提到卖家、价格或型号就走product。
一般材质、便携、试用方法、主观使用体验、购买取舍、证据是否足以支持某结论均走advice，
即使提到具体型号也可在不确认该产品事实的前提下解释推理边界。个人条件更新也走advice。
只有本轮需要确认特定产品的型号、实际参数、已选SKU或功能才走product，并列出待核实属性。
看图/读文字/视觉指代走look，使用当前实际图片。
advice可说明一般差异和核实方法，不能声称某个具体产品的能力、参数或适配已经核实。
回答用容易听懂的纯文本，通常2至3个短句；复杂比较可适度展开，不用Markdown表格、标题、
星号或大段清单。直接回答本轮问题，仅在影响结论时问一项，pending必须逐字对应answer中
那一个实际问题，不另写同义问句。一般材料规律需保留‘通常/取决于具体产品’等适用条件，
不能说某种材质一定更轻、更结实或最适合；不虚构测试标准、排名、内部结构或成功率。
不能根据材质推定折叠长度、净重、容量、续航、价格等具体数值；用户预算不等于商品售价。
试用只建议按产品说明进行正常操作和体验，不要求大力扭转、冲击、过度弯折、拆开结构或
用导向盲杖承重来验证耐用性。手感、单次体验和卖家描述不能证明长期耐用或保证盲操好用。
新主题/对象/运营方变化时topic.changed=true，quote必须是本轮表明变化的原文。
同一目标比较另一候选时new_goal=false，保留个人条件；明确放弃原任务改做新事时
act=switch且new_goal=true，新任务不自动沿用上一个任务的预算与偏好。
history仅用于承接指代，不是用户事实或政策证据，assistant文字尤其不得当用户陈述。
facts是唯一已有个人记录；只能提交本轮新增变化，quote须逐字取自current_text，value
须在quote中（completion仅ready/missing例外）。旧记录不重发；更正要提供对应ref_id。
撤回已记录条件用op=remove及对应ref_id，quote为本轮撤回原话，value可省略。
一次更正可remove旧记录再set替代记录，也可直接set并ref_id旧记录；新个人事实没有旧记录时
无需凭空提供ref_id。卖家标价不是用户预算。优先沿用既有key，预算用budget、偏好用priority。
用户准备好了只能回应同topic的pending，kind=completion value=ready，是用户自述，
不是证件有效性、已经预约或受理确认。缺材料用completion missing。无pending先澄清。
明确自述还缺某材料可记missing而不要求pending；更正已准备记录以ref_id绑定，不能同时保留ready。
未被问就主动说明已有某些材料时记condition，value保留原话，不标整份清单ready。
若仍给completion ready，应另给target_quote逐字指出本轮明确提到的材料对象；没有pending时
程序只保留为自述condition。笼统‘好了’没有明确对象，不能据此推进材料完成。
切换普通宠物不得沿用guide_dog规则，service=unsupported。交通/航司/范围变化时query
提交本轮信息，未知运营方用null，不把前航司带入新航班。旧query不变可返回null。
scope other禁止中国大陆规则；unknown仅可查询明确标注适用范围的通用资料，不代表行程适用。
travel不自由回答政策，仅query路由，后续由登记资料工具组织答案。不要推断预约成功。
图片变化只保留任务目标和历史指代，旧画面观察不是当前事实。历史文本图片标记不是图片。
look_observation=clear仅在本轮图片确实看见目标时，visible=true并列实际image_ids；
focus_image_id指定的照片是本轮目标，clear必须以该照片为依据，不能用另一张图替代。
看不清为unclear，未看到目标为not_visible；纯文字解释/谢谢不作视觉判断为conversation。
用户提及某物不证明图中存在。不得根据瓶罐外观猜内容物，不猜生产日期、保质期、数字或标签小字。
只描述当前照片可辨认的静态信息，不能判断过街安全、实时障碍、可通行或提供行走导航。
本流程没有实时联网检索工具，不能说刚刚查询了网络、卖家或最新政策；仅有登记资料工具。
个人条件仅存user自述，不把照片识别、助手建议、来源参数写入deltas。无需档案时deltas=[]。
若无法理解，answer只问会影响当前结论的一项，不编造字段。"""

TRAVEL_PROMPT = """只输出JSON：{acknowledgement:none/noted/ready/corrected/scope_changed,
step_ids:[登记资料段落ID],next_action:none/contact_operator/check_materials,
question:none/materials/operator/scope,missing_info:none/local_contact/uncovered_question}。
按current_text、goal、pending、成对history理解本轮问题，选择最相关的登记资料段落。
这些ID对应的原文由程序输出，你不能另写政策、时限、材料或受理结论。
一般只选回答本轮问题必要的1至3段；用户明确要全部详情时可选全部。
用户回答材料准备好了时，ready仅在current_completion=ready时使用，通常不重复材料
清单、不再问materials，选择contact_operator推进。没有完成记录不得假设已备齐。
缺材料时针对当前缺口选段，不重复整份清单。已更正/切换范围不能沿用旧完成状态。
只有当前问题确需补充才选question；不强制每轮问材料，不要求先填完整行程。
步骤须保持整体，不能截掉时限例外、条件与适用范围。资料不覆盖时step_ids=[]。
shown_step_ids是已经展示的段落，材料确认或补缺时不要重复它们，仅选择新下一步。
用户问具体车站/服务点如何联系而登记资料没有该地点电话或入口时，missing_info=local_contact；
不能只复述‘联系运营方’，不编造电话。其他当前问题没有资料覆盖时用uncovered_question。
"""

# Registered policy clauses that must never be separated by relevance selection.
# These are evidence constraints, not language-routing patterns.
POLICY_GROUPS = {
    "rail-12306-appointment-time": ((0, 1),),
    "air-airchina-visual-assistance": ((0, 1),),
    "air-airchina-guide-dog": ((0, 1),),
    "air-ceair-domestic-guide-dog": ((1, 3),),
}


def _id(prefix):
    return prefix + "-" + uuid.uuid4().hex[:20]


def _pairs(entries):
    """Only complete user/assistant pairs become conversational memory."""
    result, user = [], None
    for entry in entries:
        value = entry.model_dump() if hasattr(entry, "model_dump") else entry
        if not isinstance(value, dict) or not isinstance(value.get("text"), str):
            continue
        if value.get("role") == "user":
            user = dict(role="user", text=value["text"][:2400])
        elif value.get("role") == "assistant" and user:
            pair = [user, dict(role="assistant", text=value["text"][:6000])]
            if not any(result[i:i + 2] == pair for i in range(0, len(result), 2)):
                result.extend(pair)
            user = None
    return result[-6:]


class UnifiedDialogue:
    def __init__(self, service):
        self.service = service

    async def turn(self, request, state, started):
        state = copy.deepcopy(state)
        memory = copy.deepcopy(state.get("dialogue") or dict(version=1, goal="", topic=None,
                                  facts=[], pending=None, history=[], query=None, object_ref=None))
        memory.setdefault("object_ref", None)
        memory.setdefault("shown_step_ids", [])
        memory["history"] = _pairs(memory["history"] + list(getattr(request, "conversation_context", []) or []))
        turn_id = getattr(request, "turn_id", None) or _id("turn")
        images = [dict(id=i.id, digest=hashlib.sha256(base64.b64decode(i.data_url.split(",", 1)[1])).hexdigest())
                  for i in request.images]
        if request.action in ("travel_info", "next", "evidence", "end"):
            return self._action(request, state, memory, turn_id, images, started)
        context = dict(current_text=request.text, scene_hint=request.scene, goal=memory["goal"],
                       topic=memory["topic"], facts=memory["facts"], pending=memory["pending"],
                       history=memory["history"], query=memory.get("query"), current_images=images,
                       images_changed={i["id"]: i["digest"] for i in images} !=
                                      {i["id"]: i["digest"] for i in state.get("images", [])},
                       focus_image_id=request.focus_image_id, object_ref=memory["object_ref"],
                       verified_sources=[dict(source_id=entry["source_id"], title=source["title"],
                            scope=source.get("region", ""), model=source.get("model", ""))
                            for entry in state["evidence"] if (source := self.service.sources.get(entry["source_id"]))])
        content = [dict(type="text", text=json.dumps(context, ensure_ascii=False))]
        content.extend(dict(type="image_url", image_url=dict(url=i.data_url)) for i in request.images)
        raw = await self.service._complete_turn([dict(role="system", content=TURN_PROMPT), dict(role="user", content=content)])
        try:
            plan = Plan.model_validate_json(raw)
        except (ValidationError, ValueError, TypeError) as error:
            fields = ([dict(loc=list(item["loc"]), type=item["type"]) for item in error.errors(include_input=False)[:12]]
                      if isinstance(error, ValidationError) else [])
            return self._finish(state, memory, request, turn_id, images,
                                "这次没能确定你要继续的内容，请补充最想解决的一个问题。", started, 1,
                                reason="plan_format", issue_fields=fields)
        if plan.act == "end":
            state["status"] = "ended"
            memory["pending"] = None
            return self._finish(state, memory, request, turn_id, images, "本次任务已结束。", started, 1)
        original = copy.deepcopy(memory)
        query, bad_query = self._query(plan, memory, request.text)
        topic = plan.topic or Topic()
        old_lane = (memory["topic"] or {}).get("lane")
        enriched = self._query_enrichment(memory.get("query"), query) if plan.lane == "travel" else False
        new_task = plan.act == "switch" and topic.changed and topic.new_goal is not False
        aid_continuation = (old_lane in ("advice", "product") and plan.lane in ("advice", "product") and not new_task)
        changed = bool(memory["topic"] and (old_lane != plan.lane and not aid_continuation
                       or query != memory.get("query") and plan.lane == "travel" and not enriched
                       or topic.changed and not enriched))
        if topic.changed and (not topic.quote or topic.quote not in request.text):
            bad_query = True
        if bad_query:
            return self._finish(state, original, request, turn_id, images,
                                "需要确认这次查询的对象、实际运营方或适用范围，请再说明变化的是哪一项。", started, 1, reason="scope_patch")
        if memory["topic"] is None or changed:
            carried = [fact for fact in memory["facts"] if fact["kind"] != "completion"] if aid_continuation else []
            memory.update(topic=dict(id=_id("topic"), label=topic.label or plan.goal, lane=plan.lane),
                          pending=None, facts=carried, query=query, shown_step_ids=[])
            if not aid_continuation:
                memory["object_ref"] = None
        else:
            memory["query"] = query
            memory["topic"]["lane"] = plan.lane
            if enriched:
                memory["facts"] = [fact for fact in memory["facts"] if fact["kind"] != "completion"]
                memory["pending"] = None
                memory["shown_step_ids"] = []
        if not memory["goal"] or changed and not aid_continuation:
            memory["goal"] = plan.goal or plan.question or request.text[:200]
        if plan.object_ref is not None and plan.lane in ("advice", "product"):
            try:
                reference = ObjectReference.model_validate(plan.object_ref)
                if reference.quote in request.text and reference.model.casefold() in reference.quote.casefold():
                    previous = memory["object_ref"]
                    if previous and previous["model"].casefold() != reference.model.casefold():
                        memory["facts"] = [fact for fact in memory["facts"] if fact["kind"] != "completion"]
                        memory["pending"] = None
                    memory["object_ref"] = dict(**reference.model_dump(), status="reported", turn_id=turn_id,
                                                topic_id=memory["topic"]["id"])
            except (ValidationError, TypeError):
                pass
        hard_failure, completion = self._patch(memory, plan, request.text, turn_id)
        if hard_failure:
            return self._finish(state, original, request, turn_id, images,
                                "需要确认你这次更正或确认的是哪一项；原有记录暂时保留。", started, 1, reason="fact_patch")
        has_view_data = bool(state["evidence"] if plan.view == "evidence" else state["next_steps"])
        if (plan.view != "answer" and plan.act == "details" and not plan.deltas and has_view_data
                and not changed and not enriched and not context["images_changed"]
                and memory["facts"] == original["facts"]):
            action_request = request.model_copy(update=dict(action="evidence" if plan.view == "evidence" else "next"))
            return self._action(action_request, state, memory, turn_id, images, started, calls=1)
        if plan.lane == "product":
            # This is a tool call, never recursive entry through process_turn.
            tool_state = copy.deepcopy(state)
            tool_state["dialogue"] = memory
            tool_state["goal"] = memory["goal"]
            tool_state["shopping"]["needs"] = [dict(key=f["key"], value=f["value"], quote=f["quote"],
                id="need-" + f["key"], turn_revision=state["revision"]) for f in memory["facts"]
                if f["kind"] != "completion" and f["key"] in ("goal", "pain_point", "budget", "usage", "priority", "bag_length")
                and len(f["value"]) <= 200 and len(f["quote"]) <= 300]
            tool_state["shopping"]["clarifications"] = []
            legacy_request = request.model_copy(update=dict(state=self.service._sign(tool_state), dialogue_version=None,
                                                           conversation_context=[], scene="aid", shopping_entry="product"))
            from task_service import UnverifiedAnswer
            try:
                verifier = getattr(self.service, "_verify_dialogue_product", None)
                semantic = dict(question=plan.question or request.text, goal=memory["goal"], pending=memory["pending"],
                                facts=memory["facts"], history=memory["history"], product_query=plan.product_query,
                                object_ref=memory["object_ref"])
                result = (await verifier(legacy_request, tool_state, semantic, started) if verifier
                          else await self.service._process_turn(legacy_request, started))
            except UnverifiedAnswer:
                self._clear_output(state)
                return self._finish(state, original, request, turn_id, images,
                                    "这次还没核实具体商品的信息，请补充能看清型号和所选配置的材料。", started, 2,
                                    reason="product_verification")
            product_state = copy.deepcopy(result["state"])
            product_state["revision"] = state["revision"]
            # Personal data is a read-only adapter view, never a second authority.
            for key in ("needs", "clarifications", "action_constraints"):
                product_state["shopping"][key] = []
            memory["pending"] = None
            answer = result["answer"]
            notes = list(dict.fromkeys(result.get("warnings", [])))
            answer += "".join("\n" + note for note in notes if note.rstrip("。") not in answer)
            return self._finish(product_state, memory, request, turn_id, images, answer, started,
                                1 + result.get("meta", {}).get("llm_calls", 0), preserve=True)
        self._clear_output(state)
        if plan.lane == "travel":
            answer, calls = await self._travel(state, memory, plan, request, context, completion, changed)
        else:
            answer, calls = plan.answer, 1
            if plan.lane == "look":
                answer = self._look_answer(plan, images, request.focus_image_id)
            elif plan.lane == "advice":
                answer, plan.pending, calls = await self._advice(plan, request, memory)
                reference = memory["object_ref"]
                if reference and (plan.answer_basis == "reported_object" or reference["model"].casefold() in answer.casefold()):
                    answer = ("按你转述的卖家说明，" if reference["attribution"] == "seller" else "按你提供的商品说明，") + answer
            if not answer.strip():
                answer = "请说明这次最想了解哪一点。"
            memory["pending"] = self._pending(plan.pending, memory)
            if memory["pending"] and memory["pending"]["text"] not in answer:
                # Bind the actual visible question, never append a second paraphrase.
                question_end = max(answer.rfind("？"), answer.rfind("?"))
                if question_end >= 0:
                    prefix = answer[:question_end]
                    start = max(prefix.rfind(mark) for mark in ("。", "！", "!", "\n", "？", "?")) + 1
                    memory["pending"]["text"] = answer[start:question_end + 1].strip()
                else:
                    memory["pending"] = None
        return self._finish(state, memory, request, turn_id, images, answer, started, calls)

    @staticmethod
    def _query(plan, memory, text):
        if plan.lane != "travel":
            return None, False
        if plan.query is None:
            return memory.get("query"), False
        try:
            value = Query.model_validate(plan.query)
        except (ValidationError, TypeError):
            return None, True
        query = value.model_dump(exclude={"quote"})
        if query != memory.get("query") and (not value.quote or value.quote not in text):
            return None, True
        return query, not UnifiedDialogue._compatible(query)

    @staticmethod
    def _query_enrichment(old, new):
        return bool(old and new and old != new and old["mode"] == new["mode"] and old["service"] == new["service"]
                    and old.get("operator") in (None, new.get("operator"))
                    and old.get("scope") in ("unknown", new.get("scope")))

    @staticmethod
    def _compatible(query):
        mode, operator = query["mode"], query.get("operator")
        return not (mode == "rail" and operator not in (None, "CR", "OTHER")
                    or mode == "air" and operator == "CR"
                    or mode in GENERAL_MODES and operator not in (None, "OTHER"))

    @staticmethod
    def _patch(memory, plan, text, turn_id):
        existing = memory["facts"]
        by_id = {f["id"]: f for f in existing}
        operations = []
        for raw in plan.deltas or []:
            if (isinstance(raw, dict) and raw.get("op") == "remove" and not raw.get("quote")
                    and raw.get("ref_id") in by_id):
                previous = by_id[raw["ref_id"]]
                replacements = [entry["quote"] for entry in plan.deltas or [] if isinstance(entry, dict)
                    and entry.get("op", "set") == "set" and entry.get("key") == previous["key"]
                    and isinstance(entry.get("quote"), str) and entry["quote"].strip() and entry["quote"] in text]
                anchor = replacements[0] if replacements else text[:600] if plan.act == "correct" else ""
                if anchor:
                    raw = dict(raw, quote=anchor)
            try:
                delta = Delta.model_validate(raw)
            except (ValidationError, TypeError):
                if plan.act == "correct" or isinstance(raw, dict) and (raw.get("ref_id") or raw.get("op") == "remove" or raw.get("kind") == "completion"):
                    return True, None
                continue
            if delta.op == "set" and not delta.ref_id and any(
                    f["value"] == delta.value and f["quote"] == delta.quote and f["kind"] == delta.kind for f in existing):
                continue
            if delta.ref_id and (delta.ref_id not in by_id or by_id[delta.ref_id]["key"] != delta.key):
                return True, None
            if delta.quote not in text:
                if delta.ref_id or delta.kind == "completion" or plan.act == "correct":
                    return True, None
                continue
            if delta.op == "remove" and not delta.ref_id:
                return True, None
            operations.append(delta)
        removed = {delta.key: by_id[delta.ref_id] for delta in operations if delta.op == "remove"}
        removed_ids = {fact["id"] for fact in removed.values()}
        facts = [copy.deepcopy(fact) for fact in existing if fact["id"] not in removed_ids]
        completion, written = None, set()
        for delta in operations:
            if delta.op == "remove":
                continue
            prior = by_id.get(delta.ref_id) or removed.get(delta.key)
            if delta.key in written or (plan.act == "correct" and not prior
                                       and any(fact["key"] == delta.key for fact in existing)):
                return True, None
            if not is_personal_quote(delta.quote, text):
                if prior:
                    return True, None
                continue
            if delta.kind != "completion" and (not delta.value or delta.value not in delta.quote):
                # Keep the user's actual statement, not a model's unsupported interpretation.
                delta = delta.model_copy(update=dict(value=delta.quote))
            if delta.kind == "completion":
                pending = memory["pending"]
                correcting = prior and prior.get("kind") == "completion" and prior.get("topic_id") == memory["topic"]["id"]
                if delta.value not in ("ready", "missing"):
                    return True, None
                has_pending = pending and pending["topic_id"] == memory["topic"]["id"] and pending["kind"] == "materials"
                if delta.value == "ready" and not correcting and not has_pending:
                    if delta.target_quote and delta.target_quote in delta.quote:
                        delta = delta.model_copy(update=dict(kind="condition", value=delta.quote))
                    else:
                        continue
                else:
                    completion = delta.value
            written.add(delta.key)
            # One current record per key and topic; the history retains the original words.
            facts = [f for f in facts if f["key"] != delta.key]
            facts.append(dict(id=_id("fact"), key=delta.key, value=delta.value, quote=delta.quote,
                              kind=delta.kind, topic_id=memory["topic"]["id"], turn_id=turn_id))
        memory["facts"] = facts[-24:]
        return False, completion

    @staticmethod
    def _unsupported_quantities(answer, text, facts):
        from task_service import _QUANTITY, _UNITS

        def quantities(value):
            values = set()
            for match in _QUANTITY.finditer(value):
                kind, multiplier, _ = _UNITS[match[2].casefold()]
                values.add((kind, round(float(match[1]) * multiplier, 10)))
            return values

        supported = quantities(text)
        for fact in facts:
            supported.update(quantities(fact["quote"]))
        return quantities(answer) - supported

    async def _advice(self, plan, request, memory):
        if not self._unsupported_quantities(plan.answer, request.text, memory["facts"]):
            return plan.answer, plan.pending, 1
        context = dict(current_text=request.text, goal=memory["goal"], current_user_facts=memory["facts"],
                       draft_not_evidence=plan.answer)
        raw = await self.service._complete_turn([dict(role="system", content=(
            '只输出JSON {"answer":"","pending":null或{"text":"answer中实际问题的原文","kind":"clarification"}}。'
            '草稿含无来源的产品数值，不能直接发布。保留与当前问题相关的选购原则，去掉无依据规格和依赖它的结论。'
            '只依据current_text和current_user_facts，草稿不是证据；用户的尺寸、重量和预算是用户条件，'
            '不能改成产品规格或售价，不能编造其他数值、排名、测试标准或结构。具体产品参数未知就说需核对规格。'
            '纯文本2至3个短句，先回答本轮问题，不强制追问；不得建议扭转、冲击、拆卸或承重等破坏性试用。')),
            dict(role="user", content=[dict(type="text", text=json.dumps(context, ensure_ascii=False))])])
        try:
            reply = AdviceReply.model_validate_json(raw)
            if not self._unsupported_quantities(reply.answer, request.text, memory["facts"]):
                return reply.answer, reply.pending, 2
        except (ValidationError, ValueError, TypeError):
            pass
        return "具体尺寸、重量或容量还需要对应型号的规格资料，当前不能据此确认是否符合你的条件。", None, 2

    @staticmethod
    def _look_answer(plan, images, focus_image_id=None):
        try:
            observation = LookObservation.model_validate(plan.look_observation)
        except (ValidationError, TypeError):
            return ("当前画面的目标还没核实，请补拍能看清目标的照片。" if images
                    else "这轮没有可核对的照片；可以添加图片，或说明要继续解释哪一点。")
        if observation.status == "conversation":
            return plan.answer
        if len(images) > 1 and not focus_image_id:
            return "这轮有多张照片，请先选中你要核对的那一张。"
        if (observation.status == "clear" and observation.visible and observation.image_ids
                and set(observation.image_ids) <= {image["id"] for image in images}
                and (not focus_image_id or focus_image_id in observation.image_ids)):
            return plan.answer
        if not images:
            return "这轮没有可核对的照片，请添加当前目标的图片。"
        return "当前画面还不能确认你问的目标或文字，请对准目标补拍一张清晰照片。"

    @staticmethod
    def _pending(value, memory):
        if value is None:
            return None
        try:
            pending = Pending.model_validate(value)
        except (ValidationError, TypeError):
            return None
        return dict(id=_id("pending"), topic_id=memory["topic"]["id"], **pending.model_dump())

    @staticmethod
    def _clear_output(state, clear_facts=True):
        state.update(evidence=[], missing=[], next_steps=[], warnings=[], restrictions=[],
                     comparisons=[], selected_source_ids=[], journey_visible=False)
        if clear_facts:
            state["facts"] = []
        state.pop("travel_info", None)

    def _travel_data(self, query):
        if not query:
            return dict(answer="请说明你想确认哪种交通方式的哪项协助。", evidence=[], missing=[], next_steps=[], warnings=[])
        if query["scope"] == "other" or query["service"] == "unsupported":
            return dict(answer="当前资料未收录这一对象或适用范围，请向实际运营方核实；不能沿用之前的服务规则。",
                        evidence=[], missing=[], next_steps=[], warnings=[])
        return travel_information(query, self.service.sources)

    async def _travel(self, state, memory, plan, request, context, completion, changed):
        data = self._travel_data(memory.get("query"))
        state.update(evidence=data["evidence"], missing=data["missing"], next_steps=data["next_steps"],
                     selected_source_ids=[e["source_id"] for e in data["evidence"]])
        if memory.get("query"):
            state["travel_info"] = {k: v for k, v in memory["query"].items() if k != "scope"}
        if not data["evidence"]:
            memory["pending"] = None
            return data["answer"], 1
        steps = {}
        for entry in data["evidence"]:
            source = self.service.sources[entry["source_id"]]
            for index, text in enumerate(source_preparation_steps(source)):
                steps[f"{entry['source_id']}:{index}"] = dict(text=text, source_id=entry["source_id"], scope=source.get("region", ""))
        context.update(goal=memory["goal"], topic=memory["topic"], query=memory["query"],
                       facts=memory["facts"], registered_steps=steps, current_completion=completion,
                       topic_changed=changed, act=plan.act, shown_step_ids=memory["shown_step_ids"])
        raw = await self.service._complete_turn([dict(role="system", content=TRAVEL_PROMPT),
                    dict(role="user", content=[dict(type="text", text=json.dumps(context, ensure_ascii=False))])])
        try:
            reply = TravelReply.model_validate_json(raw)
        except (ValidationError, ValueError, TypeError):
            memory["pending"] = None
            return "这次没能可靠组织对应的资料，请说明最想确认的一个问题，或查看完整准备事项。", 2
        ids = list(dict.fromkeys(reply.step_ids))
        if any(key not in steps for key in ids):
            memory["pending"] = None
            return "这项回答没有对应的已核验资料，请向实际运营方确认，或查看已有的准备事项。", 2
        for source_id, groups in POLICY_GROUPS.items():
            for group in groups:
                linked = [f"{source_id}:{index}" for index in group if f"{source_id}:{index}" in steps]
                if any(key in ids for key in linked):
                    ids.extend(key for key in linked if key not in ids)
        # Registry ordering keeps linked clauses in their intended reading order.
        ids = [key for key in steps if key in ids]
        if completion in ("ready", "missing"):
            ids = [key for key in ids if key not in memory["shown_step_ids"]]
        memory["shown_step_ids"] = list(dict.fromkeys(memory["shown_step_ids"] + ids))[-24:]
        parts = []
        if completion == "missing":
            missing = next(f for f in reversed(memory["facts"]) if f["kind"] == "completion" and f["value"] == "missing")
            parts.append("已记下你补充的情况：“" + missing["quote"] + "”。先处理这个缺口。")
        if completion == "ready":
            parts.append("已记下你自述材料已准备好；这不代表证件已核验或服务已受理。")
        elif reply.acknowledgement == "noted" and completion != "missing":
            quotes = [fact["quote"] for fact in memory["facts"] if fact["kind"] != "completion" and fact["quote"] in request.text]
            if quotes:
                parts.append("已记下你的自述：“" + "；".join(dict.fromkeys(quotes)) + "”。")
        elif reply.acknowledgement == "corrected" and plan.act == "correct":
            parts.append("按你这次更正的情况继续核对。")
        elif reply.acknowledgement == "scope_changed" and changed:
            parts.append("已切换查询范围，之前的准备完成状态不再沿用。")
        if ids:
            scope = list(dict.fromkeys(steps[key]["scope"] for key in ids if steps[key]["scope"]))
            parts.append("适用范围：" + "；".join(scope) + "。")
            parts.extend(steps[key]["text"] for key in ids)
        if reply.missing_info == "local_contact":
            parts.append("当前资料没有具体车站或服务点的联系方式，需要到实际运营方或该站的官方页面查询。")
            state["missing"] = list(dict.fromkeys(state["missing"] + ["具体车站或服务点的联系方式"]))
        elif reply.missing_info == "uncovered_question":
            parts.append("当前登记资料没有直接回答这一点，需要向实际运营方核实。")
        if reply.next_action == "contact_operator" and reply.missing_info != "local_contact":
            parts.append("下一步联系实际运营方，确认办理渠道、现场核验和接应安排。")
        elif reply.next_action == "check_materials":
            parts.append("下一步对照已列材料逐项核对尚缺的部分。")
        questions = dict(materials="上面这些材料你是否已经备齐？", operator="这次实际承运或运营方是哪一家？",
                         scope="这次行程在中国大陆境内吗？")
        question = questions.get(reply.question)
        if completion == "ready" and reply.question == "materials":
            question = None
        memory["pending"] = self._pending(dict(text=question, kind="materials" if reply.question == "materials" else "scope"), memory) if question else None
        if question:
            parts.append(question)
        if not parts:
            parts.append("当前资料未能直接回答这一点，请向实际运营方核实具体安排。")
        parts.extend(data["missing"])
        return "\n".join(dict.fromkeys(parts)), 2

    def _action(self, request, state, memory, turn_id, images, started, calls=0):
        if request.action == "end":
            state["status"] = "ended"
            memory["pending"] = None
            answer = "本次任务已结束。可以开始一个新任务。"
        elif request.action == "travel_info":
            if request.travel_info is None:
                from task_service import TaskError
                raise TaskError(422, "请选择交通方式与准备事项。")
            query = dict(**request.travel_info.model_dump(), scope="unknown")
            if not self._compatible(query) or request.images or request.travel_update is not None:
                from task_service import TaskError
                raise TaskError(422, "交通方式与实际运营方或查询输入不匹配。")
            if query != memory.get("query"):
                memory.update(topic=dict(id=_id("topic"), label="出行准备", lane="travel"), facts=[], pending=None, query=query, shown_step_ids=[])
            data = self._travel_data(query)
            self._clear_output(state)
            state.update(evidence=data["evidence"], missing=data["missing"], next_steps=data["next_steps"],
                         selected_source_ids=[e["source_id"] for e in data["evidence"]], travel_info=request.travel_info.model_dump())
            memory["goal"] = data.get("title", "查询出行准备事项")
            answer = data["answer"]
        elif request.action == "evidence":
            refs = []
            allowed = ({e["source_id"] for e in self._travel_data(memory["query"])["evidence"]}
                       if memory.get("query") else set(state.get("selected_source_ids", [])))
            for old in state["evidence"]:
                source = self.service.sources.get(old["source_id"])
                if source and source["id"] in allowed and old["quote"] in source["text"]:
                    refs.append(source_evidence(source, old["quote"]))
            state["evidence"] = refs
            answer = "\n".join(f"{e['title']}：{e['quote']}" for e in refs) or "当前没有已核验的引用依据。"
        else:
            if memory.get("query"):
                data = self._travel_data(memory["query"])
                state.update(evidence=data["evidence"], missing=data["missing"], next_steps=data["next_steps"],
                             selected_source_ids=[e["source_id"] for e in data["evidence"]])
            answer = "\n".join(state["next_steps"]) or "当前没有额外的准备步骤，可以继续提问。"
        if memory.get("query"):
            visible = []
            for entry in state["evidence"]:
                source = self.service.sources.get(entry["source_id"])
                if source:
                    visible.extend(f"{entry['source_id']}:{index}" for index, step in enumerate(source_preparation_steps(source))
                                   if step in answer or entry["quote"] in answer)
            memory["shown_step_ids"] = list(dict.fromkeys(memory["shown_step_ids"] + visible))[-24:]
        return self._finish(state, memory, request, turn_id, images, answer, started, calls, preserve=True)

    def _finish(self, state, memory, request, turn_id, images, answer, started, calls, preserve=False, reason=None, issue_fields=None):
        if reason:
            self._clear_output(state, clear_facts=False)
        message_id = _id("message")
        scene = {"advice": "aid", "product": "aid", "travel": "travel", "look": "look"}.get(
            (memory.get("topic") or {}).get("lane"), request.scene or "look")
        domain = "general" if scene == "look" else scene
        memory["history"] = _pairs(memory["history"] + [dict(role="user", text=request.text or request.action),
                                                       dict(role="assistant", text=answer)])
        memory["last_turn_id"] = turn_id
        memory["message_id"] = message_id
        state.update(dialogue=memory, answer=answer, revision=state["revision"] + 1,
                     domain=domain, goal=memory["goal"], history=[dict(**entry, domain=domain) for entry in memory["history"]])
        if not preserve:
            state["images"] = images
        response = self.service._response(state, answer, [], started, calls)
        response.update(answer=answer, speech=answer, message_id=message_id, message=dict(id=message_id, text=answer))
        response["meta"].update(dialogue_version=1, dialogue_scene=scene)
        if reason:
            response["meta"]["dialogue_issue"] = reason
        if issue_fields is not None:
            response["meta"]["dialogue_issue_fields"] = issue_fields
        return response
