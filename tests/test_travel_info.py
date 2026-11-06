"""General preparation is useful before tickets and never confirms an itinerary."""
import copy
import unittest
from datetime import datetime, timedelta

from task_service import TaskError, TaskService
from travel_rules import travel_information, travel_source_catalogue


NOW = datetime.fromisoformat("2026-11-05T08:00:00+08:00")


class FocusedTravelInformationTests(unittest.TestCase):
    def setUp(self):
        self.service = TaskService(lambda messages: None)

    def info(self, question='', mode='rail', service='visual_assistance', operator='CR', sources=None):
        return travel_information(dict(mode=mode, service=service, operator=operator),
                                  self.service.sources if sources is None else sources, question=question)

    def test_short_first_answer_keeps_full_steps_and_registered_evidence(self):
        result = self.info()
        self.assertNotIn('1．', result['answer'])
        self.assertLess(len(result['speech']), 220)
        self.assertEqual(len(result['next_steps']), 7)
        self.assertEqual(len(result['evidence']), 3)
        self.assertIn('未提交或预约', ''.join(result['warnings']))
        self.assertIn('实际乘车站', result['speech'])

    def test_rail_application_time_preserves_online_and_local_deadlines_together(self):
        result = self.info('需要提前多久申请？')
        self.assertIn('6小时', result['answer'])
        self.assertIn('不足6小时', result['answer'])
        self.assertIn('60分钟', result['answer'])
        self.assertNotIn('有效车票', result['speech'])
        self.assertTrue(any('有效车票' in step for step in result['next_steps']))
        self.assertIn('中国大陆', result['speech'])

    def test_rail_material_answer_retains_ticket_and_proof_without_reciting_deadlines(self):
        result = self.info('要带什么材料？')
        for word in ('有效车票', '乘车站', '到站', '车次', '所需服务', '证明材料'):
            self.assertIn(word, result['answer'])
        self.assertNotIn('6小时', result['speech'])
        self.assertEqual(len(result['next_steps']), 7)

    def test_combined_question_keeps_both_materials_and_application_windows(self):
        result = self.info('需要哪些材料，提前多久申请？')
        for word in ('有效车票', '证明材料', '6小时', '不足6小时', '60分钟'):
            self.assertIn(word, result['speech'])

    def test_air_application_and_checkin_are_separate_conditions(self):
        ca = self.info('什么时候申请？', 'air', operator='CA')
        for text in ('2小时', '120分钟', '实际承运', '国内'):
            self.assertIn(text, ca['speech'])
        self.assertNotIn('48小时', ca['speech'])
        mu = self.info('什么时候申请？', 'air', operator='MU')
        self.assertIn('120分钟', mu['speech'])
        self.assertIn('不是申请截止时间', mu['speech'])
        self.assertIn('未列', mu['speech'])
        self.assertNotIn('24小时', mu['speech'])

    def test_materials_remain_service_specific(self):
        ca = self.info('要准备什么证明材料？', 'air', operator='CA')
        self.assertIn('未单列清单', ca['speech'])
        for scope in ('国内', '实际承运', '国航航班号', '单段'):
            self.assertIn(scope, ca['speech'])
        self.assertNotIn('出示服务犬身份证明', ca['speech'])
        mu = self.info('要带什么材料？', 'air', 'guide_dog', 'MU')
        for scope in ('实际承运', '航班号', '两端机场'):
            self.assertIn(scope, mu['speech'])
        for material in ('服务性动物运输申请书', '有效工作证明', '动物检疫合格证明', '两份', '原件'):
            self.assertIn(material, mu['speech'])
        rail = self.info('要带什么材料？', service='guide_dog')
        for material in ('残疾人证', '导盲犬工作证', '动物健康免疫证明', '使用者信息', 'IGDF'):
            self.assertIn(material, rail['speech'])

    def test_first_air_guide_dog_reply_includes_deadline_and_documents_with_scope(self):
        result = self.info(mode='air', service='guide_dog', operator='CA')
        for key in ('48小时', '服务犬身份证明', '检疫证明', '120分钟', 'CA航班号', '单段'):
            self.assertIn(key, result['speech'])
        self.assertNotIn('1．', result['speech'])

    def test_material_lookup_reads_changed_source_instead_of_an_old_fact_template(self):
        sources = copy.deepcopy(self.service.sources)
        source = sources['rail-12306-application-prep']
        source['text'] = '准备事项已更新，请按官方入口核对所需材料。'
        source.pop('preparation_steps')
        result = self.info('材料有哪些？', sources=sources)
        self.assertIn(source['text'], result['speech'])
        self.assertNotIn('有效车票', result['speech'])

    def test_unknown_or_missing_sources_never_turn_into_a_supported_answer(self):
        unknown = self.info('提前多久申请？', 'air', 'guide_dog', None)
        self.assertEqual(unknown['evidence'], [])
        self.assertIn('实际承运', unknown['speech'])
        self.assertNotIn('48小时', unknown['speech'])
        sources = copy.deepcopy(self.service.sources)
        sources.pop('rail-12306-appointment-time')
        missing = self.info('提前多久申请？', sources=sources)
        self.assertTrue(missing['missing'])
        self.assertIn('资料', missing['speech'])
        self.assertNotIn('6小时', missing['speech'])
        partial = self.info('要带什么材料？', sources=sources)
        self.assertTrue(partial['evidence'])
        self.assertIn(partial['missing'][0], partial['speech'])


class TravelInformationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []

        async def complete(messages):
            self.calls.append(messages)
            raise AssertionError("General registered travel information must not call a model")

        self.service = TaskService(complete, now=lambda: NOW)

    async def info(self, mode="rail", service="visual_assistance", operator=None, **extra):
        return await self.service.process_turn(dict(action="travel_info", travel_info=dict(
            mode=mode, service=service, operator=operator), **extra))

    async def create_journey(self, count=1):
        first = await self.service.process_turn(dict(action="travel_draft"))
        legs = [dict(id=f"leg-{i}", mode="rail", operator="CR", scope="mainland_domestic",
                     services=["visual_assistance"], departure_at=(NOW + timedelta(hours=24 + i)).isoformat())
                for i in range(count)]
        return await self.service.process_turn(dict(state=first["state"], travel_update=dict(
            task_id=first["state"]["id"], base_revision=first["state"]["revision"], upserts=legs)))

    async def test_rail_general_advice_does_not_require_ticket_or_departure(self):
        result = await self.info()
        self.assertNotIn("travel_draft", result)
        self.assertEqual(result["state"]["journey"]["legs"], [])
        self.assertEqual(result["missing"], [])
        self.assertIn("6小时", result["answer"])
        self.assertIn("60分钟", result["answer"])
        self.assertIn("实际乘车站", result["answer"])
        self.assertTrue(any("有效车票" in step for step in result["next_steps"]))
        self.assertIn("未提交或预约", result["speech"])
        self.assertIn("6小时", result["answer"])
        details = " ".join(result["next_steps"])
        self.assertLess(details.index("有效车票"), details.index("引导帮扶"))
        self.assertNotIn("买票前", result["answer"])
        self.assertIn("具体接应地点", result["speech"])
        self.assertEqual(self.calls, [])

    async def test_all_registered_travel_topics_are_reachable_without_model(self):
        reached = set()
        for mode, service, operator in (("rail", "visual_assistance", None), ("rail", "guide_dog", None),
                ("rail", "transfer", None), ("air", "visual_assistance", "MU"), ("air", "guide_dog", "FM"),
                ("air", "visual_assistance", "CA"), ("air", "guide_dog", "CA"), ("air", "cabin_aids", "CA"),
                ("air", "cabin_aids", "MU"),
                *((mode, "visual_assistance", None) for mode in ("metro", "bus", "taxi", "coach", "ferry", "walk")),
                ("metro", "guide_dog", None)):
            result = await self.info(mode, service, operator)
            self.assertTrue(result["evidence"], (mode, service, operator))
            reached.update(item["source_id"] for item in result["evidence"])
        expected = {key for key, item in self.service.sources.items() if item["domain"] == "travel"}
        self.assertEqual(reached, expected)
        self.assertEqual(self.calls, [])

    async def test_source_metadata_stays_registered_across_information_and_evidence_actions(self):
        keys = ("provider", "issuer", "document_title", "region", "source_level", "legal_level",
                "preparation_steps", "preparation_label", "service_type", "verified_on")
        for mode, operator in (("metro", None), ("rail", "CR"), ("air", "CA")):
            result = await self.info(mode, operator=operator)
            for action in (None, "next", "evidence"):
                if action:
                    result = await self.service.process_turn(dict(state=result["state"], action=action))
                for entry in result["evidence"]:
                    registered = self.service.sources[entry["source_id"]]
                    for key in keys:
                        self.assertEqual(entry[key], registered[key], (mode, action, key))
        source = self.service.sources["rail-12306-eligibility"]
        evidence, _ = self.service._evidence([dict(source_id=source["id"], quote=source["text"],
                                                 issuer="伪造机构", source_level="national")], [source])
        self.assertEqual(evidence[0]["issuer"], source["issuer"])
        self.assertEqual(evidence[0]["source_level"], "operator")
        self.assertEqual(self.calls, [])

    def test_browse_catalogue_has_exact_mode_bindings_and_no_cross_operator_claims(self):
        modes = {item["mode"]: item for item in travel_source_catalogue(self.service.sources)["modes"]}
        self.assertEqual(set(modes), {"metro", "bus", "taxi", "rail", "air", "coach", "ferry", "walk"})
        ids = {mode: {source["source_id"] for source in item["sources"]} for mode, item in modes.items()}
        self.assertEqual(ids["rail"], {key for key in self.service.sources if key.startswith("rail-")})
        self.assertEqual(ids["air"], {key for key in self.service.sources if key.startswith("air-")})
        self.assertIn("不代表所有航空公司", modes["air"]["scope_note"])
        for mode in ("metro", "bus", "taxi", "coach", "ferry", "walk"):
            expected = {f"travel-{mode}-preparation"}
            if mode != "walk":
                expected.add("travel-general-guide-dog")
            if mode in ("metro", "bus"):
                expected.add("travel-urban-operation-info")
            self.assertEqual(ids[mode], expected)
            self.assertIn("询问建议", modes[mode]["scope_note"])
        for mode in modes.values():
            self.assertTrue(mode["sources"])
            self.assertEqual(len(mode["sources"]), len({source["source_id"] for source in mode["sources"]}))
            for source in mode["sources"]:
                self.assertEqual(source["quote"], self.service.sources[source["source_id"]]["text"])

    def test_catalogue_rejects_removed_or_mismatched_registered_source(self):
        self.service.sources["travel-bus-preparation"]["route_scope"] = "domestic_air"
        self.service.sources.pop("air-airchina-cabin-aids")
        catalogue = travel_source_catalogue(self.service.sources)
        ids = {source["source_id"] for mode in catalogue["modes"] for source in mode["sources"]}
        self.assertNotIn("travel-bus-preparation", ids)
        self.assertNotIn("air-airchina-cabin-aids", ids)

    async def test_unknown_airline_does_not_borrow_previous_airline_policy(self):
        ca = await self.info("air", "guide_dog", "CA")
        for operator in (None, "OTHER"):
            result = await self.info("air", "guide_dog", operator, state=ca["state"])
            self.assertEqual(result["evidence"], [])
            self.assertNotIn("48小时", result["answer"])
            self.assertIn("实际承运", result["answer"])
            self.assertTrue(result["missing"])

    async def test_unsupported_cabin_and_transfer_do_not_reuse_other_carriers(self):
        for mode, topic, operator in (("rail", "cabin_aids", "CR"),
                                      ("air", "transfer", "CA")):
            result = await self.info(mode, topic, operator)
            self.assertEqual(result["evidence"], [])
            self.assertIn("暂未收录", result["answer"])
            self.assertNotIn("可带入客舱", result["answer"])

    async def test_cabin_aid_guidance_stays_with_operating_carrier(self):
        for operator in ("MU", "FM"):
            result = await self.info("air", "cabin_aids", operator)
            self.assertEqual([item["source_id"] for item in result["evidence"]], ["air-ceair-cabin-aids"])
            for condition in ("盲杖", "实际承运", "航班号", "空间", "危险品"):
                self.assertIn(condition, result["speech"])
            self.assertTrue(any("95530" in step for step in result["next_steps"]))
        ca = await self.info("air", "cabin_aids", "CA")
        self.assertEqual([item["source_id"] for item in ca["evidence"]], ["air-airchina-cabin-aids"])
        unknown = await self.info("air", "cabin_aids")
        self.assertFalse(unknown["evidence"])
        self.assertIn("实际承运", unknown["speech"])

    async def test_general_information_preserves_confirmed_journey_without_showing_stale_cards(self):
        first = await self.create_journey()
        before = copy.deepcopy(first["state"]["journey"])
        result = await self.info("air", "guide_dog", "CA", state=first["state"])
        self.assertEqual(result["state"]["journey"], before)
        self.assertEqual(result["journey_view"]["legs"], [])
        self.assertNotIn("travel_draft", result)
        steps = await self.service.process_turn(dict(state=result["state"], action="next"))
        self.assertEqual(steps["state"]["journey"], before)
        self.assertEqual(steps["journey_view"]["legs"], [])
        for step in result["next_steps"]:
            self.assertIn(step, steps["speech"])

    async def test_materials_are_audible_in_personal_journey_and_next_action(self):
        first = await self.create_journey(2)
        self.assertIn("有效车票", first["speech"])
        self.assertIn("分别", first["speech"])
        self.assertIn("rail-12306-transfer", [e["source_id"] for e in first["evidence"]])
        result = await self.service.process_turn(dict(state=first["state"], action="next"))
        self.assertIn("第1段", result["answer"])
        self.assertIn("第2段", result["answer"])
        for step in first["next_steps"]:
            self.assertIn(step, result["speech"])

    async def test_plain_followup_does_not_resurrect_hidden_personal_cards_or_saved_conditions(self):
        initial = await self.create_journey()
        first = await self.service.process_turn(dict(state=initial["state"], travel_update=dict(
            task_id=initial["state"]["id"], base_revision=initial["state"]["revision"],
            upserts=[dict(id="leg-0", origin="杭州东", destination="上海虹桥")], remove_ids=[])))
        self.assertEqual(len(first["journey_view"]["legs"]), 1)
        confirmed = copy.deepcopy(first["state"]["journey"])
        info = await self.info("air", "guide_dog", "CA", state=first["state"])
        self.assertEqual(info["journey_view"]["legs"], [])
        result = await self.service.process_turn(dict(state=info["state"], text="高铁重点旅客预约提前多久申请？"))
        self.assertNotIn("travel_draft", result)
        self.assertEqual(result["state"]["journey"], confirmed)
        self.assertEqual(result["journey_view"], dict(legs=[], changed_leg_ids=[]))
        self.assertIn("6小时", result["answer"])
        for action in ("next", "evidence"):
            result = await self.service.process_turn(dict(state=result["state"], action=action))
            self.assertEqual(result["state"]["journey"], confirmed)
            self.assertEqual(result["journey_view"]["legs"], [])
        draft = await self.service.process_turn(dict(state=result["state"], action="travel_draft"))
        self.assertEqual(draft["state"], result["state"])
        self.assertEqual(draft["journey_view"]["legs"], [])
        restored = await self.service.process_turn(dict(state=draft["state"], travel_update=dict(
            task_id=draft["state"]["id"], base_revision=draft["state"]["revision"], upserts=[], remove_ids=[])))
        self.assertEqual(restored["state"]["journey"], confirmed)
        self.assertEqual(restored["journey_view"]["legs"][0]["origin"], "杭州东")
        replay = await self.service.process_turn(dict(state=restored["state"], action="next"))
        self.assertEqual(len(replay["journey_view"]["legs"]), 1)
        self.assertEqual(self.calls, [])

    async def test_changed_registered_text_is_used_without_stale_material_templates(self):
        text = "准备事项已更新，请按官方入口核对所需材料。"
        self.service.sources["rail-12306-application-prep"]["text"] = text
        self.service.sources["rail-12306-application-prep"].pop("preparation_steps", None)
        result = await self.info(text="要准备什么材料？")
        self.assertIn(text, result["answer"])
        self.assertIn(text, result["speech"])
        self.assertNotIn("准备有效车票信息", result["answer"])

    async def test_short_checklist_is_spoken_and_complete_original_text_remains_in_evidence(self):
        source = self.service.sources["rail-12306-application-prep"]
        source["preparation_steps"] = ["准备车票和服务需求，证件按官方表单提供。"]
        result = await self.info(text="要准备什么材料？")
        self.assertIn(source["preparation_steps"][0], result["answer"])
        self.assertIn(source["preparation_steps"][0], result["speech"])
        self.assertNotIn(source["text"], result["answer"])
        self.assertIn(source["text"], [entry["quote"] for entry in result["evidence"]])
        self.assertEqual(result["title"], "高铁／火车：进站与乘降协助")
        self.assertEqual(result["state"]["goal"], result["title"])
        dog = await self.info(service="guide_dog")
        self.assertNotEqual(dog["state"]["goal"], result["state"]["goal"])

    async def test_wrong_scope_or_removed_source_does_not_support_advice(self):
        self.service.sources["air-airchina-cabin-aids"]["route_scope"] = "mainland_rail"
        result = await self.info("air", "cabin_aids", "CA")
        self.assertEqual(result["evidence"], [])
        self.assertNotIn("可带入客舱", result["answer"])
        self.assertTrue(result["missing"])
        self.service.sources.pop("rail-12306-guide-dog-boarding")
        result = await self.info(service="guide_dog")
        self.assertEqual(result["evidence"], [])
        self.assertTrue(result["missing"])

    async def test_invalid_or_mixed_requests_are_rejected(self):
        invalid = [dict(action="travel_info"),
                   dict(action="turn", travel_info=dict(mode="rail", service="guide_dog")),
                   dict(action="travel_info", travel_info=dict(mode="rail", service="guide_dog", operator="CA")),
                   dict(action="travel_info", travel_info=dict(mode="air", service="guide_dog", operator="CR")),
                   dict(action="travel_info", travel_info=dict(mode="spaceship", service="visual_assistance")),
                   dict(action="travel_info", travel_info=dict(mode="bus", service="visual_assistance", operator="CA")),
                   dict(action="travel_info", travel_info=dict(mode="rail", service="wheelchair"))]
        for payload in invalid:
            with self.subTest(payload=payload), self.assertRaises(TaskError) as error:
                await self.service.process_turn(payload)
            self.assertEqual(error.exception.status_code, 422)

    async def test_personal_time_uncertainty_keeps_general_advice_available(self):
        result = await self.service.process_turn(dict(text="高铁进站引导还有多久截止？我发车时间不确定"))
        self.assertIn("6小时", result["answer"])
        self.assertIn("有效车票", ''.join(result["next_steps"]))
        self.assertTrue(result["missing"])
        self.assertNotIn("现在可通过", result["answer"])

    async def test_new_transport_modes_provide_local_confirmation_checklists_without_invented_deadlines(self):
        for mode in ("metro", "bus", "taxi", "coach", "ferry", "walk"):
            for service in ("visual_assistance", "guide_dog"):
                with self.subTest(mode=mode, service=service):
                    result = await self.info(mode, service)
                    self.assertTrue(result["evidence"])
                    self.assertTrue(result["next_steps"])
                    self.assertEqual(result["state"]["journey"]["legs"], [])
                    self.assertEqual(result["journey_view"]["legs"], [])
                    self.assertIn("全国性", result["speech"])
                    self.assertIn("当地", result["speech"])
                    self.assertIn("未提交预约", result["speech"])
                    for unsupported_claim in ("6小时", "24小时", "48小时", "已安排接应", "保证乘车"):
                        self.assertNotIn(unsupported_claim, result["answer"])
                    if service == "guide_dog":
                        self.assertIn("明显识别装备", result["speech"])
                    if mode == "walk":
                        self.assertIn("不提供实时过街", result["answer"])
        self.assertEqual(self.calls, [])

    async def test_new_modes_never_accept_airline_scope_or_borrow_wrong_source(self):
        self.service.sources["travel-metro-preparation"]["route_scope"] = "domestic_air"
        result = await self.info("metro")
        self.assertNotIn("travel-metro-preparation", [e["source_id"] for e in result["evidence"]])
        self.assertTrue(result["missing"])
        for mode in ("metro", "bus", "taxi", "coach", "ferry", "walk"):
            result = await self.info(mode, "cabin_aids")
            self.assertEqual(result["evidence"], [])
            self.assertIn("暂未收录", result["answer"])

    async def test_explicit_spoken_or_typed_new_mode_questions_use_registered_information(self):
        for text, mode, service in (("地铁带导盲犬", "metro", "guide_dog"),
                                   ("坐公交需要协助", "bus", "visual_assistance"),
                                   ("网约车带导盲犬怎么准备", "taxi", "guide_dog"),
                                   ("长途客车需要什么协助", "coach", "visual_assistance"),
                                   ("坐轮渡前怎么准备", "ferry", "visual_assistance"),
                                   ("步行出门前需要准备什么", "walk", "visual_assistance")):
            result = await self.service.process_turn(dict(text=text))
            self.assertEqual(result["travel_info"], dict(mode=mode, service=service, operator=None))
            self.assertTrue(result["evidence"])
            self.assertEqual(result["state"]["journey"]["legs"], [])
        self.assertEqual(self.calls, [])

    async def test_mixed_modes_and_live_navigation_never_silently_pick_a_policy(self):
        for text, expected in (("公交转地铁怎么准备", "多种"), ("高铁下车后坐公交", "多种"),
                               ("坐公交再换乘地铁怎么准备", "多种"),
                               ("不坐飞机，公交换乘地铁需要协助", "多种"),
                               ("公交换乘地铁，改了出发时间", "多种"),
                               ("不知道航司，飞机后转出租车", "多种"),
                               ("我坐地铁去医院怎么走", "不提供实时导航"),
                               ("步行时现在可以过马路吗", "不提供实时导航"),
                               ("日本地铁带导盲犬", "不能直接套用")):
            with self.subTest(text=text):
                result = await self.service.process_turn(dict(text=text))
                self.assertIn(expected, result["answer"])
                self.assertNotIn("travel_info", result)
                self.assertEqual(result["evidence"], [])
                self.assertEqual(result["journey_view"]["legs"], [])
        self.assertEqual(self.calls, [])

    async def test_explicit_transport_correction_does_not_keep_withdrawn_modes(self):
        for text, mode in (("我不坐公交，改坐地铁，需要协助", "metro"),
                           ("不乘高铁，换成公交，需要协助", "bus"),
                           ("我不选飞机，而是出租车，需要协助", "taxi"),
                           ("公交换乘地铁的安排取消，改乘长途客车", "coach"),
                           ("带盲杖坐公交需要协助", "bus")):
            with self.subTest(text=text):
                result = await self.service.process_turn(dict(text=text))
                self.assertEqual(result["travel_info"], dict(mode=mode, service="visual_assistance", operator=None))
                self.assertTrue(result["evidence"])
        self.assertEqual(self.calls, [])

    async def test_new_mode_text_preserves_hidden_journey_and_recheck_selection(self):
        first = await self.create_journey()
        confirmed = copy.deepcopy(first["state"]["journey"])
        result = await self.service.process_turn(dict(state=first["state"], text="地铁带导盲犬"))
        selection = dict(mode="metro", service="guide_dog", operator=None)
        source_ids = {item["source_id"] for item in result["evidence"]}
        for action in ("next", "evidence"):
            result = await self.service.process_turn(dict(state=result["state"], action=action))
            self.assertEqual(result["travel_info"], selection)
            self.assertEqual(result["state"]["journey"], confirmed)
            self.assertEqual(result["journey_view"], dict(legs=[], changed_leg_ids=[]))
            self.assertEqual({item["source_id"] for item in result["evidence"]}, source_ids)
        rechecked = await self.service.process_turn(dict(action="travel_info", travel_info=selection))
        self.assertEqual({item["source_id"] for item in rechecked["evidence"]}, source_ids)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
