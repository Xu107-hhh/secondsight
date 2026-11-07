"""Offline behavioral tests; model responses are fixtures, never live AI results."""
import asyncio
import base64
import copy
import io
import json
import unittest
from unittest.mock import patch

from PIL import Image

from task_service import TaskError, TaskService, TaskTurnRequest, compare_quantities, normalize_quantity


PNG = "data:image/png;base64," + base64.b64encode(
    b"\x89PNG\r\n\x1a\n" + b"test image bytes"
).decode()


def image(image_id="photo-1", suffix=""):
    return {"id": image_id, "data_url": PNG + suffix, "label": "产品照片"}


def sku_photo(image_id="photo-1"):
    full = Image.new("RGB", (800, 1200), "white")
    full.paste("black", (0, 0, 800, 700))
    data = io.BytesIO()
    full.save(data, format="PNG")
    return dict(id=image_id, data_url="data:image/png;base64," + base64.b64encode(data.getvalue()).decode(), label="商品页")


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
    async def test_aid_comparisons_with_transport_context_keep_original_aid_flow(self):
        for text, category in (("走路时用哪种盲杖比较合适？", "cane"),
                               ("坐公交时哪款助视器更适合我？", "magnifier"),
                               ("步行时想比较两根手杖的重量", "cane")):
            with self.subTest(text=text):
                service = self.service(reply())
                result = await service.process_turn({"text": text})
                self.assertEqual(result["state"]["domain"], "aid")
                self.assertEqual(result["state"]["category"], category)
                self.assertNotIn("travel_info", result)
                self.assertEqual(result["meta"]["llm_calls"], 1)
                self.assertEqual(len(self.model.messages), 1)

    async def test_source_id_only_reference_uses_selected_registry_text(self):
        service = self.service(reply(evidence=[dict(source_id="mag")]))
        result = await service.process_turn({"text": "Snow 12放大器的参数"})
        self.assertEqual(result["evidence"][0]["quote"], self.sources[0]["text"])

    async def test_source_id_only_cannot_escape_current_selection(self):
        service = self.service(reply(evidence=[dict(source_id="air")]))
        result = await service.process_turn({"text": "Snow 12放大器的参数"})
        self.assertEqual(result["evidence"], [])

    async def test_nonempty_abbreviated_quote_is_still_rejected(self):
        service = self.service(reply(evidence=[dict(source_id="mag", quote="设备可放大...不能在行走时操作。")]))
        result = await service.process_turn({"text": "Snow 12放大器的参数"})
        self.assertEqual(result["evidence"], [])

    async def test_manual_facts_without_image_binding_are_not_user_observations(self):
        service = self.service(reply(facts=[fact("weight", 1050, "", "克", origin="image", subject="Snow 12"),
                                           fact("weight", 1050, "机身1050克", "克", origin="user")],
                                     evidence=[dict(source_id="mag")]))
        result = await service.process_turn({"text": "Snow 12放大器的重量"})
        self.assertEqual(result["state"]["facts"], [])
        self.assertEqual(result["evidence"][0]["source_id"], "mag")

    async def test_fabricated_nonempty_image_binding_still_fails(self):
        service = self.service(reply(facts=[fact("weight", 1050, "", "克", origin="image", image_id="invented")]))
        with self.assertRaises(TaskError) as caught:
            await service.process_turn({"text": "Snow 12放大器的重量"})
        self.assertEqual(caught.exception.status_code, 502)

    async def test_snow_reading_rule_accepts_reworded_registered_manual(self):
        source = {**self.sources[0], "id": "aid-zoomax-snow12-ocr-version",
                  "text": "Snow 12 有含OCR和文字转语音与不含该功能的版本；升级请联系经销商。"}
        self.sources.append(source)
        service = self.service(reply())
        result = await service.process_turn({"text": "想买Snow 12放大器，能朗读吗"})
        self.assertEqual([e["source_id"] for e in result["evidence"]], [source["id"]])

    async def test_newly_pictured_snow_reading_need_rechecks_manual_and_keeps_parameters(self):
        model = Completion(reply(
            answer="Snow 12的屏幕为12英寸触摸屏，机身重量约1050克（不含支架），标称续航约2.5至3小时。关于您想听朗读的需求，说明书未提及OCR或语音功能，无法确认该型号是否支持朗读，建议向卖家核实。",
            facts=[fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12"),
                   fact("weight", 1050, "机身重量约1050克", "g", origin="image", image_id="photo-1", subject="Snow 12")],
            missing=["是否支持OCR及语音朗读功能"], next_steps=["询问卖家是否具备OCR"] ))
        service = TaskService(model)
        result = await service.process_turn({"text": "我主要在家看纸质书，偶尔带出门，读累了想听朗读。先记下这款的型号、屏幕、机身重量和标称续航，告诉我还有什么关键点不能确定。", "images": [image()]})
        prompt = json.loads(model.messages[0][-1]["content"][0]["text"])
        self.assertEqual(prompt["sources"], [])
        self.assertEqual(result["meta"]["llm_calls"], 1)
        for parameter in ("Snow 12", "12英寸", "约1050克", "约2.5至3小时"):
            self.assertIn(parameter, result["answer"])
        self.assertIn("该系列有朗读和无朗读版本", result["answer"])
        self.assertIn("激活状态仍需确认", result["answer"])
        self.assertNotIn("说明书未提及OCR", result["answer"])
        self.assertNotIn("是否支持OCR及语音朗读功能", result["missing"])
        self.assertEqual([e["source_id"] for e in result["evidence"]], ["aid-zoomax-snow12-ocr-version"])

    async def test_reading_parameters_aloud_is_not_a_product_reading_feature_request(self):
        answer = "Snow 12，屏幕12英寸，机身约1050克，标称续航约2.5至3小时。"
        service = TaskService(Completion(reply(answer=answer)))
        result = await service.process_turn({"text": "请朗读这台Snow 12的型号、屏幕、机身重量和续航", "images": [image()]})
        self.assertEqual(result["answer"], answer)
        self.assertNotIn("aid-zoomax-snow12-ocr-version", [e["source_id"] for e in result["evidence"]])

    async def test_snow_reading_need_does_not_invent_support_after_manual_withdrawal(self):
        service = TaskService(Completion(reply(answer="机身约1050克，朗读功能未确认。",
            facts=[fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12")], missing=[])))
        service.sources.pop("aid-zoomax-snow12-ocr-version")
        result = await service.process_turn({"text": "读累了想听朗读，先看机身重量和关键缺项", "images": [image()]})
        self.assertNotIn("该系列有朗读", result["answer"])
        self.assertEqual(result["evidence"], [])

    async def test_luna_reading_need_does_not_borrow_snow_version_evidence(self):
        service = TaskService(Completion(reply(answer="Luna 6机身约228克，尚不能确认文字朗读功能。",
            facts=[fact("product_model", "Luna 6", "Luna 6", origin="image", image_id="photo-1", subject="Luna 6")], missing=[])))
        result = await service.process_turn({"text": "读累了想听朗读，先看机身重量和关键缺项", "images": [image()]})
        self.assertNotIn("该系列有朗读", result["answer"])
        self.assertNotIn("aid-zoomax-snow12-ocr-version", [e["source_id"] for e in result["evidence"]])

    async def test_reading_need_preserves_parameters_before_same_clause_ocr_caveat(self):
        service = TaskService(Completion(reply(
            answer="Snow 12屏幕为12英寸、机身约1050克、标称续航约2.5至3小时但该型号是否支持OCR朗读尚未确认。",
            facts=[fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12")], missing=[])))
        result = await service.process_turn({"text": "读累了想听朗读，先看型号、屏幕、机身重量和续航", "images": [image()]})
        for parameter in ("12英寸", "约1050克", "约2.5至3小时"):
            self.assertIn(parameter, result["answer"])
        self.assertNotIn("是否支持OCR朗读尚未确认", result["answer"])

    async def test_registered_image_model_corrects_general_label_before_reading_guidance(self):
        service = TaskService(Completion(reply(domain="general",
            answer="Snow 12屏幕12英寸，机身约1050克，标称续航约2.5至3小时。图中未确认是否具备OCR朗读功能。",
            facts=[fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12"),
                   fact("screen_size", "12英寸", "12英寸", origin="image", image_id="photo-1", subject="Snow 12"),
                   fact("battery_life", "约2.5至3小时", "约2.5至3小时", origin="image", image_id="photo-1", subject="Snow 12")], missing=["是否支持OCR及语音朗读功能"])))
        result = await service.process_turn({"text": "我主要在家看纸质书，偶尔带出门，读累了想听朗读。先记下这款的型号、屏幕、机身重量和标称续航，告诉我还有什么关键点不能确定。", "images": [image()]})
        self.assertEqual(result["state"]["domain"], "aid")
        self.assertEqual(result["state"]["category"], "magnifier")
        self.assertTrue(all(item["domain"] == "aid" for item in result["state"]["facts"]))
        self.assertTrue(all(item["domain"] == "aid" for item in result["state"]["image_origins"]))
        self.assertIn("该系列有朗读和无朗读版本", result["answer"])
        self.assertIn("约1050克", result["answer"])
        self.assertEqual([entry["source_id"] for entry in result["evidence"]], ["aid-zoomax-snow12-ocr-version"])

    async def test_unknown_or_multiple_image_models_do_not_force_one_registered_aid(self):
        for models in (("Unknown 12",), ("Snow 12", "Luna 6")):
            with self.subTest(models=models):
                service = TaskService(Completion(reply(domain="general", answer="需要核对具体型号和功能。", facts=[
                    fact("product_model", model, model, origin="image", image_id="photo-1", subject=model) for model in models])))
                result = await service.process_turn({"text": "读累了想听朗读，看看图片中的款式", "images": [image()]})
                self.assertEqual(result["state"]["domain"], "general")
                self.assertNotIn("aid-zoomax-snow12-ocr-version", [entry["source_id"] for entry in result["evidence"]])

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

    async def test_rail_appointment_channels_use_latest_remaining_time_and_official_evidence(self):
        complete = Completion()
        service = TaskService(complete=complete)
        state = None
        for text, expected in (
            ("我有高铁票，还有 24 小时发车，怎么申请进站引导？", "现在可通过铁路12306线上申请"),
            ("改成只剩4小时", "现在到实际乘车站现场提出申请"),
            ("还有6小时05分钟", "现在可通过铁路12306线上申请"),
            ("还有六小时", "现在可通过铁路12306线上申请"),
            ("还剩5小时55分钟", "现在到实际乘车站现场提出申请"),
            ("恰好还剩60分钟", "现在已到现场办理截止点"),
            ("只剩59分钟", "常规申请时限已过"),
            ("只剩半个小时", "常规申请时限已过"),
        ):
            with self.subTest(text=text):
                result = await service.process_turn({"state": state, "text": text})
                self.assertTrue(result["answer"].startswith(expected), result["answer"])
                self.assertIn("铁路核验", result["answer"])
                self.assertEqual(result["evidence"][0]["source_id"], "rail-12306-appointment-time")
                self.assertEqual(result["meta"]["llm_calls"], 0)
                state = result["state"]
        self.assertEqual(complete.messages, [])
        replay = await service.process_turn({"state": state, "action": "evidence"})
        self.assertEqual(replay["evidence"], result["evidence"])

    async def test_rail_appointment_requests_precise_remaining_time_instead_of_reusing_old_channel(self):
        service = TaskService(complete=Completion())
        first = await service.process_turn({"text": "高铁进站引导怎么申请？"})
        self.assertNotIn("请告诉我", first["answer"])
        self.assertEqual(first["missing"], [])
        self.assertIn("6小时", first["answer"])
        self.assertIn("有效车票", ''.join(first["next_steps"]))
        self.assertNotIn("接下来：", first["speech"])
        timed = await service.process_turn({"state": first["state"], "text": "4小时"})
        self.assertTrue(timed["answer"].startswith("现在到实际乘车站现场提出申请"))
        ambiguous = await service.process_turn({"state": timed["state"], "text": "大约6小时，还是4小时"})
        self.assertIn("还剩几小时几分钟", ambiguous["answer"])
        self.assertNotIn("现在到", ambiguous["answer"])
        arrival = await service.process_turn({"state": timed["state"], "text": "还有4小时到站"})
        self.assertIn("还剩几小时几分钟", arrival["answer"])
        question = await service.process_turn({"state": timed["state"], "text": "还有6小时吗？"})
        self.assertIn("还剩几小时几分钟", question["answer"])
        correction = await service.process_turn({"state": timed["state"], "text": "还有6小时-5分钟"})
        self.assertIn("还剩几小时几分钟", correction["answer"])
        revised = await service.process_turn({"state": timed["state"], "text": "更正为6小时05分钟"})
        self.assertTrue(revised["answer"].startswith("现在可通过铁路12306线上申请"))
        missing = await service.process_turn({"state": revised["state"], "text": "改签了，发车时间还没确认"})
        self.assertIn("还剩几小时几分钟", missing["answer"])
        self.assertEqual(missing["meta"]["llm_calls"], 0)

    async def test_rail_appointment_does_not_keep_channel_when_official_timing_is_withdrawn(self):
        service = TaskService(complete=Completion())
        service.sources["rail-12306-appointment-time"]["text"] = "时限请以车站通知为准。"
        result = await service.process_turn({"text": "高铁还有24小时，怎么预约进站引导？"})
        self.assertIn("核实当前预约时限", result["answer"])
        self.assertEqual(result["evidence"], [])

    async def test_rail_appointment_never_reuses_rules_for_new_air_or_international_route(self):
        for replacement in ("不坐高铁了，改坐国航飞机，剩4小时怎么申请引导？", "改在日本坐火车，还有4小时怎么申请进站引导？"):
            with self.subTest(replacement=replacement):
                complete = Completion(reply(domain="travel"))
                service = TaskService(complete=complete)
                first = await service.process_turn({"text": "还有24小时，高铁怎么申请进站引导？"})
                result = await service.process_turn({"state": first["state"], "text": replacement})
                self.assertEqual(len(complete.messages), 1)
                self.assertFalse(any(e["source_id"].startswith("rail-12306") for e in result["evidence"]))
                self.assertNotIn("现在到实际乘车站", result["answer"])

    async def test_snow12_purchase_keeps_series_sku_and_activation_evidence_separate(self):
        complete = Completion(
            reply(answer="支持OCR，所以这台买来一定能朗读。"),
            reply(answer="商品页面已经证明实际机器激活。", facts=[
                fact("sale_configuration", "OCR版", "已选商品选项：Snow 12 OCR版",
                     origin="image", image_id="photo-2", subject="Snow 12")]),
            reply(answer="Luna 6机身重228克。", evidence=[
                dict(source_id="aid-zoomax-luna6")]),
        )
        service = TaskService(complete=complete)
        first = await service.process_turn({"text": "这台 Snow 12 买来就能朗读吗？", "images": [image()]})
        self.assertIn("不能确认", first["answer"])
        self.assertIn("系列", first["answer"])
        self.assertIn("经销商", first["answer"])
        self.assertIn("Snow 12", first["next_steps"][0])
        self.assertIn("卖家", first["next_steps"][0])
        self.assertNotIn("一定能", first["answer"])
        self.assertLessEqual(len(first["answer"]), 180)
        self.assertLessEqual(len(first["speech"]), 180)
        self.assertEqual(first["evidence"][0]["source_id"], "aid-zoomax-snow12-ocr-version")
        second = await service.process_turn({"state": first["state"], "text": "我补一张卖家的商品选项图。",
                                             "images": [image(), image("photo-2")]})
        self.assertIn("OCR版", second["answer"])
        self.assertIn("激活状态仍需确认", second["answer"])
        self.assertNotIn("已经证明", second["answer"])
        third = await service.process_turn({"state": second["state"], "text": "换成 Luna 6，机身多重？"})
        self.assertIn("228克", third["answer"])
        self.assertNotIn("Snow 12", third["answer"])
        self.assertEqual([item["source_id"] for item in third["evidence"]], ["aid-zoomax-luna6"])
        self.assertFalse(any(f["key"] == "sale_configuration" for f in third["state"]["facts"]))

    async def test_snow12_listed_option_and_question_about_activation_are_not_confirmed(self):
        complete = Completion(reply(answer="商品已经激活。", facts=[
            fact("sale_configuration", "OCR版", "商品选项：Snow 12 OCR版", origin="image",
                 image_id="photo-1", subject="Snow 12"),
            fact("reading_activation", "已激活", "卖家说 Snow 12 需确认是否已激活朗读",
                 subject="Snow 12"),
        ]))
        service = TaskService(complete=complete)
        result = await service.process_turn({"text": "这台 Snow 12 到手能朗读吗？卖家说 Snow 12 需确认是否已激活朗读。",
                                             "images": [image()]})
        self.assertIn("不能确认", result["answer"])
        self.assertIn("激活状态仍需确认", result["answer"])
        self.assertFalse(any(f["key"] in ("sale_configuration", "reading_activation") for f in result["state"]["facts"]))

    async def test_snow12_merchant_supplement_keeps_verified_manual_when_model_quote_is_invalid(self):
        service = TaskService(complete=Completion(reply(), reply(evidence=[
            dict(source_id="aid-zoomax-snow12-ocr-version", quote="模型改写了原文")
        ])))
        first = await service.process_turn({"text": "我考虑买Snow 12，到手能朗读吗？", "images": [image()]})
        second = await service.process_turn({"state": first["state"], "text":
            "商家又发来这一页说明。请结合它看看，现在能确认我准备买的这一台吗，还缺什么信息？",
            "images": [image(), image("photo-2")]})
        self.assertNotIn("引用未通过核验", second["answer"])
        self.assertIn("不能确认", second["answer"])
        self.assertEqual([e["source_id"] for e in second["evidence"]], ["aid-zoomax-snow12-ocr-version"])
        self.assertIn("不含OCR", second["evidence"][0]["quote"])

    async def test_snow12_explicit_user_configuration_update_resolves_known_version_without_model_extraction(self):
        service = TaskService(complete=Completion(reply(), reply()))
        first = await service.process_turn({"text": "我考虑买Snow 12，到手能朗读吗？", "images": [image()]})
        text = "我问清楚了，商品选项标的是不含OCR和文字转语音的版本，尚未升级。我还是希望看累了能听，接下来该确认什么？"
        result = await service.process_turn({"state": first["state"], "text": text, "images": [image()]})
        self.assertIn("不含OCR和文字转语音", result["answer"])
        self.assertIn("尚未升级", result["answer"])
        self.assertNotIn("请补拍已选套餐", result["answer"])
        self.assertIn("费用", result["next_steps"][0])
        self.assertIn("演示", result["next_steps"][0])
        self.assertFalse(any("所选版本" in entry for entry in result["missing"]))
        configuration = next(f for f in result["state"]["facts"] if f["key"] == "sale_configuration")
        self.assertEqual(configuration["origin"], "user")
        self.assertIn(configuration["quote"], text)
        self.assertFalse(any(f["key"] == "reading_activation" for f in result["state"]["facts"]))

    async def test_snow12_configuration_questions_and_conditions_do_not_become_user_confirmation(self):
        for text in ("如果商品选项标的是不含OCR和文字转语音的版本，尚未升级，该怎么办？",
                     "商品选项标的是不含OCR和文字转语音的版本吗？",
                     "换成Luna 6，商品选项标的是不含OCR和文字转语音的版本，尚未升级。"):
            with self.subTest(text=text):
                service = TaskService(complete=Completion(reply(), reply()))
                first = await service.process_turn({"text": "我考虑买Snow 12，到手能朗读吗？"})
                result = await service.process_turn({"state": first["state"], "text": text})
                self.assertFalse(any(f["key"] == "sale_configuration" for f in result["state"]["facts"]))

    async def test_snow12_configuration_question_mark_without_particle_is_not_confirmation(self):
        for ending in ("？", "?"):
            with self.subTest(ending=ending):
                service = TaskService(complete=Completion(reply(), reply()))
                first = await service.process_turn({"text": "我考虑买Snow 12，到手能朗读吗？"})
                result = await service.process_turn({"state": first["state"], "text":
                    "商品选项标的是不含OCR和文字转语音的版本" + ending})
                self.assertFalse(any(f["key"] == "sale_configuration" for f in result["state"]["facts"]))
                self.assertIn("不能确认", result["answer"])

    async def test_snow12_negated_or_withdrawn_configuration_statement_is_not_confirmation(self):
        for prefix in ("我没说", "我没有说", "我撤回这句话："):
            with self.subTest(prefix=prefix):
                service = TaskService(complete=Completion(reply(), reply()))
                first = await service.process_turn({"text": "我考虑买Snow 12，到手能朗读吗？"})
                result = await service.process_turn({"state": first["state"], "text":
                    prefix + "商品选项标的是不含OCR和文字转语音的版本。"})
                self.assertFalse(any(f["key"] == "sale_configuration" for f in result["state"]["facts"]))
                self.assertIn("不能确认", result["answer"])

    async def test_snow12_conflicting_current_materials_leave_purchase_status_unknown(self):
        complete = Completion(reply(facts=[
            fact("sale_configuration", "标准版", "已选商品选项：Snow 12 标准版", origin="image",
                 image_id="photo-1", subject="Snow 12"),
            fact("sale_configuration", "OCR版", "已选商品选项：Snow 12 OCR版", origin="image",
                 image_id="photo-2", subject="Snow 12"),
            fact("reading_activation", "未激活", "已选 Snow 12 朗读未激活", origin="image",
                 image_id="photo-1", subject="Snow 12"),
            fact("reading_activation", "已激活", "已选 Snow 12 朗读已激活", origin="image",
                 image_id="photo-2", subject="Snow 12"),
        ]))
        result = await TaskService(complete=complete).process_turn({
            "text": "这台 Snow 12 到手能朗读吗？", "images": [image(), image("photo-2", "AAAA")]})
        self.assertIn("冲突", result["answer"])
        self.assertIn("不能确认", result["answer"])
        self.assertIn("激活状态仍需确认", result["answer"])
        self.assertFalse(any(f["key"] in ("sale_configuration", "reading_activation") for f in result["state"]["facts"]))
        self.assertTrue(result["missing"])
        self.assertLessEqual(len(result["answer"]), 180)

    async def test_snow12_single_quote_cannot_confirm_opposing_activation_labels(self):
        quote = "已选 Snow 12 OCR版，朗读已激活；实机朗读未激活"
        service = TaskService(complete=Completion(reply(facts=[
            fact("reading_activation", "已激活", quote, origin="image", image_id="photo-1", subject="Snow 12")
        ])))
        result = await service.process_turn({"text": "Snow 12 到手能朗读吗？", "images": [image()]})
        self.assertIn("激活状态仍需确认", result["answer"])
        self.assertFalse(any(f["key"] == "reading_activation" for f in result["state"]["facts"]))

    async def test_snow12_blurry_selected_labels_remain_unknown(self):
        quote = "已选 Snow 12 OCR版，朗读已激活（小字模糊看不清）"
        service = TaskService(complete=Completion(reply(facts=[
            fact("sale_configuration", "OCR版", quote, origin="image", image_id="photo-1", subject="Snow 12"),
            fact("reading_activation", "已激活", quote, origin="image", image_id="photo-1", subject="Snow 12"),
        ])))
        result = await service.process_turn({"text": "Snow 12 到手能朗读吗？", "images": [image()]})
        self.assertIn("不能确认", result["answer"])
        self.assertIn("激活状态仍需确认", result["answer"])
        self.assertFalse(any(f["key"] in ("sale_configuration", "reading_activation") for f in result["state"]["facts"]))

    async def test_snow12_seller_withdrawal_clears_activation_until_new_evidence(self):
        confirmed = "卖家确认 Snow 12 朗读已激活"
        corrected = "卖家更正朗读激活状态不确定，之前说错了。"
        supplemented = "卖家重新演示并确认 Snow 12 朗读未激活"
        service = TaskService(complete=Completion(
            reply(facts=[fact("reading_activation", "已激活", confirmed, subject="Snow 12")]),
            reply(facts=[fact("reading_activation", "已激活", confirmed, subject="Snow 12")]),
            reply(facts=[fact("reading_activation", "已激活", confirmed, subject="Snow 12")]),
            reply(facts=[fact("reading_activation", "未激活", supplemented, subject="Snow 12")]),
        ))
        first = await service.process_turn({"text": confirmed + "，到手能朗读吗？"})
        self.assertIn("标注为「已激活」", first["answer"])
        second = await service.process_turn({"state": first["state"], "text": corrected})
        self.assertIn("激活状态仍需确认", second["answer"])
        self.assertFalse(any(f["key"] == "reading_activation" for f in second["state"]["facts"]))
        third = await service.process_turn({"state": second["state"], "text": "那现在买这台到手能朗读吗？"})
        self.assertIn("激活状态仍需确认", third["answer"])
        self.assertFalse(any(f["key"] == "reading_activation" for f in third["state"]["facts"]))
        fourth = await service.process_turn({"state": third["state"], "text": supplemented})
        self.assertIn("标注为「未激活」", fourth["answer"])
        self.assertNotIn("标注为「已激活」", fourth["answer"])

    async def test_snow12_withdrawal_does_not_discard_new_luna_evidence(self):
        confirmed = "卖家确认 Snow 12 朗读已激活"
        luna = "我现在换成 Luna 6，卖家确认 Luna 6 朗读未激活"
        service = TaskService(complete=Completion(
            reply(facts=[fact("reading_activation", "已激活", confirmed, subject="Snow 12")]),
            reply(),
            reply(answer="按卖家转述，Luna 6朗读未激活，仍需实机核对。", facts=[
                fact("product_model", "Luna 6", luna, subject="Luna 6"),
                fact("reading_activation", "未激活", luna, subject="Luna 6"),
                fact("reading_activation", "已激活", confirmed, subject="Snow 12"),
            ]),
        ))
        first = await service.process_turn({"text": confirmed + "，到手能朗读吗？"})
        second = await service.process_turn({"state": first["state"], "text": "卖家更正朗读激活状态不确定，之前说错了。"})
        third = await service.process_turn({"state": second["state"], "text": luna})
        self.assertNotIn("Snow 12", third["answer"])
        activation = [f for f in third["state"]["facts"] if f["key"] == "reading_activation"]
        self.assertEqual([(f["subject"], f["value"]) for f in activation], [("Luna 6", "未激活")])

    async def test_snow12_selected_fine_print_crop_reuses_the_focused_photo_provenance(self):
        photo = sku_photo()
        payload = {"text": "这台 Snow 12 到手能朗读吗？请核对已选套餐。", "images": [image("other"), photo],
                   "focus_image_id": "photo-1"}
        baseline = Completion(reply(answer="无法确认。"))
        baseline_reply = await TaskService(complete=baseline, enable_sku_recheck=False).process_turn(payload)
        model = Completion(reply(answer="无法确认。", sku_region=[80, 700, 920, 885]),
                           json.dumps({"sku_quote": "已选商品选项：Snow 12 OCR版", "activation_quote": ""}))
        result = await TaskService(complete=model).process_turn(payload)
        self.assertIn("不能确认", baseline_reply["answer"])
        self.assertEqual(baseline_reply["meta"]["llm_calls"], 1)
        self.assertIn("所给照片局部可见「已选商品选项：Snow 12 OCR版」", result["answer"])
        self.assertIn("激活状态仍需确认", result["answer"])
        self.assertEqual(result["meta"]["llm_calls"], 2)
        self.assertEqual(result["state"]["images"], baseline_reply["state"]["images"])
        self.assertEqual(result["state"]["image_origins"], baseline_reply["state"]["image_origins"])
        found = [f for f in result["state"]["facts"] if f["key"] == "sale_configuration"]
        self.assertEqual([(f["image_id"], f["value"]) for f in found], [("photo-1", "OCR版")])
        crop_inputs = model.messages[1][1]["content"]
        self.assertEqual(len(crop_inputs), 1)
        cropped = Image.open(io.BytesIO(base64.b64decode(crop_inputs[0]["image_url"]["url"].split(",", 1)[1])))
        self.assertLess(cropped.height / cropped.width, 0.6)
        self.assertGreater(min(cropped.getpixel((20, 20))), 245)

    async def test_snow12_crop_failure_or_neutral_options_ask_for_selected_package(self):
        photo = sku_photo()
        for readback in (TaskError(429, "繁忙"), "not json", json.dumps({
            "sku_quote": "备选：Snow 12 OCR版或者标准版", "activation_quote": "Snow 12 OCR版是否已激活？",
        })):
            with self.subTest(readback=readback):
                model = Completion(reply(sku_region=[80, 700, 920, 885]), readback)
                result = await TaskService(complete=model).process_turn({"text": "Snow 12 到手能朗读吗？", "images": [photo]})
                self.assertIn("请补拍已选套餐", result["answer"])
                self.assertIn("问卖家", result["answer"])
                self.assertEqual(result["meta"]["llm_calls"], 2)
                self.assertFalse(any(f["key"] in ("sale_configuration", "reading_activation") for f in result["state"]["facts"]))

    async def test_snow12_ignores_unusable_region_and_unrelated_requests_use_one_call(self):
        photo = sku_photo()
        model = Completion(reply(sku_region=[0, 0, 1000, 1000]), reply())
        service = TaskService(complete=model)
        result = await service.process_turn({"text": "Snow 12 到手能朗读吗？", "images": [photo]})
        self.assertEqual(result["meta"]["llm_calls"], 1)
        result = await service.process_turn({"text": "Snow 12 机身有多重？", "images": [photo]})
        self.assertEqual(result["meta"]["llm_calls"], 1)
        self.assertNotIn("sku_region", model.messages[1][0]["content"])

    async def test_explicit_sku_verification_uses_one_portrait_fallback_and_reads_adjacent_selected_heading(self):
        quote = "已选套餐\nSnow 12 标准版（未开通朗读）"
        model = Completion(reply(sku_region=None, facts=[
            fact("product_model", "ZOOMAX Snow 12", "ZOOMAX Snow 12", origin="image", image_id="photo-1", subject="Snow 12")
        ]), json.dumps({"sku_quote": quote, "activation_quote": quote}))
        result = await TaskService(complete=model).process_turn({
            "text": "Snow 12 到手能朗读吗？请核对图片里的已选套餐。", "images": [sku_photo()]})
        self.assertEqual(result["meta"]["llm_calls"], 2)
        self.assertIn("是标准版", result["answer"])
        self.assertIn("标注为「未开通」", result["answer"])
        self.assertEqual(result["answer"].count(quote), 1)

    async def test_snow12_identified_from_current_photo_gets_the_matching_manual(self):
        service = TaskService(complete=Completion(reply(facts=[
            fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12")
        ])))
        result = await service.process_turn({"text": "这台买来就能朗读吗？", "images": [image()]})
        self.assertIn("不能确认", result["answer"])
        self.assertEqual([entry["source_id"] for entry in result["evidence"]], ["aid-zoomax-snow12-ocr-version"])

    async def test_new_parameter_question_is_not_overwritten_by_snow12_purchase_summary(self):
        complete = Completion(reply(answer="OCR可选。"), reply(answer="屏幕为12英寸。"))
        service = TaskService(complete=complete)
        first = await service.process_turn({"text": "Snow 12 到手能朗读吗？", "images": [image()]})
        second = await service.process_turn({"state": first["state"], "text": "这台的屏幕有几英寸？"})
        self.assertIn("12英寸", second["answer"])
        self.assertNotIn("还需确认激活", second["answer"])

    async def test_daily_scene_instructs_to_use_current_frame_without_movement_guidance(self):
        service = self.service(reply(domain="general", answer="这是一个写着测试字样的盒子。"))
        await service.process_turn({"text": "这张图上是什么？", "images": [image()], "focus_image_id": "photo-1"})
        self.assertIn("静止物品", self.model.messages[0][0]["content"])
        self.assertIn("避障", self.model.messages[0][0]["content"])

    async def test_real_image_is_sent_as_multimodal_input(self):
        service = self.service(reply(facts=[fact("product_model", "Snow 12", "Snow 12",
                                                  origin="image", image_id="photo-1")]))
        result = await service.process_turn({"text": "看看这台放大器", "images": [image()]})
        parts = self.model.messages[0][-1]["content"]
        self.assertTrue(any(p.get("image_url", {}).get("url") == PNG for p in parts))
        self.assertEqual(result["state"]["facts"][0]["origin"], "image")
        self.assertIn("模型观察", result["answer"])

    async def test_general_visual_answer_keeps_observation_origin_without_repeating_boilerplate(self):
        service = self.service(reply(domain="general", answer="这是一个杯子。", missing=[], next_steps=[],
                                     facts=[fact("condition", "杯子", "杯子", origin="image", image_id="photo-1")]))
        result = await service.process_turn({"text": "眼前是什么？", "images": [image()]})
        self.assertEqual(result["answer"], "这是一个杯子。")
        self.assertEqual(result["state"]["facts"][0]["origin"], "image")

    async def test_follow_up_focus_targets_selected_photo_and_preserves_other_images(self):
        service = self.service(reply())
        await service.process_turn({"text": "这张放大器照片上型号是什么？", "focus_image_id": "photo-2",
                                    "images": [image(), image("photo-2")]})
        prompt = json.loads(self.model.messages[0][-1]["content"][0]["text"])
        self.assertEqual(prompt["focus_image_id"], "photo-2")
        self.assertEqual([item["id"] for item in prompt["images"]], ["photo-1", "photo-2"])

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
        self.assertNotIn("行程", result["answer"])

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

    async def test_speech_answers_first_and_preserves_user_relevant_limits(self):
        service = self.service(reply(answer="这台机身重1050克。", warnings=["电池容量仍未确认"], restrictions=["不能在行走时操作"] ))
        result = await service.process_turn({"text": "放大器"})
        self.assertTrue(result["speech"].startswith("这台机身重1050克。"))
        self.assertIn("不能在行走时操作", result["speech"])
        self.assertIn("电池容量仍未确认", result["speech"])

    async def test_internal_rules_never_become_user_warnings_or_speech(self):
        service = self.service(reply(answer="这个配置的朗读功能还不能确认。",
            warnings=["空 effective_on 不代表今天生效", "这个配置的朗读功能还不能确认。"],
            restrictions=["不得宣称检测通过", "不得把其他型号当作该设备", "不能在行走时操作"]))
        result = await service.process_turn({"text": "放大器"})
        self.assertNotIn("不得", result["speech"])
        self.assertNotIn("effective_on", "".join(result["warnings"]))
        self.assertEqual(result["speech"].count("这个配置的朗读功能还不能确认"), 1)
        self.assertIn("不能在行走时操作", result["warnings"])

    async def test_internal_schema_sentences_are_not_exposed_in_answer(self):
        service = self.service(reply(answer="屏幕为12英寸。屏幕与续航因无对应事实键，仅在此说明。标称续航约2.5至3小时。"))
        result = await service.process_turn({"text": "读一下放大器参数"})
        self.assertEqual(result["answer"], "屏幕为12英寸。标称续航约2.5至3小时。")

    async def test_photo_identifier_does_not_delete_configuration_limit(self):
        service = self.service(reply(answer="photo-1显示此版本不含朗读，需升级。",
                                     warnings=["不得将备用电池放入托运行李。", "sources为空，无法确认朗读功能。"] ))
        result = await service.process_turn({"text": "看看这个放大器", "images": [image()]})
        self.assertIn("此版本不含朗读，需升级", result["answer"])
        self.assertNotIn("photo-1", result["answer"])
        self.assertIn("无法确认朗读功能", result["speech"])
        self.assertIn("不得将备用电池放入托运行李", result["speech"])

    async def test_mixed_control_clause_keeps_required_airline_approval(self):
        service = self.service(reply(answer="可以携带。", restrictions=["不得保证可登机，必须先取得航空公司批准。"] ))
        result = await service.process_turn({"text": "读一下这个辅具的说明"})
        self.assertIn("必须先取得航空公司批准", result["speech"])
        self.assertIn("必须先取得航空公司批准", "".join(result["warnings"]))

    async def test_approval_limit_without_comma_is_not_an_internal_rule(self):
        service = self.service(reply(answer="请先联系航空公司。", restrictions=["不得保证未经批准即可登机。"] ))
        result = await service.process_turn({"text": "读一下辅具说明"})
        self.assertIn("未经批准", result["speech"])

    async def test_rejected_fact_diagnostic_stays_internal(self):
        service = self.service(reply(answer="请确认机身重量。", facts=[fact("weight", 800, "体重80公斤", "kg")]))
        result = await service.process_turn({"text": "我体重80公斤，读一下放大器说明"})
        self.assertTrue(result["state"]["warnings"])
        self.assertEqual(result["state"]["facts"], [])
        self.assertEqual(result["warnings"], [])
        self.assertEqual(result["speech"], "请确认机身重量。")

    async def test_current_image_reference_is_separate_from_registered_evidence(self):
        service = self.service(reply(answer="图片说明了版本。", evidence=[
            dict(source_id="mag", quote="设备可放大图像。"),
            dict(source_id="photo-1", quote="无OCR功能版本可升级。")]))
        result = await service.process_turn({"text": "读一下放大器说明", "images": [image()]})
        self.assertEqual([entry["source_id"] for entry in result["evidence"]], ["mag"])
        self.assertIn("图片说明了版本", result["answer"])
        self.assertIn("模型观察", result["answer"])
        self.assertNotIn("未通过核验", "".join(result["warnings"]))

    async def test_image_only_reference_is_an_observation_not_official_evidence(self):
        service = self.service(reply(answer="这页写着超过4小时。", evidence=[
            dict(source_id="photo-1", quote="Over 4 hours")]))
        result = await service.process_turn({"text": "读取这台放大器的续航", "images": [image()]})
        self.assertEqual(result["evidence"], [])
        self.assertEqual(result["state"]["evidence"], [])
        self.assertIn("模型观察", result["answer"])
        self.assertIn("超过4小时", result["answer"])

    async def test_unknown_image_id_still_withdraws_answer_with_valid_source(self):
        service = self.service(reply(answer="图片说明了版本。", evidence=[
            dict(source_id="mag", quote="设备可放大图像。"),
            dict(source_id="photo-missing", quote="无OCR功能版本可升级。")]))
        result = await service.process_turn({"text": "读一下放大器说明", "images": [image()]})
        self.assertIn("本次不提供", result["answer"])

    async def test_bad_official_quote_is_not_excused_by_valid_image_reference(self):
        service = self.service(reply(answer="图片说明了版本。", evidence=[
            dict(source_id="mag", quote="伪造的官方信息"),
            dict(source_id="photo-1", quote="该图中的文字")]))
        result = await service.process_turn({"text": "读一下放大器说明", "images": [image()]})
        self.assertEqual(result["evidence"], [])
        self.assertIn("本次不提供", result["answer"])

    async def test_image_source_id_collision_still_uses_registry_validation(self):
        for source_id, quote in (("mag", "图片中读到的非注册摘录"), ("air", "请提前联系国航确认。")):
            service = self.service(reply(answer="可以确认。", evidence=[dict(source_id=source_id, quote=quote)]))
            result = await service.process_turn({"text": "读取放大器说明", "images": [image(source_id)]})
            self.assertEqual(result["evidence"], [])
            self.assertIn("本次不提供", result["answer"])

    async def test_travel_image_reference_cannot_replace_official_rule_evidence(self):
        service = self.service(reply(domain="travel", answer="不需要提前申请。", evidence=[
            dict(source_id="photo-1", quote="无需申请")]))
        result = await service.process_turn({"text": "坐国航飞机需要申请吗", "images": [image()]})
        self.assertEqual(result["evidence"], [])
        self.assertIn("没有可核验的出行规则依据", result["answer"])
        self.assertNotIn("不需要提前申请", result["answer"])

    async def test_greeting_preserves_existing_task_and_evidence_replay(self):
        service = self.service(reply(answer="机身1050克，朗读配置尚未确认。", warnings=["朗读配置尚未确认"],
            evidence=[dict(source_id="mag", quote="设备可放大图像。")],
            facts=[fact("need", "听朗读", "我需要听朗读")]))
        first = await service.process_turn({"text": "我需要听朗读，看看放大器"})
        greeted = await service.process_turn({"state": first["state"], "text": "你好"})
        self.assertEqual(greeted["state"], first["state"])
        self.assertNotIn("朗读配置尚未确认", greeted["speech"])
        replay = await service.process_turn({"state": greeted["state"], "action": "evidence"})
        self.assertEqual(replay["evidence"], first["evidence"])
        self.assertEqual(len(self.model.messages), 1)

    async def test_greeting_does_not_generate_a_consultation_or_call_model(self):
        for text in ("你好你好你好", "嗯。", "您好！"):
            service = self.service(reply(answer="请补充尺寸与运营方。", domain="general"))
            result = await service.process_turn({"text": text})
            self.assertEqual(result["meta"]["llm_calls"], 0)
            self.assertLess(len(result["answer"]), 65)
            self.assertEqual(result["missing"], [])
            self.assertEqual(result["warnings"], [])

    async def test_adding_manual_page_preserves_unchanged_image_observations(self):
        service = self.service(reply(facts=[fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12")]), reply())
        first = await service.process_turn({"text": "我在家看纸质书，看累了想听朗读，帮我看放大器", "images": [image()]})
        added = {**image("photo-2"), "data_url": "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nmanual page").decode()}
        await service.process_turn({"state": first["state"], "text": "商家补了这一页说明", "images": [image(), added]})
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual(len(prompt["model_observations"]), 1)
        self.assertEqual(prompt["model_observations"][0]["value"], "Snow 12")
        self.assertIn("想听朗读", " ".join(prompt["prior_user_requests"]))
        self.assertEqual([i["changed"] for i in prompt["images"]], [False, True])

    async def test_product_switch_has_separate_comparison_context_not_current_facts(self):
        service = self.service(reply(facts=[
            fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12"),
            fact("weight", 1050, "1050g", "g", origin="image", image_id="photo-1", subject="Snow 12")]), reply())
        first = await service.process_turn({"text": "我想看纸质书，读累了听朗读，先看放大器", "images": [image()]})
        await service.process_turn({"state": first["state"], "text": "我换成这款了，比上一款轻多少？", "images": [image(), image("photo-2")]})
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual(prompt["model_observations"], [])
        self.assertIn("previous_product_observations", prompt)
        self.assertEqual(prompt["previous_product_observations"][1]["value"], 1.05)
        self.assertEqual(prompt["previous_user_turns"], [])
        self.assertIn("听朗读", " ".join(prompt["prior_user_requests"]))

    async def test_screen_and_battery_life_can_be_kept_without_schema_commentary(self):
        service = self.service(reply(facts=[
            fact("screen_size", "12英寸", "12英寸", origin="image", image_id="photo-1", subject="Snow 12"),
            fact("battery_life", "约2.5至3小时", "约2.5至3小时", origin="image", image_id="photo-1", subject="Snow 12")]))
        result = await service.process_turn({"text": "读取这台放大器的屏幕和续航", "images": [image()]})
        self.assertEqual({f["key"] for f in result["state"]["facts"]}, {"screen_size", "battery_life"})

    async def test_switch_prompt_excludes_old_model_specific_sources(self):
        self.sources.extend([
            {**self.sources[0], "id": "snow-trial", "text": "不含朗读功能的版本有30次试用。"},
            {**self.sources[0], "id": "luna", "model": "Luna 6", "text": "Luna 6机身重228克。"},
        ])
        service = self.service(reply(facts=[
            fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12"),
            fact("weight", 1050, "1050g", "g", origin="image", image_id="photo-1", subject="Snow 12")]),
            reply(answer="Luna 6有30次朗读试用。", facts=[
                fact("product_model", "Luna 6", "Luna 6", origin="image", image_id="photo-2", subject="Luna 6")],
                evidence=[dict(source_id="snow-trial", quote="不含朗读功能的版本有30次试用。")]))
        first = await service.process_turn({"text": "读一下放大器参数", "images": [image()]})
        result = await service.process_turn({"state": first["state"], "text": "换成这款，和上一款比轻多少？朗读功能能确认吗？",
                                             "images": [image("photo-2")]})
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual([source["id"] for source in prompt["sources"]], ["luna"])
        self.assertEqual(prompt["previous_product_observations"][1]["value"], 1.05)
        self.assertEqual(result["evidence"], [])
        self.assertIn("本次不提供", result["answer"])
        self.assertNotIn("有30次朗读试用", result["answer"])
        self.assertEqual(result["state"]["selected_source_ids"], ["luna"])
        replay = await service.process_turn({"state": result["state"], "action": "evidence"})
        self.assertEqual(replay["evidence"], [])
        self.assertEqual(replay["state"]["selected_source_ids"], ["luna"])
        self.assertNotIn("30次", replay["answer"])
        next_step = await service.process_turn({"state": replay["state"], "action": "next"})
        self.assertEqual(next_step["state"]["selected_source_ids"], ["luna"])
        self.assertNotIn("30次", next_step["speech"])
        self.assertEqual(len(self.model.messages), 2)

    async def test_visual_model_identification_rechecks_source_scope(self):
        self.sources.extend([
            {**self.sources[0], "id": "snow-trial", "text": "不含朗读功能的版本有30次试用。"},
            {**self.sources[0], "id": "luna", "model": "Luna 6", "text": "Luna 6机身重228克。"},
        ])
        service = self.service(reply(answer="Luna 6有30次试用。", facts=[
            fact("product_model", "Luna 6", "Luna 6", origin="image", image_id="photo-1", subject="Luna 6")],
            evidence=[dict(source_id="snow-trial", quote="不含朗读功能的版本有30次试用。")]))
        result = await service.process_turn({"text": "读一下放大器的朗读功能", "images": [image()]})
        self.assertEqual(result["evidence"], [])
        self.assertEqual(result["state"]["selected_source_ids"], ["luna"])
        self.assertIn("本次不提供", result["answer"])

    async def test_explicit_two_model_comparison_retains_both_source_scopes(self):
        self.sources.append({**self.sources[0], "id": "luna", "model": "Luna 6", "text": "Luna 6机身重228克。"})
        service = self.service(reply(facts=[
            fact("product_model", "Snow 12", "Snow 12", subject="Snow 12"),
            fact("product_model", "Luna 6", "Luna 6", subject="Luna 6"),
            fact("weight", 1050, "Snow 12重1050克", "g", subject="Snow 12"),
            fact("weight", 228, "Luna 6重228克", "g", subject="Luna 6")], evidence=[
                dict(source_id="mag", quote="设备可放大图像。"),
                dict(source_id="luna", quote="Luna 6机身重228克。")]))
        result = await service.process_turn({"text": "比较Snow 12和Luna 6，Snow 12重1050克，Luna 6重228克"})
        self.assertEqual({entry["source_id"] for entry in result["evidence"]}, {"mag", "luna"})
        self.assertEqual(result["comparisons"][0]["difference"], {"value": .822, "unit": "kg"})

    async def test_followup_cannot_restore_old_model_from_retained_comparison_photo(self):
        self.sources.extend([
            {**self.sources[0], "id": "snow-trial", "text": "不含朗读功能的版本有30次试用。"},
            {**self.sources[0], "id": "luna", "model": "Luna 6", "text": "Luna 6机身重228克。"},
        ])
        old_product = [
            fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12"),
            fact("weight", 1050, "1050g", "g", origin="image", image_id="photo-1", subject="Snow 12")]
        new_product = [
            fact("product_model", "Luna 6", "Luna 6", origin="image", image_id="photo-2", subject="Luna 6"),
            fact("weight", 228, "228g", "g", origin="image", image_id="photo-2", subject="Luna 6")]
        for followup_facts in ([], old_product + new_product):
            with self.subTest(reextracts_old_photo=bool(followup_facts)):
                service = self.service(reply(facts=old_product),
                    reply(answer="Luna 6机身轻822克。", facts=old_product + new_product,
                          evidence=[dict(source_id="luna", quote="Luna 6机身重228克。")]),
                    reply(answer="当前设备有30次朗读试用。", facts=followup_facts,
                          evidence=[dict(source_id="snow-trial", quote="不含朗读功能的版本有30次试用。")]))
                first = await service.process_turn({"text": "读一下放大器参数", "images": [image()]})
                second = await service.process_turn({"state": first["state"], "text": "我换成这款，比上一款轻多少？",
                                                     "images": [image(), image("photo-2")]})
                self.assertEqual([f["value"] for f in second["state"]["facts"] if f["key"] == "product_model"], ["Luna 6"])
                self.assertFalse(any(f["subject"] == "Snow 12" for f in second["state"]["facts"]))
                third = await service.process_turn({"state": second["state"], "text": "那现在这个版本支持朗读吗？",
                                                    "images": [image(), image("photo-2")]})
                prompt = json.loads(self.model.messages[2][-1]["content"][0]["text"])
                self.assertEqual([s["id"] for s in prompt["sources"]], ["luna"])
                self.assertEqual(third["state"]["selected_source_ids"], ["luna"])
                self.assertFalse(any(f["subject"] == "Snow 12" for f in third["state"]["facts"]))
                self.assertEqual(third["evidence"], [])
                self.assertIn("本次不提供", third["answer"])

    async def test_same_named_model_replacement_keeps_its_official_source(self):
        service = self.service(reply(facts=[
            fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-1", subject="Snow 12")]),
            reply(answer="这款可放大图像。", facts=[
                fact("product_model", "Snow 12", "Snow 12", origin="image", image_id="photo-2", subject="Snow 12")],
                evidence=[dict(source_id="mag", quote="设备可放大图像。")]))
        first = await service.process_turn({"text": "读一下放大器说明", "images": [image()]})
        second = await service.process_turn({"state": first["state"], "text": "我换成另一台Snow12，继续核对配置",
                                             "images": [image("photo-2")]})
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual([s["id"] for s in prompt["sources"]], ["mag"])
        self.assertEqual([e["source_id"] for e in second["evidence"]], ["mag"])
        self.assertNotIn("本次不提供", second["answer"])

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

    async def test_next_without_saved_steps_preserves_signed_state_without_model(self):
        service = self.service(reply(domain="general", goal="找到遥控器", answer="遥控器在靠垫之间。",
                                     missing=[], next_steps=[]))
        first = await service.process_turn({"text": "遥控器在哪里？", "images": [image()]})
        self.assertEqual(first["next_steps"], [])
        result = await service.process_turn({"state": first["state"], "action": "next", "text": "", "images": []})
        self.assertIn("没有额外的下一步", result["answer"])
        self.assertEqual(result["next_steps"], [])
        self.assertEqual(result["state"], first["state"])
        self.assertEqual(result["meta"]["llm_calls"], 0)
        self.assertEqual(len(self.model.messages), 1)
        # The unchanged signed state must remain usable after the fallback reply.
        evidence = await service.process_turn({"state": result["state"], "action": "evidence"})
        self.assertEqual(evidence["state"]["id"], first["state"]["id"])

    async def test_next_after_greeting_is_not_an_empty_input_error(self):
        service = self.service()
        greeting = await service.process_turn({"text": "你好"})
        result = await service.process_turn({"state": greeting["state"], "action": "next"})
        self.assertIn("继续提问", result["answer"])
        self.assertEqual(result["state"], greeting["state"])
        self.assertEqual(self.model.messages, [])

    async def test_next_without_a_previous_state_still_requires_input(self):
        service = self.service()
        with self.assertRaises(TaskError) as caught:
            await service.process_turn({"action": "next"})
        self.assertEqual(caught.exception.status_code, 400)
        self.assertEqual(self.model.messages, [])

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
        self.assertTrue(result["state"]["warnings"])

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

    async def test_inherited_aid_images_require_consent_across_repeated_travel_turns(self):
        service = self.service(reply(), reply(domain="travel"), reply(domain="travel"), reply(domain="travel"))
        first = await service.process_turn({"text": "看放大器", "images": [image()]})
        second = await service.process_turn({"state": first["state"], "text": "我要坐国航飞机", "images": [image()]})
        third = await service.process_turn({"state": second["state"], "text": "继续确认", "images": [image("renamed")]})
        for messages in self.model.messages[1:]:
            self.assertFalse(any(part["type"] == "image_url" for part in messages[-1]["content"]))
            self.assertEqual(json.loads(messages[-1]["content"][0]["text"])["images"], [])
        await service.process_turn({"state": third["state"], "text": "允许沿用辅具", "images": [image()], "reuse_aid": True})
        self.assertTrue(any(part["type"] == "image_url" for part in self.model.messages[-1][-1]["content"]))

    async def test_new_travel_photo_is_available_while_old_aid_photo_is_withheld(self):
        service = self.service(reply(), reply(domain="travel"))
        first = await service.process_turn({"text": "放大器", "images": [image()]})
        new_photo = {"id": "ticket", "label": "机票", "data_url": "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nnew ticket").decode()}
        await service.process_turn({"state": first["state"], "text": "国航飞机", "images": [image(), new_photo]})
        sent = [p["image_url"]["url"] for p in self.model.messages[1][-1]["content"] if p["type"] == "image_url"]
        self.assertEqual(sent, [new_photo["data_url"]])

    async def test_unspaced_model_switch_invalidates_old_dimensions_and_sources(self):
        self.sources.append({**self.sources[0], "id": "mag2", "model": "Luna 6"})
        service = self.service(reply(facts=[fact("product_model", "Snow 12", "Snow 12"),
                                           fact("width", 30, "宽30厘米", "cm", subject="Snow 12")]), reply())
        first = await service.process_turn({"text": "助视器是Snow 12，Snow 12宽30厘米"})
        second = await service.process_turn({"state": first["state"], "text": "现在改用Luna6助视器"})
        self.assertEqual(second["state"]["facts"], [])
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual([s["id"] for s in prompt["sources"]], ["mag2"])

    async def test_negated_rail_and_positive_air_correction_selects_air(self):
        service = self.service(reply(domain="travel"), reply(domain="travel"))
        first = await service.process_turn({"text": "我要坐高铁"})
        second = await service.process_turn({"state": first["state"], "text": "不坐高铁了，改坐飞机"})
        self.assertEqual(second["state"]["category"], "air")
        self.assertEqual(second["state"]["provider"], "")
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual(prompt["sources"], [])

    async def test_ambiguous_airlines_clear_saved_provider_and_request_confirmation(self):
        service = self.service(reply(domain="travel"), reply(domain="travel"))
        first = await service.process_turn({"text": "我要坐国航飞机"})
        second = await service.process_turn({"state": first["state"], "text": "可能国航或者东航，帮我确认"})
        self.assertEqual(second["state"]["provider"], "")
        self.assertIn("运营方", "".join(second["missing"]))
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual(prompt["sources"], [])

    async def test_from_air_china_change_eastern_is_an_explicit_provider_correction(self):
        service = self.service(reply(domain="travel"))
        result = await service.process_turn({"text": "从国航改东航"})
        self.assertEqual(result["state"]["provider"], "中国东方航空")

    async def test_uncited_travel_claim_and_unsafe_action_are_withdrawn(self):
        service = self.service(reply(domain="travel", answer="国航所有航班都不用申请，可以直接登机。",
                                     evidence=[], next_steps=["直接登机，不必确认"]))
        result = await service.process_turn({"text": "国航航班能带辅具吗"})
        self.assertNotIn("都不用申请", result["answer"])
        self.assertNotIn("直接登机", "".join(result["next_steps"]))
        self.assertIn("确认", result["answer"])

    async def test_subject_swapped_numbers_in_multi_quantity_quote_are_not_facts(self):
        quote = "A重1200克，B重1公斤"
        service = self.service(reply(facts=[fact("weight", 1, quote, "kg", subject="A"),
                                           fact("weight", 1200, quote, "g", subject="B")]))
        result = await service.process_turn({"text": "比较盲杖，" + quote})
        self.assertEqual(result["state"]["facts"], [])
        self.assertEqual(result["comparisons"], [])

    async def test_product_number_requires_subject_in_the_atomic_quote(self):
        service = self.service(reply(facts=[fact("weight", 1, "B重1公斤", "kg", subject="A")]))
        result = await service.process_turn({"text": "比较盲杖，A重1200克，B重1公斤"})
        self.assertEqual(result["state"]["facts"], [])

    async def test_subject_from_other_clause_cannot_bind_a_different_quantity(self):
        service = self.service(reply(facts=[fact("weight", 1, "A长85厘米，B重1公斤", "kg", subject="A")]))
        result = await service.process_turn({"text": "比较盲杖，A长85厘米，B重1公斤"})
        self.assertEqual(result["state"]["facts"], [])

    async def test_restrictions_are_visible_in_top_level_warnings(self):
        service = self.service(reply(restrictions=["不能在行走时操作"], warnings=["电池容量未确认"]))
        result = await service.process_turn({"text": "放大器"})
        self.assertIn("不能在行走时操作", result["warnings"])
        self.assertIn("电池容量未确认", result["warnings"])

    async def test_aid_image_weight_with_default_user_subject_does_not_leak(self):
        service = self.service(reply(facts=[fact("weight", 228, "重量228克", "g", origin="image", image_id="photo-1")]),
                               reply(domain="travel"))
        first = await service.process_turn({"text": "看看这个放大器", "images": [image()]})
        await service.process_turn({"state": first["state"], "text": "坐国航飞机", "images": [image()]})
        prompt = json.loads(self.model.messages[1][-1]["content"][0]["text"])
        self.assertEqual(prompt["model_observations"], [])
        self.assertEqual(prompt["confirmed_user_facts"], [])

    async def test_known_and_uncatalogued_airlines_are_still_ambiguous(self):
        service = self.service(reply(domain="travel"))
        result = await service.process_turn({"text": "可能坐国航或厦门航空飞机"})
        self.assertEqual(result["state"]["provider"], "")
        prompt = json.loads(self.model.messages[0][-1]["content"][0]["text"])
        self.assertEqual(prompt["sources"], [])

    async def test_domestic_only_rules_require_explicit_route_scope(self):
        self.sources.append({**self.sources[-1], "id": "east-dog", "provider": "中国东方航空",
                             "region": "中国大陆国内航线", "text": "国内导盲犬须提前申请。"})
        for text in ("我要乘东航飞洛杉矶，带导盲犬", "东航带导盲犬", "东航飞加拿大带导盲犬"):
            service = self.service(reply(domain="travel"))
            await service.process_turn({"text": text})
            prompt = json.loads(self.model.messages[0][-1]["content"][0]["text"])
            self.assertNotIn("east-dog", [s["id"] for s in prompt["sources"]])

    async def test_evidence_replay_preserves_previously_verified_domestic_scope(self):
        self.sources.append({**self.sources[-1], "id": "east-dog", "provider": "中国东方航空",
                             "region": "中国大陆国内航线", "text": "国内导盲犬须提前申请。"})
        service = self.service(reply(domain="travel", facts=[], evidence=[
            dict(source_id="east-dog", quote="国内导盲犬须提前申请。")]))
        first = await service.process_turn({"text": "我要坐东航国内航班，携带导盲犬"})
        self.assertEqual([entry["source_id"] for entry in first["evidence"]], ["east-dog"])
        replay = await service.process_turn({"state": first["state"], "action": "evidence"})
        self.assertEqual(replay["evidence"], first["evidence"])
        self.assertIn("国内导盲犬须提前申请", replay["speech"])
        self.assertEqual(len(self.model.messages), 1)

    async def test_evidence_replay_still_revalidates_current_registry_text(self):
        service = self.service(reply(evidence=[dict(source_id="mag", quote="不能在行走时操作。")]))
        first = await service.process_turn({"text": "放大器"})
        service.sources["mag"]["text"] = "资料已更新，旧内容已撤下。"
        replay = await service.process_turn({"state": first["state"], "action": "evidence"})
        self.assertEqual(replay["evidence"], [])


if __name__ == "__main__":
    unittest.main()
