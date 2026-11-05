"""Journey contracts use deterministic time and offline extraction fixtures."""
import copy
import json
import unittest
from datetime import datetime, timedelta

from task_service import TaskError, TaskService, TaskTurnRequest


NOW = datetime.fromisoformat("2026-11-05T08:00:00+08:00")


def leg(id="rail-1", mode="rail", hours=24, **updates):
    data = dict(id=id, mode=mode, operator="CR" if mode == "rail" else "MU",
                marketing_carrier=None if mode == "rail" else "MU",
                services=["visual_assistance"], scope="mainland_domestic",
                departure_at=(NOW + timedelta(hours=hours)).isoformat(), origin=None, destination=None)
    data.update(updates)
    return data


class TravelJourneyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []
        self.replies = []
        self.now = NOW

        async def complete(messages):
            self.calls.append(messages)
            return json.dumps(self.replies.pop(0), ensure_ascii=False)

        self.service = TaskService(complete, now=lambda: self.now)

    async def empty(self):
        return await self.service.process_turn({"action": "travel_draft"})

    async def update(self, state, upserts=(), remove_ids=(), **updates):
        update = dict(task_id=state["id"], base_revision=state["revision"],
                      upserts=list(upserts), remove_ids=list(remove_ids))
        update.update(updates)
        return await self.service.process_turn({"state": state, "travel_update": update})

    async def create(self, *legs):
        fresh = await self.empty()
        return await self.update(fresh["state"], legs)

    async def test_manual_bootstrap_and_two_legs_work_without_model(self):
        result = await self.create(leg(), leg("air-1", "air", services=["guide_dog"]))
        self.assertEqual(self.calls, [])
        self.assertEqual(result["state"]["schema_version"], 2)
        self.assertEqual(len(result["journey_view"]["legs"]), 2)
        self.assertEqual(result["journey_view"]["changed_leg_ids"], ["rail-1", "air-1"])
        self.assertTrue(all(l["result"]["status"] == "has_guidance" for l in result["journey_view"]["legs"]))
        public = {k: v for k, v in result.items() if k != "state"}
        self.assertNotIn("signature", json.dumps(public))

    async def test_draft_preserves_confirmed_state_and_anchors_relative_time(self):
        first = await self.create(leg())
        before = copy.deepcopy(first["state"])
        self.replies.append(dict(upserts=[dict(id="rail-1", departure_at="2026-11-06T10:00:00+08:00")],
                                 remove_ids=[], missing=[], summary="明天十点发车"))
        draft = await self.service.process_turn({"state": before, "action": "travel_draft", "text": "高铁改为明天上午十点"})
        self.assertEqual(draft["state"], before)
        self.assertEqual(draft["travel_draft"]["base_revision"], before["revision"])
        self.assertEqual(draft["travel_draft"]["task_id"], before["id"])
        self.assertIn(NOW.isoformat(), json.dumps(self.calls[-1]))
        self.assertIn("2026-11-06", draft["travel_draft"]["upserts"][0]["departure_at"])
        self.assertEqual(len(self.calls), 1)

    async def test_existing_journey_general_question_does_not_require_a_new_draft(self):
        first = await self.create(leg())
        before = copy.deepcopy(first["state"]["journey"])
        response = await self.service.process_turn({"state": first["state"], "text": "高铁进站引导怎么申请？"})
        self.assertNotIn("travel_draft", response)
        self.assertEqual(response["state"]["journey"], before)
        self.assertIn("6小时", response["answer"])
        self.assertEqual(self.calls, [])

    async def test_ambiguous_two_air_legs_are_not_guessed(self):
        first = await self.create(leg("outbound", "air"), leg("return", "air"))
        self.replies.append(dict(upserts=[dict(id="outbound", operator="CA")], remove_ids=[], missing=[], summary="改国航"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text": "飞机改国航"})
        self.assertEqual(response["travel_draft"]["upserts"], [])
        self.assertIn("哪一段", "".join(response["travel_draft"]["missing"]))

    async def test_partial_update_null_reset_and_carrier_evidence_withdrawal(self):
        first = await self.create(leg(), leg("air-1", "air", services=["guide_dog"]))
        second = await self.update(first["state"], [dict(id="air-1", operator="CA", marketing_carrier="CA")])
        self.assertEqual(second["state"]["journey"]["legs"][0], first["state"]["journey"]["legs"][0])
        air = second["journey_view"]["legs"][1]
        self.assertEqual(air["services"], ["guide_dog"])
        self.assertTrue(any(e["source_id"] == "air-airchina-guide-dog" for e in air["result"]["evidence"]))
        self.assertFalse(any(e["source_id"].startswith("air-ceair") for e in second["evidence"]))
        third = await self.update(second["state"], [dict(id="air-1", operator=None, departure_at=None)])
        self.assertEqual(third["journey_view"]["legs"][1]["result"]["status"], "needs_info")
        self.assertEqual(third["journey_view"]["legs"][1]["result"]["evidence"], [])

    async def test_stale_task_id_revision_and_conflicting_mutations_are_rejected(self):
        first = await self.create(leg())
        for upserts, remove_ids, override in (
            ([dict(id="rail-1", operator=None)], [], dict(base_revision=0)),
            ([], [], dict(task_id="wrong-task")),
            ([dict(id="rail-1", operator=None)], ["rail-1"], {}),
            ([dict(id="rail-1"), dict(id="rail-1")], [], {}),
            ([leg("air-1", "air"), leg("air-2", "air")], [], {}),
            ([dict(id="new-leg", operator="CR")], [], {}),
            ([dict(id="rail-1", mode="air")], [], {}),
        ):
            with self.subTest(override=override, upserts=upserts), self.assertRaises(TaskError) as caught:
                await self.update(first["state"], upserts, remove_ids, **override)
            self.assertIn(caught.exception.status_code, (409, 422))
        self.assertEqual(len(first["state"]["journey"]["legs"]), 1)

    async def test_empty_after_removing_all_legs_is_valid(self):
        first = await self.create(leg())
        result = await self.update(first["state"], remove_ids=["rail-1"])
        self.assertEqual(result["journey_view"]["legs"], [])
        self.assertEqual(result["evidence"], [])

    async def test_every_confirmation_rechecks_all_thresholds_at_current_time(self):
        first = await self.create(leg(hours=6), leg("air-1", "air"))
        self.now += timedelta(minutes=1)
        second = await self.update(first["state"], [dict(id="air-1", origin="上海")])
        rail_result = second["journey_view"]["legs"][0]["result"]
        self.assertIn("现场", rail_result["answer"])
        self.assertIn("时间", second["answer"])
        self.assertEqual(rail_result["evaluated_at"], self.now.isoformat())

    async def test_unsupported_leg_does_not_erase_supported_leg(self):
        result = await self.create(leg(), leg("air-1", "air", scope="other"))
        self.assertEqual([l["result"]["status"] for l in result["journey_view"]["legs"]], ["has_guidance", "unsupported"])
        self.assertTrue(result["journey_view"]["legs"][0]["result"]["evidence"])
        self.assertEqual(result["journey_view"]["legs"][1]["result"]["evidence"], [])

    async def test_legacy_signature_verified_before_journey_defaults(self):
        legacy = self.service._state(None)
        legacy.pop("schema_version")
        legacy.pop("journey")
        signed = copy.deepcopy(self.service._sign(legacy))
        result = await self.service.process_turn({"state": signed, "action": "travel_draft"})
        self.assertEqual(result["state"], signed)
        signed["journey"] = {"legs": []}
        with self.assertRaises(TaskError):
            await self.service.process_turn({"state": signed, "action": "travel_draft"})

    async def test_invalid_time_zone_and_unsupported_service_are_rejected(self):
        for updates in (dict(departure_at="2026-11-05T10:00:00"), dict(departure_at="2026-11-05T10:00:00Z"),
                        dict(services=["wheelchair"]), dict(services=["guide_dog", "guide_dog"])):
            with self.subTest(updates=updates), self.assertRaises(TaskError):
                await self.create(leg(**updates))

    async def test_sale_platform_and_flight_number_do_not_prove_actual_carrier(self):
        self.replies.append(dict(upserts=[leg("air-1", "air")], remove_ids=[], missing=[], summary="东航航班"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "平台买的MU1234国内票，承运方不知道"})
        draft = response["travel_draft"]
        self.assertIsNone(draft["upserts"][0]["operator"])
        self.assertIn("实际承运", "".join(draft["missing"]))

    async def test_relative_time_uses_server_clock_even_if_model_guesses_wrong_date(self):
        self.replies.append(dict(upserts=[leg(departure_at="2025-01-01T08:00:00+08:00")], remove_ids=[], missing=[], summary="明天十点"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "大陆高铁明天上午十点发车，需要进站协助"})
        self.assertEqual(response["travel_draft"]["upserts"][0]["departure_at"], "2026-11-06T10:00:00+08:00")
        self.assertIn("2026-11-06", response["travel_draft"]["summary"])

    async def test_ambiguous_time_is_null_not_a_guessed_deadline(self):
        self.replies.append(dict(upserts=[leg()], remove_ids=[], missing=[], summary="明天下午"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "大陆高铁明天下午或者后天，时间不确定"})
        self.assertIsNone(response["travel_draft"]["upserts"][0]["departure_at"])
        self.assertTrue(response["travel_draft"]["missing"])

    async def test_draft_conflicts_never_change_confirmed_state(self):
        first = await self.create(leg())
        self.replies.append(dict(upserts=[dict(id="rail-1", mode="air")], remove_ids=[], missing=[], summary="改飞机"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text": "高铁改飞机"})
        self.assertEqual(response["state"], first["state"])
        self.assertEqual(response["travel_draft"]["upserts"], [])
        self.assertTrue(response["travel_draft"]["missing"])

    async def test_patch_cannot_smuggle_unconfirmed_text_or_use_another_action(self):
        initial = await self.empty()
        update = dict(task_id=initial["state"]["id"], base_revision=0, upserts=[leg()], remove_ids=[])
        for extra in (dict(text="改国际"), dict(action="evidence"), dict(action="end")):
            with self.subTest(extra=extra), self.assertRaises(TaskError):
                await self.service.process_turn({"state": initial["state"], "travel_update": update, **extra})

    async def test_extractor_cannot_substitute_different_operating_carrier(self):
        self.replies.append(dict(upserts=[leg("air-1", "air", operator="CA", marketing_carrier="CA")], remove_ids=[], missing=[], summary="国航"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "东航实际承运的MU1234国内航班"})
        self.assertIsNone(response["travel_draft"]["upserts"][0]["operator"])

    async def test_new_draft_does_not_invent_domestic_scope_or_requested_services(self):
        self.replies.append(dict(upserts=[leg("air-1", "air", services=["guide_dog"])], remove_ids=[], missing=[], summary="乘机"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "我要坐MU1234航班"})
        draft = response["travel_draft"]["upserts"][0]
        self.assertIsNone(draft["scope"])
        self.assertEqual(draft["services"], [])

    async def test_out_of_scope_natural_request_does_not_become_visual_assistance(self):
        self.replies.append(dict(upserts=[leg("air-1", "air")], remove_ids=[], missing=[], summary="申请协助"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "帮我申请国内东航轮椅服务"})
        self.assertEqual(response["travel_draft"]["upserts"], [])
        self.assertIn("轮椅", "".join(response["travel_draft"]["missing"]))

    async def test_draft_missing_fields_are_derived_even_if_model_omits_questions(self):
        self.replies.append(dict(upserts=[dict(id="air-1", mode="air")], remove_ids=[], missing=[], summary="新增飞机"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "新增一段飞机"})
        self.assertTrue(response["travel_draft"]["missing"])

    async def test_two_relative_departures_are_anchored_per_explicit_segment(self):
        self.replies.append(dict(upserts=[leg(departure_at="2025-01-01T10:00:00+08:00"),
                                         leg("air-1", "air", departure_at="2025-01-01T12:00:00+08:00")],
                                 remove_ids=[], missing=[], summary="两段行程"))
        response = await self.service.process_turn({"action": "travel_draft", "text":
            "第一段大陆高铁明天上午十点发车，需要进站协助；第二段大陆国内航班后天中午十二点起飞，东航实际承运MU1234，带导盲犬。"})
        self.assertEqual([entry["departure_at"] for entry in response["travel_draft"]["upserts"]],
                         ["2026-11-06T10:00:00+08:00", "2026-11-07T12:00:00+08:00"])

    async def test_shared_airport_does_not_disambiguate_two_air_legs(self):
        first = await self.create(leg("outbound", "air", origin="上海", destination="北京"),
                                  leg("return", "air", origin="北京", destination="上海"))
        self.replies.append(dict(upserts=[dict(id="outbound", departure_at=None)], remove_ids=[], missing=[], summary="改时间"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text": "上海那段时间不确定"})
        self.assertEqual(response["travel_draft"]["upserts"], [])
        self.assertIn("哪一段", "".join(response["travel_draft"]["missing"]))

    async def test_relative_first_leg_does_not_clear_second_absolute_date(self):
        self.replies.append(dict(upserts=[leg(departure_at="2026-11-06T10:00:00+08:00"),
                                         leg("air-1", "air", departure_at="2026-11-10T12:00:00+08:00")],
                                 remove_ids=[], missing=[], summary="两段行程"))
        response = await self.service.process_turn({"action": "travel_draft", "text":
            "第一段大陆高铁明天上午十点发车，需要进站协助；第二段大陆国内航班2026年11月10日12点起飞，东航实际承运MU1234。"})
        self.assertEqual(response["travel_draft"]["upserts"][1]["departure_at"], "2026-11-10T12:00:00+08:00")

    async def test_midnight_is_not_silently_changed_to_noon(self):
        for phrase, expected in (("明天凌晨十二点", "2026-11-06T00:00:00+08:00"), ("明天晚上十二点", None)):
            self.replies.append(dict(upserts=[leg()], remove_ids=[], missing=[], summary=phrase))
            response = await self.service.process_turn({"action": "travel_draft", "text": "大陆高铁" + phrase + "发车"})
            self.assertEqual(response["travel_draft"]["upserts"][0]["departure_at"], expected)

    async def test_extraction_summary_cannot_announce_approval_or_guaranteed_flight(self):
        self.replies.append(dict(upserts=[], remove_ids=[], missing=["已预约成功，保证登机"], summary="导盲犬服务已预约成功，保证登机，无需再申请。"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "帮我看看东航国内导盲犬服务怎么申请"})
        for field in (response["answer"], response["speech"], response["travel_draft"]["summary"]):
            self.assertNotIn("已预约成功", field)
            self.assertNotIn("保证登机", field)
        self.assertNotIn("已预约成功", "".join(response["travel_draft"]["missing"]))

    async def test_live_two_leg_extraction_normalizes_flight_and_grounds_services_per_leg(self):
        self.replies.append(dict(upserts=[
            leg("leg_1", "rail", operator=None, services=["guide_dog"], departure_at="2025-01-01T10:00:00+08:00"),
            leg("leg_2", "air", marketing_carrier="MU5101", services=["guide_dog"], departure_at="2025-01-01T16:00:00+08:00")],
            remove_ids=[], missing=[], summary="两段都带犬"))
        response = await self.service.process_turn({"action": "travel_draft", "text":
            "我要核对两段中国大陆国内行程。第一段是24小时后从杭州东到上海虹桥的高铁，需要进站引导；"
            "第二段是30小时后从上海虹桥到北京首都的国内航班，东航实际承运，航班号MU5101，我要带导盲犬。"})
        first, second = response["travel_draft"]["upserts"]
        self.assertEqual(first["services"], ["visual_assistance"])
        self.assertEqual(second["services"], ["guide_dog"])
        self.assertIsNone(first["operator"])
        self.assertEqual(second["operator"], "MU")
        self.assertEqual(second["marketing_carrier"], "MU")
        self.assertEqual(first["departure_at"], (NOW + timedelta(hours=24)).isoformat())
        self.assertEqual(second["departure_at"], (NOW + timedelta(hours=30)).isoformat())
        self.assertEqual(response["state"]["journey"]["legs"], [])
        self.assertEqual(len(self.calls), 1)

    async def test_negated_dog_service_does_not_override_visual_request(self):
        first = await self.create(leg(), leg("air-1", "air", services=["guide_dog"]))
        self.replies.append(dict(upserts=[dict(id="air-1", services=["guide_dog"])], remove_ids=[], missing=[], summary="带犬"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text": "第二段不带导盲犬，只要引导。"})
        self.assertEqual(response["travel_draft"]["upserts"][0]["services"], ["visual_assistance"])

    async def test_unknown_full_flight_number_does_not_infer_carrier(self):
        self.replies.append(dict(upserts=[leg("air-1", "air", marketing_carrier="MU9999")], remove_ids=[], missing=[], summary="东航"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "平台买了国内票，航班号和承运方不确定"})
        self.assertIsNone(response["travel_draft"]["upserts"][0]["marketing_carrier"])
        self.assertIsNone(response["travel_draft"]["upserts"][0]["operator"])

    async def test_carrier_change_phrase_and_full_flight_number_are_grounded(self):
        first = await self.create(leg(), leg("air-1", "air", services=["guide_dog"]))
        self.replies.append(dict(upserts=[dict(id="air-1", operator="CA", marketing_carrier="CA1801")], remove_ids=[], missing=[], summary="改国航"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text":
            "只把第二段航空的实际承运人改为国航，航班号改为CA1801，起飞时间和第一段铁路都不变。"})
        entry = response["travel_draft"]["upserts"][0]
        self.assertEqual(entry["operator"], "CA")
        self.assertEqual(entry["marketing_carrier"], "CA")
        self.assertNotIn("services", entry)

    async def test_countdown_range_is_not_anchored_to_one_endpoint(self):
        self.replies.append(dict(upserts=[leg()], remove_ids=[], missing=[], summary="30小时后"))
        response = await self.service.process_turn({"action": "travel_draft", "text": "大陆高铁24到30小时后发车，需要引导"})
        self.assertIsNone(response["travel_draft"]["upserts"][0]["departure_at"])

    async def test_explicit_service_withdrawal_does_not_restore_old_dog_service(self):
        first = await self.create(leg("air-1", "air", services=["guide_dog"]))
        self.replies.append(dict(upserts=[dict(id="air-1", services=None)], remove_ids=[], missing=[], summary="撤回服务"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text": "这段所需服务不确定了，先撤回，其他条件不变。"})
        self.assertIsNone(response["travel_draft"]["upserts"][0]["services"])
        self.assertIn("所需服务", "".join(response["travel_draft"]["missing"]))

    async def test_explicit_cancel_dog_keeps_requested_visual_assistance(self):
        first = await self.create(leg(), leg("air-1", "air", services=["visual_assistance", "guide_dog"]))
        self.replies.append(dict(upserts=[dict(id="air-1", services=["visual_assistance", "guide_dog"])], remove_ids=[], missing=[], summary="取消犬"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text": "第二段取消导盲犬服务，保留引导。"})
        self.assertEqual(response["travel_draft"]["upserts"][0]["services"], ["visual_assistance"])

    async def test_http_parsed_request_preserves_omitted_fields_and_applies_explicit_null(self):
        first = await self.create(leg(), leg("air-1", "air", services=["guide_dog"], origin="上海虹桥", destination="北京首都"))
        state = first["state"]
        request = TaskTurnRequest.model_validate({"state": state, "travel_update": dict(
            task_id=state["id"], base_revision=state["revision"], upserts=[dict(id="air-1", mode="air", operator="CA", marketing_carrier="CA")])})
        changed = await self.service.process_turn(request)
        air = changed["state"]["journey"]["legs"][1]
        for key in ("services", "scope", "origin", "destination", "departure_at"):
            self.assertEqual(air[key], state["journey"]["legs"][1][key])
        self.assertEqual(air["operator"], "CA")
        state = changed["state"]
        request = TaskTurnRequest.model_validate({"state": state, "travel_update": dict(
            task_id=state["id"], base_revision=state["revision"], upserts=[dict(id="air-1", departure_at=None)])})
        withdrawn = await self.service.process_turn(request)
        air = withdrawn["state"]["journey"]["legs"][1]
        self.assertIsNone(air["departure_at"])
        self.assertEqual(air["operator"], "CA")
        self.assertEqual(air["services"], ["guide_dog"])

    async def test_explicit_actual_carrier_correction_fills_null_model_extraction(self):
        first = await self.create(leg(), leg("air-1", "air", services=["guide_dog"]))
        self.replies.append(dict(upserts=[dict(id="air-1", mode="air", operator=None, marketing_carrier="CA1801")], remove_ids=[], missing=[], summary="改国航"))
        response = await self.service.process_turn({"state": first["state"], "action": "travel_draft", "text":
            "只把第二段航空的实际承运人改为国航，航班号改为CA1801，起飞时间和第一段铁路都不变。"})
        entry = response["travel_draft"]["upserts"][0]
        self.assertEqual(entry["operator"], "CA")
        self.assertEqual(entry["marketing_carrier"], "CA")
        self.assertNotIn("services", entry)

    async def test_captured_valid_single_air_shape_is_accepted_without_confirming(self):
        self.replies.append({
            "upserts": [{"id": "leg_1", "mode": "air", "marketing_carrier": "CA", "operator": "CA",
                         "departure_at": "2026-11-06T19:25:42+08:00", "origin": None, "destination": None,
                         "services": ["guide_dog"], "scope": "mainland_domestic"}],
            "remove_ids": [], "missing": ["出发地", "目的地"],
            "summary": "新增一段国航实际承运的国内航班行程，需带导盲犬，起飞时间推算为30小时后，但缺少具体出发地和目的地。"})
        response = await self.service.process_turn({"action": "travel_draft", "text":
            "我要搭乘中国大陆国内航班，国航实际承运，航班号CA1801，30小时后起飞，我需要带导盲犬。"})
        self.assertEqual(response["state"]["journey"]["legs"], [])
        self.assertEqual(response["travel_draft"]["upserts"][0]["services"], ["guide_dog"])
        self.assertEqual(response["travel_draft"]["upserts"][0]["departure_at"], (NOW + timedelta(hours=30)).isoformat())

    async def test_extraction_prompt_defines_json_field_types_and_forbids_extra_fields(self):
        self.replies.append(dict(upserts=[], remove_ids=[], missing=[], summary=""))
        await self.service.process_turn({"action": "travel_draft", "text": "新增一段飞机"})
        prompt = self.calls[0][0]["content"]
        self.assertIn('"type":"array"', prompt)
        self.assertIn('"additionalProperties":false', prompt)
        self.assertIn('"properties"', prompt)

    async def test_captured_extra_flight_number_is_ignored_before_strict_extraction_validation(self):
        self.replies.append({
            "upserts": [{"id": "leg_1", "mode": "air", "marketing_carrier": "CA", "operator": "CA",
                         "flight_number": "CA1801", "departure_at": "2026-11-07T19:28:25+08:00",
                         "services": ["guide_dog"], "scope": "mainland_domestic"}],
            "remove_ids": [], "missing": ["origin", "destination"],
            "summary": "新增一段国航实际承运的国内航班行程，需确认出发地和目的地。"})
        response = await self.service.process_turn({"action": "travel_draft", "text":
            "我要搭乘中国大陆国内航班，国航实际承运，航班号CA1801，30小时后起飞，我需要带导盲犬。"})
        self.assertEqual(response["state"]["journey"]["legs"], [])
        entry = response["travel_draft"]["upserts"][0]
        self.assertNotIn("flight_number", entry)
        self.assertEqual(entry["operator"], "CA")
        self.assertEqual(entry["marketing_carrier"], "CA")
        self.assertEqual(entry["services"], ["guide_dog"])
        self.assertEqual(entry["departure_at"], (NOW + timedelta(hours=30)).isoformat())

    async def test_ignored_flight_number_never_supplies_carriers_or_mutates_confirmed_state(self):
        initial = await self.empty()
        self.replies.append(dict(upserts=[dict(id="air-1", mode="air", flight_number="CA1801")],
                                 remove_ids=[], missing=[], summary="国航"))
        response = await self.service.process_turn({"state": initial["state"], "action": "travel_draft", "text":
            "我有一张国内航空票，但航班号和实际承运方还未确认。"})
        self.assertEqual(response["state"], initial["state"])
        entry = response["travel_draft"]["upserts"][0]
        self.assertNotIn("flight_number", entry)
        self.assertIsNone(entry.get("operator"))
        self.assertIsNone(entry.get("marketing_carrier"))
        self.assertIn("实际承运方", "".join(response["missing"]))
        self.assertIn("航班号所属航司", "".join(response["missing"]))

    async def test_unknown_extraction_field_types_fail_without_mutating_confirmed_state(self):
        first = await self.create(leg("air-1", "air", services=["guide_dog"]))
        before = copy.deepcopy(first["state"])
        for bad in (dict(services=7), dict(services={"guide_dog": True}), dict(services=["wheelchair"]),
                    dict(operator=["CA"]), dict(mode="metro"), dict(unrecognized_policy="approved")):
            self.replies.append(dict(upserts=[dict(id="air-1", flight_number="CA1801", **bad)], remove_ids=[], missing=[], summary=""))
            with self.subTest(bad=bad), self.assertRaises(TaskError) as caught:
                await self.service.process_turn({"state": before, "action": "travel_draft", "text": "这段需要带导盲犬"})
            self.assertEqual(caught.exception.status_code, 502)
            self.assertEqual(first["state"], before)


if __name__ == "__main__":
    unittest.main()
