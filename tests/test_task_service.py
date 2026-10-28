"""Offline behavioral tests; model responses are fixtures, never live AI results."""
import asyncio
import base64
import copy
import json
import unittest
from unittest.mock import patch

from task_service import TaskError, TaskService, TaskTurnRequest, compare_quantities, normalize_quantity


PNG = "data:image/png;base64," + base64.b64encode(
    b"\x89PNG\r\n\x1a\n" + b"test image bytes"
).decode()


def image(image_id="photo-1", suffix=""):
    return {"id": image_id, "data_url": PNG + suffix, "label": "产品照片"}


def reply(**updates):
    data = {"answer": "需要结合使用条件确认。", "domain": "aid", "goal": "选择辅具",
            "facts": [], "evidence": [], "missing": ["使用距离"],
            "next_steps": ["补充使用距离"], "warnings": [], "restrictions": []}
    data.update(updates)
    return json.dumps(data, ensure_ascii=False)


def fact(key, value, quote, unit="", origin="user", image_id="", subject="user"):
    return dict(key=key, value=value, quote=quote, unit=unit, origin=origin, image_id=image_id, subject=subject)


class Completion:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.messages = []

    async def __call__(self, messages):
        self.messages.append(messages)
        result = self.responses.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


class TaskServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.sources = [
            dict(id="mag", title="放大器说明", url="https://example.org/mag", domain="aid",
                 category="magnifier", provider="Zoomax", region="中国大陆", model="Snow 12",
                 location="说明书第 2 页", verified_on="2026-10-28", effective_on="",
                 text="设备可放大图像。不能在行走时操作。"),
            dict(id="cane", title="盲杖说明", url="https://example.org/cane", domain="aid",
                 category="cane", provider="Ambutech", region="中国大陆", model="Folding Guide Cane",
                 location="说明页", verified_on="2026-10-28", effective_on="", text="盲杖不能承重。"),
            dict(id="rail", title="铁路说明", url="https://example.org/rail", domain="travel",
                 category="rail", provider="中国铁路12306", region="中国大陆", model="",
                 location="常见问题", verified_on="2026-10-28", effective_on="", text="旅客应提前联系车站。"),
            dict(id="air", title="国航说明", url="https://example.org/air", domain="travel",
                 category="air", provider="中国国际航空", region="中国大陆", model="",
                 location="特殊旅客", verified_on="2026-10-28", effective_on="", text="请提前联系国航确认。"),
        ]

    def service(self, *responses, **options):
        self.model = Completion(*responses)
        with patch("task_service.Path.read_text", return_value=json.dumps(self.sources, ensure_ascii=False)):
            return TaskService(complete=self.model, **options)

    async def test_real_image_is_sent_as_multimodal_input(self):
        service = self.service(reply(facts=[fact("product_model", "Snow 12", "Snow 12",
                                                  origin="image", image_id="photo-1")]))
        result = await service.process_turn({"text": "看看这台放大器", "images": [image()]})
        parts = self.model.messages[0][-1]["content"]
        self.assertTrue(any(p.get("image_url", {}).get("url") == PNG for p in parts))
        self.assertEqual(result["state"]["facts"][0]["origin"], "image")
        self.assertIn("模型观察", result["answer"])

    async def test_no_image_never_claims_visual_observation(self):
        service = self.service(reply(answer="照片里是 Snow 12", facts=[
            fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="fake")]))
        with self.assertRaises(TaskError) as caught:
            await service.process_turn({"text": "看看这台放大器"})
        self.assertEqual(caught.exception.status_code, 502)

    async def test_missing_photo_has_honest_general_help(self):
        service = self.service(reply(answer="先确认阅读距离。"))
        result = await service.process_turn({"text": "看看这个放大器的实物"})
        self.assertIn("未提供照片", result["answer"])
        self.assertIn("照片", "".join(result["missing"]))

    async def test_catalogue_filters_aid_type_before_prompt(self):
        service = self.service(reply())
        await service.process_turn({"text": "看看放大器"})
        prompt = json.dumps(self.model.messages[0], ensure_ascii=False)
        self.assertIn("设备可放大图像", prompt)
        self.assertNotIn("盲杖不能承重", prompt)

    async def test_other_airline_source_is_not_a_rule_for_this_provider(self):
        service = self.service(reply(domain="travel", evidence=[dict(source_id="air", quote="请提前联系国航确认。")]))
        result = await service.process_turn({"text": "我要坐南航飞机，能带吗"})
        self.assertEqual(result["evidence"], [])
        self.assertNotIn("请提前联系国航确认", json.dumps(self.model.messages[0], ensure_ascii=False))
        self.assertTrue(result["warnings"])

    async def test_verified_quote_uses_server_metadata(self):
        service = self.service(reply(evidence=[dict(source_id="mag", quote="不能在行走时操作。")]))
        result = await service.process_turn({"text": "这个放大器怎么用"})
        self.assertEqual(result["evidence"][0]["url"], "https://example.org/mag")
        self.assertEqual(result["evidence"][0]["location"], "说明书第 2 页")

    async def test_hallucinated_id_and_quote_are_dropped(self):
        service = self.service(reply(evidence=[dict(source_id="invented", quote="完全安全"),
                                               dict(source_id="mag", quote="适合所有人")]))
        result = await service.process_turn({"text": "帮我看放大器"})
        self.assertEqual(result["evidence"], [])
        self.assertIn("未通过核验", "".join(result["warnings"]))

    async def test_domain_change_preserves_conditions_and_requires_aid_consent(self):
        service = self.service(
            reply(facts=[fact("condition", "低视力", "我低视力"),
                         fact("product_model", "Snow 12", "Snow 12")]),
            reply(domain="travel", goal="乘机"),
            reply(domain="travel", goal="乘机"),
        )
        first = await service.process_turn({"text": "我低视力，放大器是 Snow 12"})
        second = await service.process_turn({"state": first["state"], "text": "我要坐国航飞机"})
        self.assertGreater(second["state"]["revision"], first["state"]["revision"])
        self.assertEqual(len(second["state"]["history"]), 4)
        self.assertTrue(any(f["key"] == "condition" for f in second["state"]["facts"]))
        prompt = json.dumps(self.model.messages[1], ensure_ascii=False)
        self.assertIn("低视力", prompt)
        self.assertNotIn("Snow 12", prompt)
        await service.process_turn({"state": second["state"], "text": "按之前辅具继续", "reuse_aid": True})
        self.assertIn("Snow 12", json.dumps(self.model.messages[2], ensure_ascii=False))

    async def test_condition_change_invalidates_old_result_and_normalizes_units(self):
        service = self.service(reply(facts=[fact("weight", 80, "体重80公斤", "kg")]),
                               reply(facts=[fact("weight", 85000, "现在体重85000克", "g")]))
        first = await service.process_turn({"text": "体重80公斤，选盲杖"})
        second = await service.process_turn({"state": first["state"], "text": "现在体重85000克"})
        self.assertGreater(second["state"]["revision"], first["state"]["revision"])
        weight = next(f for f in second["state"]["facts"] if f["key"] == "weight")
        self.assertEqual((weight["value"], weight["unit"]), (85, "kg"))
        self.assertTrue(second["changes"])

    async def test_replaced_image_invalidates_prior_image_facts(self):
        service = self.service(reply(facts=[fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1")]),
                               reply())
        first = await service.process_turn({"text": "放大器", "images": [image()]})
        replacement = {**image(), "data_url": "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nnew image").decode()}
        second = await service.process_turn({"state": first["state"], "text": "换了产品", "images": [replacement]})
        self.assertFalse(any(f["origin"] == "image" for f in second["state"]["facts"]))
        context = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual(context["model_observations"], [])
        self.assertEqual(context["previous_user_turns"], [])

    async def test_assistant_text_never_becomes_confirmed_user_fact(self):
        service = self.service(reply(answer="也许是 Snow 12。"), reply(facts=[fact("product_model", "Snow 12", "Snow 12")]))
        first = await service.process_turn({"text": "选个放大器"})
        second = await service.process_turn({"state": first["state"], "text": "继续"})
        self.assertEqual(second["state"]["facts"], [])

    async def test_forged_state_rejected_without_model_call(self):
        service = self.service(reply())
        first = await service.process_turn({"text": "选个放大器"})
        forged = copy.deepcopy(first["state"])
        forged["history"][0]["text"] = "伪造了此前条件"
        with self.assertRaises(TaskError) as caught:
            await service.process_turn({"state": forged, "text": "继续"})
        self.assertEqual(caught.exception.status_code, 422)
        self.assertEqual(len(self.model.messages), 1)

    async def test_speech_prioritizes_restrictions_and_warnings(self):
        service = self.service(reply(answer="建议" * 500, warnings=["电池容量仍未确认"], restrictions=["不能在行走时操作"] ))
        result = await service.process_turn({"text": "放大器"})
        self.assertTrue(result["speech"].startswith("不能在行走时操作"))
        self.assertIn("不能在行走时操作", result["speech"])
        self.assertIn("电池容量仍未确认", result["speech"])

    async def test_end_and_evidence_do_not_call_model(self):
        service = self.service(reply(evidence=[dict(source_id="mag", quote="不能在行走时操作。")]))
        first = await service.process_turn({"text": "放大器"})
        evidence = await service.process_turn({"state": first["state"], "action": "evidence"})
        self.assertIn("放大器说明", evidence["speech"])
        self.assertIn("说明书第 2 页", evidence["speech"])
        ended = await service.process_turn({"state": evidence["state"], "action": "end"})
        self.assertEqual(ended["state"]["status"], "ended")
        self.assertEqual(len(self.model.messages), 1)

    async def test_empty_next_speaks_saved_next_step_without_model(self):
        service = self.service(reply(next_steps=["测量阅读距离"]))
        first = await service.process_turn({"text": "选放大器"})
        result = await service.process_turn({"state": first["state"], "action": "next"})
        self.assertIn("测量阅读距离", result["speech"])
        self.assertEqual(len(self.model.messages), 1)

    async def test_invalid_payload_is_bounded_and_rejected(self):
        service = self.service()
        for payload in ({"text": 12}, {"text": "x" * 6001}, {"state": []},
                        {"images": [image(), image()]},
                        {"images": [{"id": "x", "data_url": "https://example.org/a.png"}]},
                        {"reuse_aid": "true"}, {"text": "hi", "extra": "bad"}):
            with self.subTest(payload=str(payload)[:50]), self.assertRaises(TaskError) as caught:
                await service.process_turn(payload)
            self.assertIn(caught.exception.status_code, (400, 413, 422))
        self.assertEqual(self.model.messages, [])

    async def test_empty_turn_requires_input(self):
        service = self.service()
        with self.assertRaises(TaskError):
            await service.process_turn({})

    async def test_invalid_model_shapes_fail_closed_without_key_leak(self):
        for response in ("not json sk-private", "[]", reply(facts="invalid"), reply(domain="unknown"), reply(answer=42)):
            service = self.service(response)
            with self.subTest(response=response[:50]), self.assertRaises(TaskError) as caught:
                await service.process_turn({"text": "放大器"})
            self.assertEqual(caught.exception.status_code, 502)
            self.assertNotIn("sk-private", caught.exception.detail)

    async def test_timeout_and_provider_errors_sanitized(self):
        for exception, status in ((TimeoutError("sk-private"), 504), (RuntimeError("sk-private"), 502)):
            service = self.service(exception)
            with self.assertRaises(TaskError) as caught:
                await service.process_turn({"text": "放大器"})
            self.assertEqual(caught.exception.status_code, status)
            self.assertNotIn("sk-private", caught.exception.detail)

    async def test_mismatched_unit_and_invented_numeric_fact_are_not_confirmed(self):
        service = self.service(reply(facts=[fact("weight", 180, "我身高180厘米", "cm"),
                                                  fact("weight", 800, "我体重80公斤", "kg")]))
        result = await service.process_turn({"text": "我身高180厘米，我体重80公斤，选盲杖"})
        self.assertEqual(result["state"]["facts"], [])
        self.assertTrue(result["warnings"])

    def test_quantity_normalization_checks_dimensions(self):
        self.assertEqual(normalize_quantity(850, "mm", "length"), {"value": 85, "unit": "cm"})
        self.assertEqual(normalize_quantity(85000, "g", "weight"), {"value": 85, "unit": "kg"})
        with self.assertRaises(ValueError):
            normalize_quantity(85, "cm", "weight")
        with self.assertRaises(ValueError):
            normalize_quantity(float("nan"), "kg", "weight")

    async def test_bad_citation_cannot_leave_unsupported_recommendation_in_answer(self):
        service = self.service(reply(answer="保证可以直接登机 https://fake.example/rules", domain="travel",
                                     evidence=[dict(source_id="invented", quote="无需申请")]))
        result = await service.process_turn({"text": "国航飞机能带放大器吗"})
        self.assertNotIn("保证可以直接登机", result["answer"])
        self.assertNotIn("fake.example", result["answer"])

    async def test_invented_url_without_evidence_fails_closed(self):
        service = self.service(reply(answer="官方规则 https://fake.example/rules"))
        result = await service.process_turn({"text": "放大器"})
        self.assertNotIn("fake.example", result["answer"])

    async def test_image_claim_without_photo_is_rejected(self):
        service = self.service(reply(answer="照片里显示 Snow 12。"))
        with self.assertRaises(TaskError) as caught:
            await service.process_turn({"text": "放大器"})
        self.assertEqual(caught.exception.status_code, 502)

    async def test_travel_region_not_covered_excludes_mainland_rail_rules(self):
        service = self.service(reply(domain="travel"))
        await service.process_turn({"text": "去日本坐火车，需要什么手续"})
        prompt = json.loads(self.model.messages[0][-1]["content"][0]["text"])
        self.assertEqual(prompt["sources"], [])

    async def test_timeout_deadline_is_enforced(self):
        async def slow_complete(messages):
            await asyncio.sleep(1)
            return reply()
        service = self.service(timeout=.01)
        service.complete = slow_complete
        with self.assertRaises(TaskError) as caught:
            await service.process_turn({"text": "放大器"})
        self.assertEqual(caught.exception.status_code, 504)

    async def test_confirmation_change_is_absent_from_previous_prompt_result(self):
        service = self.service(reply(answer="旧条件80公斤，适合。", facts=[fact("weight", 80, "体重80公斤", "kg")]),
                               reply(facts=[fact("weight", 85, "改为85公斤", "kg")]))
        first = await service.process_turn({"text": "选盲杖，体重80公斤"})
        second = await service.process_turn({"state": first["state"], "text": "体重改为85公斤"})
        self.assertNotIn("旧条件80公斤，适合", json.dumps(self.model.messages[1], ensure_ascii=False))
        self.assertEqual(second["evidence"], [])

    async def test_image_only_task_can_be_classified_by_actual_model(self):
        service = self.service(reply(domain="aid", facts=[fact("aid_type", "放大器", "放大器", origin="image", image_id="photo-1")]))
        result = await service.process_turn({"images": [image()]})
        self.assertEqual(result["state"]["domain"], "aid")

    async def test_new_aid_category_does_not_reuse_old_product_measurements(self):
        service = self.service(reply(facts=[fact("product_model", "Snow 12", "Snow 12")]), reply())
        first = await service.process_turn({"text": "放大器 Snow 12"})
        second = await service.process_turn({"state": first["state"], "text": "我想看盲杖"})
        self.assertFalse(any(f["key"] == "product_model" for f in second["state"]["facts"]))
        context = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual(context["confirmed_user_facts"], [])

    async def test_full_air_china_name_is_not_misread_as_international_route(self):
        service = self.service(reply(domain="travel"))
        await service.process_turn({"text": "中国国际航空能带盲杖吗"})
        context = json.loads(self.model.messages[0][-1]["content"][0]["text"])
        self.assertEqual([s["id"] for s in context["sources"]], ["air"])

    async def test_provider_change_uses_last_named_provider(self):
        service = self.service(reply(domain="travel"))
        await service.process_turn({"text": "原本坐国航，改坐东航飞机"})
        context = json.loads(self.model.messages[0][-1]["content"][0]["text"])
        self.assertEqual(context["provider"], "中国东方航空")
        self.assertEqual(context["sources"], [])

    async def test_upstream_task_error_does_not_leak_details(self):
        service = self.service(TaskError(503, "Bearer sk-private"))
        with self.assertRaises(TaskError) as caught:
            await service.process_turn({"text": "放大器"})
        self.assertEqual(caught.exception.status_code, 503)
        self.assertNotIn("sk-private", caught.exception.detail)

    async def test_long_safety_and_evidence_speech_are_lossless(self):
        service = self.service(reply(warnings=["甲" * 180, "乙" * 180]))
        result = await service.process_turn({"text": "放大器"})
        self.assertIn("甲" * 180, result["speech"])
        self.assertIn("乙" * 180, result["speech"])

    async def test_long_history_is_bounded_and_round_trips(self):
        service = self.service(*(reply() for _ in range(18)))
        state = None
        for _ in range(18):
            result = await service.process_turn({"state": state, "text": "选个放大器。" + "条件" * 2500})
            state = result["state"]
        self.assertLessEqual(len(state["history"]), 24)
        self.assertLess(len(json.dumps(state, ensure_ascii=False).encode()), 96_000)

    async def test_condition_change_for_evidence_action_does_not_replay_old_rules(self):
        service = self.service(reply(evidence=[dict(source_id="mag", quote="不能在行走时操作。")]),
                               reply(domain="travel"))
        first = await service.process_turn({"text": "放大器"})
        result = await service.process_turn({"state": first["state"], "action": "evidence", "text": "我要改坐南航飞机"})
        self.assertEqual(result["evidence"], [])
        self.assertEqual(result["meta"]["llm_calls"], 1)

    def test_comparison_normalizes_units_and_refuses_different_dimensions(self):
        result = compare_quantities(850, "mm", 90, "cm", "length")
        self.assertEqual(result["relation"], "<")
        self.assertEqual(result["difference"], {"value": 5, "unit": "cm"})
        with self.assertRaises(ValueError):
            compare_quantities(85, "kg", 90, "cm", "weight")

    async def test_two_product_facts_are_preserved_and_compared_by_server(self):
        service = self.service(reply(facts=[
            fact("weight", 1200, "A重1200克", "g", subject="A"),
            fact("weight", 1, "B重1公斤", "kg", subject="B")]), reply())
        first = await service.process_turn({"text": "比较两根盲杖，A重1200克，B重1公斤"})
        self.assertEqual(len(first["state"]["facts"]), 2)
        self.assertEqual(first["comparisons"][0]["relation"], ">")
        self.assertEqual(first["comparisons"][0]["difference"], {"value": .2, "unit": "kg"})
        self.assertIn("程序计算", first["answer"])
        await service.process_turn({"state": first["state"], "text": "继续比较"})
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertTrue(prompt["comparisons"])

    async def test_product_swap_clears_product_weight_but_keeps_user_weight(self):
        service = self.service(reply(facts=[fact("weight", 80, "体重80公斤", "kg"),
                                           fact("weight", 1.2, "A重1.2公斤", "kg", subject="A")]), reply())
        first = await service.process_turn({"text": "选盲杖，体重80公斤，A重1.2公斤"})
        second = await service.process_turn({"state": first["state"], "text": "换了产品"})
        self.assertEqual([(f["subject"], f["value"]) for f in second["state"]["facts"]], [("user", 80)])

    async def test_textual_official_model_query_does_not_require_a_photo(self):
        service = self.service(reply(missing=[]))
        result = await service.process_turn({"text": "Snow 12放大器的官方放大倍数是什么"})
        self.assertNotIn("照片", "".join(result["missing"]))
        self.assertNotIn("仅为通用指导", result["answer"])

    async def test_transport_change_does_not_carry_over_rail_provider(self):
        service = self.service(reply(domain="travel"), reply(domain="travel"))
        first = await service.process_turn({"text": "坐高铁怎么出行"})
        second = await service.process_turn({"state": first["state"], "text": "改坐飞机"})
        self.assertEqual(second["state"]["provider"], "")
        self.assertIn("运营方", "".join(second["missing"]))

    async def test_travel_does_not_speak_product_comparisons_without_consent(self):
        service = self.service(reply(facts=[fact("weight", 1200, "A重1200克", "g", subject="A"),
                                           fact("weight", 1, "B重1公斤", "kg", subject="B")]),
                               reply(domain="travel"))
        first = await service.process_turn({"text": "比较两根盲杖，A重1200克，B重1公斤"})
        second = await service.process_turn({"state": first["state"], "text": "我要坐飞机"})
        self.assertEqual(second["comparisons"], [])
        self.assertNotIn("程序计算", second["speech"])

    async def test_model_cannot_invent_product_subjects_for_numeric_comparison(self):
        service = self.service(reply(facts=[fact("weight", 1200, "这个重1200克", "g", subject="imaginary A")]))
        result = await service.process_turn({"text": "盲杖，这个重1200克"})
        self.assertEqual(result["state"]["facts"], [])

    async def test_switching_explicit_model_clears_previous_model_dimensions(self):
        self.sources.append({**self.sources[0], "id": "mag2", "model": "Luna 6"})
        service = self.service(reply(facts=[fact("product_model", "Snow 12", "Snow 12"),
                                           fact("width", 20, "宽20厘米", "cm", subject="Snow 12")]), reply())
        first = await service.process_turn({"text": "Snow 12放大器，宽20厘米"})
        second = await service.process_turn({"state": first["state"], "text": "现在看Luna 6放大器"})
        self.assertFalse(any(f["key"] in ("product_model", "width") for f in second["state"]["facts"]))


if __name__ == "__main__":
    unittest.main()
