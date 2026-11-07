"""Offline protocol simulations, not measurements of live model accuracy."""
import copy
import asyncio
import importlib.util
import json
import time
import unittest
from unittest.mock import AsyncMock

from task_service import TaskService, TaskTurnRequest


def plan(**updates):
    value = dict(act="ask", lane="advice", goal="选择便携盲杖材质", question="比较材质",
                 topic={"label": "盲杖材质", "changed": False, "quote": ""},
                 deltas=[], pending=None, answer="可比较轻便材质和折叠后的体积，实际重量要核对规格。", query=None)
    value.update(updates)
    return json.dumps(value, ensure_ascii=False)


class Completion:
    def __init__(self, *answers):
        self.answers, self.messages = list(answers), []

    async def __call__(self, messages):
        self.messages.append(copy.deepcopy(messages))
        return self.answers.pop(0)


class UnifiedDialogueTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.assertIsNotNone(importlib.util.find_spec("dialogue_service"), "unified engine is missing")
        from dialogue_service import UnifiedDialogue
        self.engine_type = UnifiedDialogue

    def setup_engine(self, *answers):
        self.model = Completion(*answers)
        self.service = TaskService(self.model)
        self.engine = self.engine_type(self.service)

    async def turn(self, text, state=None, **kwargs):
        request = TaskTurnRequest(text=text, state=state, **kwargs)
        return await self.engine.turn(request, self.service._state(state), time.monotonic())

    def context(self, index=-1):
        return json.loads(self.model.messages[index][-1]["content"][0]["text"])

    async def test_original_material_three_turns_retains_goal_and_pairs(self):
        self.setup_engine(
            plan(pending={"text": "主要用来走路指引还是支撑身体？", "kind": "clarification"}),
            json.dumps(dict(answer="先按便携需求比较实际重量和折叠体积。", pending=None), ensure_ascii=False),
            plan(act="reply", deltas=[dict(key="usage", value="走路", quote="走路", kind="condition")],
                 pending={"text": "走路时主要需要方向指引还是支撑？", "kind": "clarification"}),
            json.dumps(dict(answer="用于走路时，继续比较正常使用的手感和收纳体积。", pending=None), ensure_ascii=False),
            plan(act="reply", deltas=[dict(key="usage", value="走路", quote="走路", kind="condition"),
                                      dict(key="need", value="需要指引", quote="需要指引", kind="condition")],
                 answer="用于行走指引时，可优先试握碳纤维和铝合金盲杖，比较重量、反馈和折叠体积。"))
        first = await self.turn("我想要一个轻便便于携带的盲杖，哪种材质比较符合我的需求", scene="aid")
        second = await self.turn("走路", first["state"], scene="aid")
        third = await self.turn("需要指引", second["state"], scene="aid")
        self.assertIn("材质", third["state"]["dialogue"]["goal"])
        self.assertEqual([f["value"] for f in third["state"]["dialogue"]["facts"]], ["走路", "需要指引"])
        self.assertIn(first["answer"], [entry["text"] for entry in self.context(2)["history"] if entry["role"] == "assistant"])
        self.assertEqual(third["answer"], third["speech"])
        self.assertEqual(third["meta"]["llm_calls"], 1)
        self.assertEqual(third["state"]["shopping"]["needs"], [])

    async def test_invalid_optional_patch_does_not_discard_safe_advice(self):
        self.setup_engine(plan(deltas=[None, {"key": "usage", "value": "旧发言", "quote": "旧发言"}],
                               answer="先比较折叠后的长度和实际重量。"))
        result = await self.turn("我想方便放包里", scene="aid")
        self.assertEqual(result["answer"], "先比较折叠后的长度和实际重量。")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])

    async def test_current_correction_can_bind_unique_key_despite_mistyped_reference(self):
        self.setup_engine(plan(deltas=[dict(key="usage", value="走路", quote="走路", kind="condition")]),
                          plan(act="correct", deltas=[dict(key="usage", value="支撑", quote="支撑", ref_id="invented", kind="condition")], answer="已经更新。"))
        first = await self.turn("走路", scene="aid")
        second = await self.turn("改成支撑", first["state"], scene="aid")
        self.assertEqual(second["answer"], "已经更新。")
        self.assertEqual([fact["value"] for fact in second["state"]["dialogue"]["facts"]], ["支撑"])
        self.assertEqual(second["state"]["dialogue"]["facts"][0]["source_statement_id"], "u2")

    async def test_valid_correction_replaces_one_fact(self):
        self.setup_engine(plan(deltas=[dict(key="usage", value="走路", quote="走路", kind="condition")]))
        first = await self.turn("走路", scene="aid")
        fact_id = first["state"]["dialogue"]["facts"][0]["id"]
        self.model.answers.append(plan(act="correct", deltas=[dict(key="usage", value="支撑", quote="支撑", ref_id=fact_id, kind="condition")]))
        second = await self.turn("改成支撑", first["state"], scene="aid")
        self.assertEqual([f["value"] for f in second["state"]["dialogue"]["facts"]], ["支撑"])

    async def test_confirmation_only_resolves_current_pending_not_approval(self):
        query = dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="导盲犬坐高铁")
        self.setup_engine(plan(lane="travel", goal="携导盲犬乘车", query=query),
                          json.dumps(dict(acknowledgement="none", step_ids=[], next_action="none", question="materials")),
                          plan(act="reply", lane="travel", goal="携导盲犬乘车", deltas=[dict(key="materials", value="ready", quote="准备好了", kind="completion")]),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], next_action="contact_operator", question="none")))
        first = await self.turn("导盲犬坐高铁", scene="travel")
        second = await self.turn("准备好了", first["state"], scene="travel")
        self.assertIn(first["answer"], [entry["text"] for entry in self.context(2)["history"] if entry["role"] == "assistant"])
        self.assertEqual(second["state"]["dialogue"]["facts"][0]["value"], "ready")
        self.assertIn("自述", second["answer"])
        self.assertIn("不代表", second["answer"])
        self.assertNotIn("残疾人证", second["answer"])
        self.assertEqual(second["answer"], second["speech"])

    async def test_bare_confirmation_does_not_invent_materials(self):
        self.setup_engine(plan(act="reply", lane="travel", goal="准备出行",
                               deltas=[dict(key="materials", value="ready", quote="准备好了", kind="completion")],
                               answer="已备齐全部证件，可以直接乘车。"))
        result = await self.turn("准备好了", scene="travel")
        self.assertIn("确认", result["answer"])
        self.assertEqual(result["state"]["dialogue"]["facts"], [])

    async def test_scope_change_invalidates_completion_and_old_evidence(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        memory = first["state"]["dialogue"]
        memory["facts"] = [dict(id="fact-ready", key="materials", value="ready", quote="准备好了", kind="completion", topic_id=memory["topic"]["id"], turn_id="old")]
        first["state"] = self.service._sign(first["state"])
        self.model.answers.append(plan(act="switch", lane="travel", goal="普通宠物运输", topic=dict(label="宠物", changed=True, quote="普通宠物"), query=dict(mode="rail", service="unsupported", operator="CR", scope="mainland_domestic", quote="普通宠物")))
        second = await self.turn("不是导盲犬，是普通宠物", first["state"], scene="travel")
        self.assertEqual(second["state"]["dialogue"]["facts"], [])
        self.assertEqual(second["evidence"], [])
        self.assertIn("未收录", second["answer"])

    async def test_travel_generated_policy_is_not_publishable_without_exact_step(self):
        self.setup_engine(plan(lane="travel", goal="铁路协助", query=dict(mode="rail", service="visual_assistance", operator="CR", scope="mainland_domestic", quote="高铁协助")),
                          json.dumps(dict(acknowledgement="none", step_ids=["fabricated-source:0"], next_action="none", question="none", answer="提前99小时申请就保证受理。")))
        result = await self.turn("高铁协助要多久", scene="travel")
        self.assertNotIn("99小时", result["answer"])
        self.assertNotIn("保证受理", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 2)

    async def test_outside_scope_never_receives_mainland_policy(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="OTHER", scope="other", quote="日本铁路")))
        result = await self.turn("日本铁路可以带导盲犬吗", scene="travel")
        self.assertEqual(result["evidence"], [])
        self.assertNotIn("残疾人证", result["answer"])

    async def test_product_lane_uses_existing_verifier_not_unverified_plan_answer(self):
        self.setup_engine(plan(lane="product", answer="这个版本保证可以朗读。"))
        verified_state = self.service._state(None)
        verified_state["answer"] = "所选版本的朗读功能尚未核实。"
        verified = self.service._response(verified_state, verified_state["answer"], [], time.monotonic(), 1)
        self.service._verify_dialogue_product = AsyncMock(return_value=verified)
        result = await self.turn("所选版本能读文字吗", scene="aid")
        self.assertEqual(result["answer"], "所选版本的朗读功能尚未核实。")
        self.assertEqual(result["answer"], result["speech"])
        self.assertEqual(result["meta"]["llm_calls"], 2)
        self.assertEqual(self.service._verify_dialogue_product.await_args.args[0].text, "所选版本能读文字吗")

    async def test_look_pairs_survive_image_replacement_without_old_visual_facts(self):
        from test_task_service import image
        self.setup_engine(plan(lane="look", goal="辨认物品", answer="你要看左边还是右边？", pending=dict(text="左边还是右边？", kind="clarification"),
                               look_observation=dict(status="conversation", visible=False, image_ids=[])),
                          plan(lane="look", goal="辨认物品", answer="当前这张图还看不清标签。"))
        first = await self.turn("帮我看一下", scene="look", images=[image("old")])
        second = await self.turn("左边那个", first["state"], scene="look", images=[image("new")])
        context = self.context()
        self.assertTrue(context["images_changed"])
        self.assertIn("左边还是右边", json.dumps(context, ensure_ascii=False))
        self.assertEqual([i["id"] for i in context["current_images"]], ["new"])
        self.assertEqual(second["state"]["dialogue"]["facts"], [])

    async def test_explicit_details_and_end_keep_memory_and_one_message(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        details = await self.turn("", first["state"], scene="travel", action="next")
        ended = await self.turn("", details["state"], scene="travel", action="end")
        self.assertEqual(first["state"]["dialogue"]["topic"], details["state"]["dialogue"]["topic"])
        self.assertEqual(ended["state"]["status"], "ended")
        self.assertEqual(ended["answer"], ended["speech"])
        self.assertNotEqual(details["message_id"], ended["message_id"])
        self.assertEqual(self.model.messages, [])

    async def test_untrusted_context_pairs_are_consumed_without_creating_facts(self):
        self.setup_engine(plan(lane="look", goal="辨认瓶子", answer="请补拍瓶身标签。"))
        entries = [dict(role="user", text="看看这张图"), dict(role="assistant", text="[旧图]左边是盐还是糖？")]
        first = await self.turn("左边的", scene="look", conversation_context=entries)
        self.assertIn("左边是盐还是糖", json.dumps(self.context(), ensure_ascii=False))
        self.assertEqual(first["state"]["dialogue"]["facts"], [])
        self.assertEqual(first["state"]["dialogue"]["history"][:2], entries)

    async def test_invalid_product_extraction_preserves_old_memory_with_clarification(self):
        from task_service import UnverifiedAnswer
        self.setup_engine(plan(lane="product", answer="已经核实。"))
        self.service._verify_dialogue_product = AsyncMock(side_effect=UnverifiedAnswer("unknown product"))
        result = await self.turn("这一款是什么型号", scene="aid")
        self.assertIn("核实", result["answer"])
        self.assertEqual(result["evidence"], [])
        self.assertEqual(result["answer"], result["message"]["text"])

    async def test_material_confirmation_cannot_be_written_under_unknown_pending_id(self):
        self.setup_engine(plan(lane="travel", deltas=[dict(key="materials", value="ready", quote="好了", kind="completion")]))
        result = await self.turn("好了", scene="travel")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])

    async def test_explicit_query_rejects_incompatible_operator(self):
        from task_service import TaskError
        self.setup_engine()
        with self.assertRaises(TaskError) as caught:
            await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog", operator="CA"))
        self.assertEqual(caught.exception.status_code, 422)

    async def test_details_read_fresh_source_and_do_not_repeat_obsolete_checklist(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        source = self.service.sources["rail-12306-guide-dog-boarding"]
        source["text"] = "材料说明已更新，请向实际运营方核对。"
        source.pop("preparation_steps", None)
        details = await self.turn("", first["state"], scene="travel", action="next")
        self.assertIn("材料说明已更新", details["answer"])
        self.assertNotIn("残疾人证", details["answer"])

    async def test_specific_product_retains_aid_goal_and_budget_and_single_revision(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="三百元", quote="三百元", kind="preference")]),
                          plan(lane="product", goal="核实型号", topic=dict(label="具体盲杖", changed=False, quote="")))
        first = await self.turn("希望三百元以内，选择轻便材质", scene="aid")
        verified_state = copy.deepcopy(first["state"])
        verified_state["revision"] += 1
        verified = self.service._response(verified_state, "型号还需核实。", [], time.monotonic(), 1)
        self.service._verify_dialogue_product = AsyncMock(return_value=verified)
        second = await self.turn("这根具体型号如何", first["state"], scene="aid")
        self.assertEqual(second["state"]["dialogue"]["goal"], first["state"]["dialogue"]["goal"])
        self.assertEqual(second["state"]["dialogue"]["facts"][0]["value"], "三百元")
        self.assertEqual(second["state"]["revision"], first["state"]["revision"] + 1)
        passed = self.service._verify_dialogue_product.await_args.args[0]
        self.assertEqual(passed.state["shopping"]["needs"][0]["value"], "三百元")
        self.assertEqual(second["state"]["shopping"]["needs"], [])

    async def test_travel_deadline_branches_are_selected_as_one_group(self):
        for source_id, indices, required in (("rail-12306-appointment-time", [0], ["6小时", "不足6小时", "60分钟"]),
                                             ("air-airchina-visual-assistance", [0], ["2小时", "120分钟"])):
            mode = "rail" if source_id.startswith("rail") else "air"
            self.setup_engine(plan(lane="travel", query=dict(mode=mode, service="visual_assistance", operator="CR" if mode == "rail" else "CA", scope="mainland_domestic", quote="申请")),
                              json.dumps(dict(step_ids=[f"{source_id}:{index}" for index in indices])))
            result = await self.turn("申请要提前多久", scene="travel")
            for text in required:
                self.assertIn(text, result["answer"])

    async def test_unasked_pending_question_does_not_create_an_extra_question(self):
        self.setup_engine(plan(answer="先比较材质与折叠体积。", pending=dict(text="主要用于方向指引吗？", kind="clarification")),
                          json.dumps(dict(answer="先比较材质与折叠体积。", pending=None), ensure_ascii=False))
        result = await self.turn("想要轻便盲杖", scene="aid")
        self.assertEqual(result["answer"], "先比较材质与折叠体积。")
        self.assertIsNone(result["state"]["dialogue"]["pending"])

    async def test_spontaneous_missing_material_is_not_a_confirmation(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        self.model.answers.extend([plan(act="update", lane="travel", deltas=[dict(key="materials", value="missing", quote="还差免疫证明", kind="completion")]),
                                   json.dumps(dict(acknowledgement="noted", step_ids=[], next_action="check_materials"))])
        result = await self.turn("还差免疫证明", first["state"], scene="travel")
        self.assertEqual(result["state"]["dialogue"]["facts"][0]["value"], "missing")
        self.assertIn("还差免疫证明", result["answer"])

    async def test_ready_record_can_be_corrected_after_pending_is_consumed(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        memory = first["state"]["dialogue"]
        memory["facts"] = [dict(id="fact-ready", key="materials", value="ready", quote="准备好了", kind="completion", topic_id=memory["topic"]["id"], turn_id="old")]
        first["state"] = self.service._sign(first["state"])
        self.model.answers.extend([plan(act="correct", lane="travel", deltas=[dict(key="materials", value="missing", quote="其实还差一份免疫证明", ref_id="fact-ready", kind="completion")]),
                                   json.dumps(dict(acknowledgement="corrected", step_ids=[], next_action="check_materials"))])
        result = await self.turn("其实还差一份免疫证明", first["state"], scene="travel")
        self.assertEqual([f["value"] for f in result["state"]["dialogue"]["facts"]], ["missing"])
        self.assertIn("其实还差一份免疫证明", result["answer"])

    async def test_withdrawn_preference_is_removed_by_reference(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="三百元", quote="三百元", kind="preference")]))
        first = await self.turn("三百元以内", scene="aid")
        fact_id = first["state"]["dialogue"]["facts"][0]["id"]
        self.model.answers.append(plan(act="correct", deltas=[dict(op="remove", key="budget", quote="预算限制撤回", ref_id=fact_id, kind="preference")]))
        second = await self.turn("刚才的预算限制撤回", first["state"], scene="aid")
        self.assertEqual(second["state"]["dialogue"]["facts"], [])

    async def test_unclear_look_does_not_publish_speculative_target_or_dates(self):
        from test_task_service import image
        self.setup_engine(plan(lane="look", answer="这是盐，生产日期2026年11月1日。",
                               look_observation=dict(status="unclear", visible=False, image_ids=["current"])))
        result = await self.turn("这是盐吗，日期呢", scene="look", images=[image("current")])
        self.assertNotIn("2026", result["answer"])
        self.assertNotIn("这是盐", result["answer"])
        self.assertEqual(result["answer"], result["speech"])

    async def test_old_image_id_cannot_ground_current_visual_answer(self):
        from test_task_service import image
        self.setup_engine(plan(lane="look", answer="当前瓶中是白糖。",
                               look_observation=dict(status="clear", visible=True, image_ids=["old"])))
        result = await self.turn("这是什么", scene="look", images=[image("new")])
        self.assertNotIn("白糖", result["answer"])

    async def test_evidence_action_revalidates_travel_scope_metadata(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        self.service.sources["rail-12306-guide-dog-boarding"]["route_scope"] = "other"
        result = await self.turn("", first["state"], scene="travel", action="evidence")
        self.assertEqual(result["evidence"], [])

    async def test_explicit_new_aid_task_replaces_goal_and_does_not_assume_same_budget(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="三百元", quote="三百元", kind="preference")]),
                          plan(act="switch", lane="advice", goal="挑选操作简单的听书机",
                               topic=dict(label="听书机", changed=True, quote="不买盲杖了，改看听书机"),
                               answer="可以先比较听书机的实体按键和离线播放操作。"))
        first = await self.turn("三百元以内选轻便盲杖", scene="aid")
        second = await self.turn("不买盲杖了，改看听书机", first["state"], scene="aid")
        self.assertEqual(second["state"]["dialogue"]["goal"], "挑选操作简单的听书机")
        self.assertEqual(second["state"]["dialogue"]["facts"], [])

    async def test_remove_null_and_replacement_are_one_correction_transaction(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        memory = first["state"]["dialogue"]
        memory["facts"] = [dict(id="ready-id", key="materials_status", value="ready", quote="准备好了", kind="completion", topic_id=memory["topic"]["id"], turn_id="old")]
        first["state"] = self.service._sign(first["state"])
        self.model.answers.extend([plan(act="correct", lane="travel", deltas=[
            dict(op="remove", key="materials_status", value=None, quote="免疫证明还没拿到", ref_id="ready-id", kind="completion"),
            dict(op="set", key="materials_status", value="missing", quote="免疫证明还没拿到", ref_id=None, kind="completion")]),
            json.dumps(dict(acknowledgement="corrected", step_ids=[], next_action="check_materials"))])
        result = await self.turn("等一下，免疫证明还没拿到", first["state"], scene="travel")
        self.assertEqual([f["value"] for f in result["state"]["dialogue"]["facts"]], ["missing"])
        self.assertNotIn("dialogue_issue", result["meta"])

    async def test_correction_can_add_actual_user_budget_without_a_prior_budget_fact(self):
        self.setup_engine(plan(act="correct", deltas=[dict(key="budget", value="500", quote="预算最多500", kind="condition")], answer="按你最多500的预算继续比较。"))
        result = await self.turn("我的预算最多500，不是卖家标价899", scene="aid")
        self.assertEqual([f["value"] for f in result["state"]["dialogue"]["facts"]], ["500"])

    async def test_invalid_replacement_deactivates_old_fact_and_retains_current_statement(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="300", quote="300", kind="condition")]))
        first = await self.turn("预算300", scene="aid")
        fact_id = first["state"]["dialogue"]["facts"][0]["id"]
        self.model.answers.append(plan(act="correct", deltas=[
            dict(op="remove", key="budget", value=None, quote="改成500", ref_id=fact_id, kind="condition"),
            dict(key="budget", value="900", quote="改成900", kind="condition")]))
        result = await self.turn("改成500", first["state"], scene="aid")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])
        self.assertEqual(result["state"]["dialogue"]["statements"][-1]["text"], "改成500")
        self.assertNotIn("dialogue_issue", result["meta"])

    async def test_null_optional_fields_keep_a_safe_core_answer(self):
        self.setup_engine(plan(goal=None, question=None, topic=dict(label=None, changed=False, quote=None), deltas=None,
                               answer="先比较实际折叠体积，再核对重量。"))
        result = await self.turn("怎样方便放进包里", scene="aid")
        self.assertEqual(result["answer"], "先比较实际折叠体积，再核对重量。")

    async def test_focus_image_is_passed_and_other_image_cannot_ground_answer(self):
        from test_task_service import image
        self.setup_engine(plan(lane="look", answer="选中照片是白糖。", look_observation=dict(status="clear", visible=True, image_ids=["a"])))
        result = await self.turn("看选中的照片", scene="look", images=[image("a"), image("b")], focus_image_id="b")
        self.assertEqual(self.context()["focus_image_id"], "b")
        self.assertNotIn("白糖", result["answer"])

    async def test_failed_scope_patch_does_not_show_previous_policy(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        self.model.answers.append(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CA", scope="other", quote="日本")))
        result = await self.turn("改坐日本铁路", first["state"], scene="travel")
        self.assertEqual(result["evidence"], [])
        self.assertEqual(result["next_steps"], [])
        self.assertNotIn("travel_info", result)
        self.assertEqual(result["state"]["dialogue"]["query"], first["state"]["dialogue"]["query"])

    async def test_operator_enrichment_keeps_user_conditions_but_invalidates_completion(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="air", operator=None, service="guide_dog", scope="unknown", quote="飞机"),
                               deltas=[dict(key="need", value="需要引导", quote="需要引导", kind="condition")]))
        first = await self.turn("坐飞机，需要引导", scene="travel")
        memory = first["state"]["dialogue"]
        memory["facts"].append(dict(id="ready-id", key="materials", value="ready", quote="准备好了", kind="completion", topic_id=memory["topic"]["id"], turn_id="old"))
        first["state"] = self.service._sign(first["state"])
        self.model.answers.extend([plan(lane="travel", query=dict(mode="air", operator="MU", service="guide_dog", scope="mainland_domestic", quote="东航国内")),
                                   json.dumps(dict(step_ids=[], question="none"))])
        result = await self.turn("实际承运是东航国内", first["state"], scene="travel")
        self.assertEqual([f["value"] for f in result["state"]["dialogue"]["facts"]], ["需要引导"])

    async def test_semantically_same_pending_question_is_not_appended_twice(self):
        self.setup_engine(plan(answer="你主要想用来指引方向，还是支撑身体？",
                               pending=dict(text="是为方向引导还是身体支撑？", kind="clarification")),
                          json.dumps(dict(answer="你主要想用来指引方向，还是支撑身体？",
                                          pending=dict(text="是为方向引导还是身体支撑？", kind="clarification")), ensure_ascii=False))
        result = await self.turn("怎么选盲杖", scene="aid")
        self.assertEqual(result["answer"].count("？"), 1)
        self.assertIn(result["state"]["dialogue"]["pending"]["text"], result["answer"])

    async def test_normalized_preference_value_is_preserved_as_current_user_quote(self):
        self.setup_engine(plan(deltas=[dict(key="priority", value="high", quote="我更在意接头牢靠", kind="preference")]))
        result = await self.turn("我更在意接头牢靠", scene="aid")
        self.assertEqual(result["state"]["dialogue"]["facts"][0]["value"], "我更在意接头牢靠")

    async def test_format_diagnostics_only_expose_field_location_and_type(self):
        self.setup_engine(plan(lane="private-body-value"))
        result = await self.turn("未公开的个人内容", scene="aid")
        fields = result["meta"]["dialogue_issue_fields"]
        self.assertEqual(fields[0]["loc"], ["lane"])
        self.assertEqual(set(fields[0]), {"loc", "type"})
        self.assertNotIn("private-body-value", json.dumps(fields))

    async def test_advice_does_not_invent_product_dimensions_from_material(self):
        self.setup_engine(plan(answer="碳纤维折叠后通常25–30cm，可以放小包。"),
                          json.dumps(dict(answer="收纳尺寸要核对这款的具体规格，不能仅凭材质判断。", pending=None), ensure_ascii=False))
        result = await self.turn("哪种材质方便放小包", scene="aid")
        self.assertNotIn("30cm", result["answer"])
        self.assertIn("规格", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 2)

    async def test_previous_assistant_number_does_not_authorize_advice_quantity(self):
        self.setup_engine(plan(answer="它折叠后30cm。"), json.dumps(dict(answer="它还是30cm。"), ensure_ascii=False))
        result = await self.turn("这材质折叠能放包吗", scene="aid", conversation_context=[
            dict(role="user", text="说说折叠盲杖"), dict(role="assistant", text="折叠后30cm")])
        self.assertNotIn("30cm", result["answer"])

    async def test_user_measurement_condition_can_be_repeated_without_extra_call(self):
        self.setup_engine(plan(answer="需要核对折好后的最长尺寸是否小于30厘米。"))
        result = await self.turn("包里面长30厘米，怎么确认放得下", scene="aid")
        self.assertIn("30厘米", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 1)

    async def test_money_amount_cannot_authorize_a_length(self):
        self.setup_engine(plan(answer="预算300元可以买折好300cm的。"), json.dumps(dict(answer="先核对具体型号的收纳尺寸，再判断预算。"), ensure_ascii=False))
        result = await self.turn("预算300元", scene="aid")
        self.assertNotIn("300cm", result["answer"])

    async def test_spontaneous_prepared_statement_is_self_report_not_checklist_completion(self):
        self.setup_engine(plan(lane="travel", goal="核对国航携犬要求",
                               query=dict(mode="air", service="guide_dog", operator="CA", scope="mainland_domestic", quote="国航"),
                               deltas=[dict(key="materials_status", value="ready", quote="相关证件已经在手里", target_quote="相关证件", kind="completion")]),
                          json.dumps(dict(acknowledgement="noted", step_ids=[], question="none")))
        result = await self.turn("我带导盲犬坐国内飞机，相关证件已经在手里，想核对国航要求", scene="travel")
        fact = result["state"]["dialogue"]["facts"][0]
        self.assertEqual(fact["kind"], "condition")
        self.assertEqual(fact["value"], "相关证件已经在手里")
        self.assertNotIn("dialogue_issue", result["meta"])
        self.assertIsNone(self.context()["current_completion"])

    async def test_ready_auxiliary_patch_without_target_does_not_block_policy_question(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="air", service="guide_dog", operator="CA", scope="mainland_domestic", quote="国航"),
                               deltas=[dict(key="materials_status", value="ready", quote="相关证件已经在手里", kind="completion")]),
                          json.dumps(dict(step_ids=["air-airchina-guide-dog:0"])))
        result = await self.turn("相关证件已经在手里，想核对国航携犬要求", scene="travel")
        self.assertNotIn("dialogue_issue", result["meta"])
        self.assertEqual(result["state"]["dialogue"]["facts"], [])
        self.assertIn("48小时", result["answer"])

    async def test_natural_source_question_uses_current_verified_evidence(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        self.model.answers.append(plan(act="details", lane="travel", view="evidence", answer="凭记忆回答。"))
        result = await self.turn("刚才的依据在哪能查", first["state"], scene="travel")
        self.assertIn("rail-12306-guide-dog-boarding", [item["source_id"] for item in result["evidence"]])
        self.assertNotIn("凭记忆", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 1)
        self.assertTrue(self.context()["verified_sources"])

    async def test_reported_object_survives_history_window_without_becoming_verified(self):
        reviewed = json.dumps(dict(answer="可以按说明正常试用，先看操作是否顺手。"), ensure_ascii=False)
        self.setup_engine(plan(object_ref=dict(model="Audio-R", quote="卖家说Audio-R有凸起按键", attribution="seller")), reviewed,
                          plan(), reviewed, plan(), reviewed, plan(), reviewed,
                          plan(lane="product", product_query=dict(attributes=["operation"], intent="attribute")))
        result = await self.turn("卖家说Audio-R有凸起按键，这就一定好用吗", scene="aid")
        for text in ("先谈试用", "我想实际试试", "先关注操作"):
            result = await self.turn(text, result["state"], scene="aid")
        memory = result["state"]["dialogue"]
        self.assertNotIn("Audio-R", json.dumps(memory["history"], ensure_ascii=False))
        self.assertEqual(memory["object_ref"]["model"], "Audio-R")
        self.assertEqual(memory["object_ref"]["status"], "reported")
        self.assertEqual(memory["facts"], [])
        verified = self.service._response(copy.deepcopy(result["state"]), "操作说明尚未核实。", [], time.monotonic(), 1)
        self.service._verify_dialogue_product = AsyncMock(return_value=verified)
        await self.turn("这台的操作方式有厂家资料吗", result["state"], scene="aid")
        semantic = self.service._verify_dialogue_product.await_args.args[2]
        self.assertEqual(semantic["object_ref"]["model"], "Audio-R")
        self.assertEqual(semantic["object_ref"]["attribution"], "seller")

    async def test_remove_without_quote_uses_same_transaction_replacement(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="300", quote="300", kind="condition")]))
        first = await self.turn("预算300", scene="aid")
        fact_id = first["state"]["dialogue"]["facts"][0]["id"]
        self.model.answers.append(plan(act="correct", deltas=[dict(op="remove", key="budget", ref_id=fact_id),
            dict(key="budget", value="500", quote="预算改成500", kind="condition")]))
        result = await self.turn("预算改成500", first["state"], scene="aid")
        self.assertEqual([fact["value"] for fact in result["state"]["dialogue"]["facts"]], ["500"])

    async def test_standalone_remove_without_quote_is_bound_to_current_correction(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="300", quote="300", kind="condition")]))
        first = await self.turn("预算300", scene="aid")
        fact_id = first["state"]["dialogue"]["facts"][0]["id"]
        self.model.answers.append(plan(act="correct", deltas=[dict(op="remove", key="budget", ref_id=fact_id)]))
        result = await self.turn("预算先不设上限了", first["state"], scene="aid")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])
        self.assertNotIn("dialogue_issue", result["meta"])

    async def test_missing_quote_does_not_make_unknown_removal_reference_valid(self):
        self.setup_engine(plan(act="correct", deltas=[dict(op="remove", key="budget", ref_id="invented")]))
        result = await self.turn("预算取消", scene="aid")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])
        self.assertEqual(result["meta"]["dialogue_memory_issues"][0]["code"], "unbound_remove")
        self.assertNotIn("dialogue_issue", result["meta"])

    async def test_view_steps_cannot_override_a_material_confirmation(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="导盲犬高铁")),
                          json.dumps(dict(step_ids=["rail-12306-guide-dog-boarding:0"], question="materials")),
                          plan(act="reply", lane="travel", view="steps", deltas=[dict(key="materials", value="ready", quote="准备好了", kind="completion")]),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], next_action="contact_operator")))
        first = await self.turn("导盲犬高铁", scene="travel")
        result = await self.turn("准备好了", first["state"], scene="travel")
        self.assertIn("自述", result["answer"])
        self.assertNotIn("残疾人证", result["answer"])

    async def test_view_steps_without_previous_steps_answers_new_method_question(self):
        self.setup_engine(plan(act="details", view="steps", answer="试用时按说明正常操作，留意能否顺手完成开关和收放。"))
        result = await self.turn("试用时怎么检查", scene="aid")
        self.assertIn("正常操作", result["answer"])
        self.assertNotIn("没有额外", result["answer"])

    async def test_view_cannot_block_new_scope_query(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        self.model.answers.append(plan(act="switch", lane="travel", view="steps", topic=dict(changed=True, label="国外飞行", quote="要飞国外"),
                                       query=dict(mode="air", service="guide_dog", operator=None, scope="other", quote="要飞国外")))
        result = await self.turn("现在要飞国外", first["state"], scene="travel")
        self.assertEqual(result["state"]["dialogue"]["query"]["scope"], "other")
        self.assertNotIn("dialogue_issue", result["meta"])
        self.assertEqual(result["evidence"], [])

    async def test_material_update_omits_shown_steps_and_keeps_new_step(self):
        source = "rail-12306-guide-dog-boarding"
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="导盲犬高铁")),
                          json.dumps(dict(step_ids=[source + ":0", source + ":1"], question="materials")),
                          plan(act="update", lane="travel", deltas=[dict(key="materials", value="missing", quote="还缺免疫证明", kind="completion")]),
                          json.dumps(dict(acknowledgement="noted", step_ids=[source + ":0", source + ":1", source + ":2"], next_action="check_materials")))
        first = await self.turn("导盲犬高铁", scene="travel")
        result = await self.turn("还缺免疫证明", first["state"], scene="travel")
        self.assertNotIn("残疾人证", result["answer"])
        self.assertNotIn("IGDF", result["answer"])
        self.assertIn("安全检查", result["answer"])
        self.assertEqual(result["state"]["dialogue"]["shown_step_ids"], [source + ":0", source + ":1", source + ":2"])
        self.model.answers.append(plan(act="details", lane="travel", view="steps"))
        details = await self.turn("完整步骤再读一次", result["state"], scene="travel")
        self.assertIn("残疾人证", details["answer"])

    async def test_unknown_station_contact_is_an_explicit_information_gap(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁")),
                          json.dumps(dict(step_ids=[], missing_info="local_contact", next_action="contact_operator")))
        result = await self.turn("坐高铁，怎么联系具体车站", scene="travel")
        self.assertIn("联系方式", result["answer"])
        self.assertIn("没有", result["answer"])
        self.assertFalse(any(character.isdigit() for character in result["answer"]))

    async def test_reported_product_statement_keeps_seller_attribution(self):
        self.setup_engine(plan(answer="Audio-B只能联网下载，所以先确认你能否接受这个使用方式。", answer_basis="reported_object",
                               object_ref=dict(model="Audio-B", quote="卖家说Audio-B只能联网下载", attribution="seller")),
                          json.dumps(dict(answer="若你转述的卖家说明属实，先考虑是否接受这种获取内容的方式。"), ensure_ascii=False))
        result = await self.turn("卖家说Audio-B只能联网下载，适合我吗", scene="aid")
        self.assertIn("卖家", result["answer"])
        self.assertIn("转述", result["answer"])

    async def test_clipped_seller_price_is_not_a_personal_budget(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="899元", quote="899元", kind="condition")]))
        result = await self.turn("卖家标价899元，我先想知道按键好不好找", scene="aid")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])

    async def test_raw_statement_ledger_survives_optional_patch_failure(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="300", quote="300", kind="condition")]),
                          plan(act="correct", deltas=[dict(op="set", ref_id="broken-id", key="budget", value=None)],
                               answer="先按你这次的想法讨论，暂时不使用旧预算。"))
        first = await self.turn("预算300", scene="aid")
        second = await self.turn("预算先不设上限了", first["state"], scene="aid")
        statements = second["state"]["dialogue"]["statements"]
        self.assertEqual([item["id"] for item in statements], ["u1", "u2"])
        self.assertEqual([item["text"] for item in statements], ["预算300", "预算先不设上限了"])
        self.assertEqual(second["state"]["dialogue"]["facts"], [])
        self.assertNotIn("dialogue_issue", second["meta"])
        self.assertIn("这次的想法", second["answer"])
        self.assertEqual(self.context()["current_statement_id"], "u2")

    async def test_historical_statement_cannot_override_newer_budget(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="300", quote="预算300", kind="condition")]))
        first = await self.turn("预算300", scene="aid")
        fact_id = first["state"]["dialogue"]["facts"][0]["id"]
        self.model.answers.extend([plan(act="correct", deltas=[dict(key="budget", value="500", quote="预算500", ref_id=fact_id, kind="condition")]),
                                   plan(deltas=[dict(key="budget", value="300", quote="预算300", source_statement_id="u1", kind="condition")])])
        second = await self.turn("改成预算500", first["state"], scene="aid")
        third = await self.turn("接着说说选择方法", second["state"], scene="aid")
        self.assertEqual(third["state"]["dialogue"]["facts"][0]["value"], "500")
        self.assertEqual(third["state"]["dialogue"]["facts"][0]["source_statement_id"], "u2")

    async def test_missing_completion_with_mistyped_reference_keeps_current_statement(self):
        source = "rail-12306-guide-dog-boarding"
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="导盲犬高铁")),
                          json.dumps(dict(step_ids=[source + ":0"], question="materials")),
                          plan(act="reply", lane="travel", deltas=[dict(key="documents", value="ready", quote="准备好了", kind="completion")]),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], question="none")),
                          plan(act="correct", lane="travel", deltas=[dict(key="dog_docs", value="missing", quote="免疫证明还没拿到", target_quote="免疫证明", ref_id="wrong-copy", kind="completion")]),
                          json.dumps(dict(acknowledgement="corrected", step_ids=[], question="materials")))
        first = await self.turn("导盲犬高铁", scene="travel")
        second = await self.turn("准备好了", first["state"], scene="travel")
        third = await self.turn("等一下，免疫证明还没拿到", second["state"], scene="travel")
        fact = third["state"]["dialogue"]["facts"][0]
        self.assertEqual((fact["key"], fact["value"], fact["source_statement_id"]), ("materials_status", "missing", "u3"))
        self.assertNotIn("是否已经备齐", third["answer"])
        self.assertNotIn("dialogue_issue", third["meta"])

    async def test_unknown_reference_does_not_remove_a_fact_from_another_topic(self):
        self.setup_engine(plan(deltas=[dict(key="budget", value="300", quote="预算300", kind="condition")]))
        first = await self.turn("预算300", scene="aid")
        first["state"]["dialogue"]["facts"][0]["topic_id"] = "different-topic"
        first["state"] = self.service._sign(first["state"])
        self.model.answers.append(plan(act="correct", deltas=[dict(op="remove", ref_id="unknown", key="budget")], answer="可以先讨论当前选择。"))
        second = await self.turn("刚才那项撤回", first["state"], scene="aid")
        self.assertEqual(len(second["state"]["dialogue"]["facts"]), 1)
        self.assertNotIn("dialogue_issue", second["meta"])

    async def test_trial_advice_is_not_attributed_to_the_seller(self):
        self.setup_engine(plan(answer="建议先试找播放和音量键，再正常操作一次。", answer_basis="general",
                               object_ref=dict(model="Audio-R", quote="卖家说Audio-R有凸起按键", attribution="seller")),
                          json.dumps(dict(answer="建议先试找播放和音量键，再正常操作一次。"), ensure_ascii=False))
        result = await self.turn("卖家说Audio-R有凸起按键，我怎么试", scene="aid")
        self.assertEqual(result["answer"], "建议先试找播放和音量键，再正常操作一次。")

    async def test_reported_capability_uses_a_separate_source_limit(self):
        self.setup_engine(plan(answer="如果只能联网下载，需要先判断你能否接受这一点；试用时可正常操作播放键。", answer_basis="reported_object",
                               object_ref=dict(model="Audio-R", quote="卖家说Audio-R只能联网下载", attribution="seller")),
                          json.dumps(dict(answer="若卖家描述属实，先判断是否接受这种方式；试用时正常操作播放键。"), ensure_ascii=False))
        result = await self.turn("卖家说Audio-R只能联网下载，怎么考虑和试用", scene="aid")
        self.assertFalse(result["answer"].startswith("按你转述的卖家说明"))
        self.assertIn("仍待核实", result["answer"])

    async def test_query_echo_and_topic_label_do_not_change_existing_scope(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="国内高铁")),
                          json.dumps(dict(step_ids=[], question="materials")),
                          plan(act="reply", lane="travel", topic=dict(label="准备完成", changed=True, quote="国内高铁"),
                               query=dict(mode="rail", service="guide_dog", operator=None, scope="unknown", quote="国内高铁"),
                               deltas=[dict(kind="completion", key="materials_status", value="ready", quote="补好了")]),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], next_action="contact_operator")))
        first = await self.turn("国内高铁带导盲犬", scene="travel")
        second = await self.turn("补好了，接下来呢", first["state"], scene="travel")
        self.assertNotIn("dialogue_issue", second["meta"])
        self.assertEqual(second["state"]["dialogue"]["query"], first["state"]["dialogue"]["query"])
        self.assertIn("自述", second["answer"])

    async def test_explicit_scope_switch_without_current_source_still_requires_confirmation(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        self.model.answers.append(plan(act="switch", lane="travel", topic=dict(label="另一范围", changed=True, new_goal=True, quote="改查另一范围"),
                                       query=dict(mode="air", service="guide_dog", operator="CA", scope="other", quote="")))
        result = await self.turn("改查另一范围", first["state"], scene="travel")
        self.assertEqual(result["meta"]["dialogue_issue"], "scope_patch")
        self.assertEqual(result["evidence"], [])

    async def test_reported_capability_inference_gets_one_evidence_review(self):
        self.setup_engine(plan(answer="Audio-B没有U盘口，所以不能插U盘。", answer_basis="reported_object",
                               object_ref=dict(model="Audio-B", quote="卖家说Audio-B只能联网下载", attribution="seller")),
                          json.dumps(dict(answer="不能据此确认是否有接口；卖家描述的是下载方式，接口和播放能力仍需对应说明。", pending=None), ensure_ascii=False))
        result = await self.turn("卖家说Audio-B只能联网下载，所以它没有U盘口，对吧", scene="aid")
        self.assertNotIn("没有U盘口，所以", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 2)
        review = self.context()
        self.assertEqual(review["query"]["statement_id"], "u1")
        self.assertEqual(review["statements"][0]["text"], review["query"]["text"])
        self.assertEqual(review["reported_object"]["model"], "Audio-B")

    async def test_reported_object_and_numeric_checks_share_one_review(self):
        self.setup_engine(plan(answer="Audio-B仅有30cm，肯定适合这个用途。", answer_basis="reported_object",
                               object_ref=dict(model="Audio-B", quote="卖家说型号Audio-B", attribution="seller")),
                          json.dumps(dict(answer="当前转述不能确认这件商品的尺寸或适用性，需核对对应规格。"), ensure_ascii=False))
        result = await self.turn("卖家说型号Audio-B，能判断是否适合吗", scene="aid")
        self.assertNotIn("30cm", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 2)

    async def test_contact_action_has_an_actionable_source_or_explicit_channel_gap(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁")),
                          json.dumps(dict(step_ids=[], next_action="contact_operator", question="none")))
        result = await self.turn("高铁怎么联系车站", scene="travel")
        self.assertIn("官方来源", result["answer"])
        self.assertIn("未收录", result["answer"])

    async def test_independent_advice_excludes_draft_and_assistant_assertions(self):
        self.setup_engine(plan(answer="DRAFT_FALSE_ASSERTION：第二台缺少这个接口。", answer_basis="reported_object",
                               object_ref=dict(model="Audio-B", quote="卖家说Audio-B提供一种内容来源", attribution="seller")),
                          json.dumps(dict(supported_quotes=[], unknowns=["接口情况"], answer="现有转述只说明内容来源，不能据此判断接口情况。"), ensure_ascii=False))
        result = await self.turn("卖家说Audio-B提供一种内容来源，所以没有接口，对吗", scene="aid", conversation_context=[
            dict(role="user", text="看看第二台"), dict(role="assistant", text="ASSISTANT_FALSE_ASSERTION：第二台缺少接口。")])
        independent = self.context()
        self.assertNotIn("DRAFT_FALSE_ASSERTION", json.dumps(independent, ensure_ascii=False))
        self.assertNotIn("ASSISTANT_FALSE_ASSERTION", json.dumps(independent, ensure_ascii=False))
        self.assertNotIn("draft_not_evidence", independent)
        self.assertNotIn("dialogue_context", independent)
        self.assertEqual(independent["query"]["text"], "卖家说Audio-B提供一种内容来源，所以没有接口，对吗")
        self.assertEqual([entry["text"] for entry in independent["statements"]], [independent["query"]["text"]])
        self.assertIn("background_goal", independent)
        self.assertEqual(result["meta"]["llm_calls"], 2)

    async def test_optional_clarification_gets_one_independent_answer_pass(self):
        self.setup_engine(plan(answer="你具体还想问哪方面？", pending=dict(text="哪方面？", kind="clarification")),
                          json.dumps(dict(supported_quotes=[], unknowns=[], answer="先按你希望便于携带的目标比较实际重量和折叠体积；材质本身不能替代这两项规格。", pending=None), ensure_ascii=False))
        result = await self.turn("想要便于携带的盲杖，怎么选择", scene="aid")
        self.assertNotIn("哪方面", result["answer"])
        self.assertIsNone(result["state"]["dialogue"]["pending"])
        self.assertEqual(result["meta"]["llm_calls"], 2)

    async def test_question_punctuation_triggers_same_pass_without_pending(self):
        self.setup_engine(plan(answer="预算和路程分别是多少？", pending=None),
                          json.dumps(dict(answer="可以先按携带方便来筛选，比较实际重量和收纳体积。", pending=None), ensure_ascii=False))
        result = await self.turn("我想携带方便", scene="aid")
        self.assertEqual(result["meta"]["llm_calls"], 2)
        self.assertNotIn("路程", result["answer"])

    async def test_cancelled_input_is_recovered_as_a_user_statement_before_current_input(self):
        started = asyncio.Event()
        messages_seen = []

        async def complete(messages):
            messages_seen.append(copy.deepcopy(messages))
            if len(messages_seen) == 1:
                started.set()
                await asyncio.Future()
            return plan(topic=dict(label="盲杖材质", changed=True, quote="想选轻便盲杖材质", new_goal=False),
                        deltas=[dict(key="priority", value="轻便", quote="轻便", source_statement_id="u1", kind="preference")],
                        answer="按行走指引的用途，先比较实际重量、折叠体积和正常使用时的反馈。")

        self.service = TaskService(complete)
        self.engine = self.engine_type(self.service)
        original = "我想选轻便盲杖材质"
        cancelled = asyncio.create_task(self.turn(original, scene="aid", turn_id="input-first"))
        await started.wait()
        cancelled.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await cancelled
        result = await self.turn("需要指引", scene="aid", turn_id="input-second",
                                 unanswered_user_turns=[dict(turn_id="input-first", text=original)])
        context = json.loads(messages_seen[-1][-1]["content"][0]["text"])
        self.assertEqual([entry["text"] for entry in context["statements"]], [original, "需要指引"])
        self.assertEqual(context["current_statement_id"], "u2")
        self.assertEqual(context["history"], [])
        memory = result["state"]["dialogue"]
        self.assertEqual([entry["input_turn_id"] for entry in memory["statements"]], ["input-first", "input-second"])
        self.assertTrue(all(entry["topic_id"] == memory["topic"]["id"] for entry in memory["statements"]))
        self.assertEqual(memory["facts"][0]["source_statement_id"], "u1")
        self.assertEqual(context["current_images"], [])

    async def test_input_events_deduplicate_and_statement_sequence_is_not_response_revision(self):
        self.setup_engine(plan(), plan())
        original = dict(turn_id="input-first", text="想选轻便盲杖")
        current = dict(turn_id="input-second", text="需要指引")
        first = await self.turn(current["text"], scene="aid", turn_id=current["turn_id"],
                                unanswered_user_turns=[original, original, current])
        first_memory = first["state"]["dialogue"]
        self.assertEqual([entry["id"] for entry in first_memory["statements"]], ["u1", "u2"])
        self.assertEqual([entry["source_revision"] for entry in first_memory["statements"]], [1, 2])
        self.assertEqual(first["state"]["revision"], 1)
        second = await self.turn("接着比较", first["state"], scene="aid", turn_id="input-third",
                                 unanswered_user_turns=[original, current])
        memory = second["state"]["dialogue"]
        self.assertEqual([entry["input_turn_id"] for entry in memory["statements"]], ["input-first", "input-second", "input-third"])
        self.assertEqual([entry["id"] for entry in memory["statements"]], ["u1", "u2", "u3"])
        self.assertEqual(memory["current_statement_id"], "u3")
        self.assertEqual(memory["statements"][-1]["source_revision"], 3)
        self.assertEqual(second["state"]["revision"], 2)

    async def test_travel_composer_recovers_missing_then_ready_in_two_calls_each(self):
        self.setup_engine()
        first = await self.turn("", scene="travel", action="travel_info", travel_info=dict(mode="rail", service="guide_dog"))
        self.model.answers.extend([
            plan(act="update", lane="travel", deltas=[dict(kind="completion", key="documents", value="免疫证明未取得", quote="免疫证明还没拿到")]),
            json.dumps(dict(step_ids=[], question="missing_item", next_action="check_materials",
                            material_state=dict(status="missing", quote="免疫证明还没拿到")), ensure_ascii=False),
            plan(act="reply", lane="travel", deltas=[]),
            json.dumps(dict(acknowledgement="ready", step_ids=[], question="materials", next_action="contact_operator",
                            material_state=dict(status="ready", quote="补好了")), ensure_ascii=False)])
        missing = await self.turn("免疫证明还没拿到", first["state"], scene="travel")
        fact = missing["state"]["dialogue"]["facts"][0]
        self.assertEqual((fact["key"], fact["kind"], fact["value"]), ("materials_status", "completion", "missing"))
        self.assertIn("免疫证明还没拿到", missing["answer"])
        self.assertNotIn("还缺哪一项", missing["answer"])
        self.assertEqual(missing["meta"]["llm_calls"], 2)
        ready = await self.turn("补好了", missing["state"], scene="travel")
        self.assertEqual([item["value"] for item in ready["state"]["dialogue"]["facts"]], ["ready"])
        self.assertIn("自述", ready["answer"])
        self.assertIn("不代表", ready["answer"])
        self.assertNotIn("是否已经备齐", ready["answer"])
        self.assertEqual(ready["meta"]["llm_calls"], 2)

    async def test_known_missing_item_is_not_reasked_when_planner_omits_item_quote(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁"),
                               deltas=[dict(key="materials_status", kind="completion", value="missing", quote="还差免疫证明")]),
                          json.dumps(dict(step_ids=[], question="missing_item", next_action="check_materials")))
        result = await self.turn("高铁携犬，还差免疫证明", scene="travel")
        self.assertIn("还差免疫证明", result["answer"])
        self.assertNotIn("还缺哪一项", result["answer"])
        self.assertIsNone(result["state"]["dialogue"]["pending"])

    async def test_composer_cannot_use_old_quote_as_current_material_statement(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁")),
                          json.dumps(dict(step_ids=[], question="none", material_state=dict(status="missing", quote="昨天还差免疫证明")), ensure_ascii=False))
        result = await self.turn("高铁携犬要准备什么", scene="travel", conversation_context=[
            dict(role="user", text="昨天还差免疫证明"), dict(role="assistant", text="明白了")])
        self.assertEqual(result["state"]["dialogue"]["facts"], [])
        self.assertNotIn("已记下你补充", result["answer"])

    async def test_composer_ready_without_pending_or_known_missing_is_not_completion(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁")),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], question="none",
                                          material_state=dict(status="ready", quote="好了")), ensure_ascii=False))
        result = await self.turn("高铁，好了", scene="travel")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])
        self.assertNotIn("材料已准备好", result["answer"])

    async def test_composer_ready_does_not_reuse_missing_from_previous_scope(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁"),
                               deltas=[dict(key="materials_status", kind="completion", value="missing", quote="还缺免疫证明")]),
                          json.dumps(dict(step_ids=[], question="none")),
                          plan(act="switch", lane="travel", topic=dict(label="国航", changed=True, quote="改坐国航"),
                               query=dict(mode="air", service="guide_dog", operator="CA", scope="mainland_domestic", quote="改坐国航")),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], question="none",
                                          material_state=dict(status="ready", quote="好了")), ensure_ascii=False))
        first = await self.turn("高铁携犬，还缺免疫证明", scene="travel")
        result = await self.turn("改坐国航，好了", first["state"], scene="travel")
        self.assertEqual(result["state"]["dialogue"]["facts"], [])
        self.assertNotIn("材料已准备好", result["answer"])

    async def test_invalid_optional_composer_state_does_not_discard_registered_answer(self):
        source = "rail-12306-guide-dog-boarding:0"
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁")),
                          json.dumps(dict(step_ids=[source], material_state=dict(status="approved", quote="高铁"))))
        result = await self.turn("高铁携犬准备事项", scene="travel")
        self.assertIn("残疾人证", result["answer"])
        self.assertEqual(result["state"]["dialogue"]["facts"], [])

    async def test_composer_ready_can_bind_an_explicit_material_pending(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁")),
                          json.dumps(dict(step_ids=["rail-12306-guide-dog-boarding:0"], question="materials")),
                          plan(act="reply", lane="travel", deltas=[]),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], material_state=dict(status="ready", quote="准备好了")), ensure_ascii=False))
        first = await self.turn("高铁携犬准备事项", scene="travel")
        result = await self.turn("准备好了", first["state"], scene="travel")
        self.assertEqual([fact["value"] for fact in result["state"]["dialogue"]["facts"]], ["ready"])
        self.assertIn("不代表", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 2)

    async def test_composer_recovery_does_not_override_valid_current_missing(self):
        self.setup_engine(plan(lane="travel", query=dict(mode="rail", service="guide_dog", operator="CR", scope="mainland_domestic", quote="高铁"),
                               deltas=[dict(key="materials_status", kind="completion", value="missing", quote="还缺证明")]),
                          json.dumps(dict(acknowledgement="ready", step_ids=[], question="materials",
                                          material_state=dict(status="ready", quote="还缺证明")), ensure_ascii=False))
        result = await self.turn("高铁携犬，还缺证明", scene="travel")
        self.assertEqual([fact["value"] for fact in result["state"]["dialogue"]["facts"]], ["missing"])
        self.assertNotIn("材料已准备好", result["answer"])
        self.assertNotIn("是否已经备齐", result["answer"])
