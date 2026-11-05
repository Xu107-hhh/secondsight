import copy
import json
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from travel_rules import evaluate_leg


NOW = datetime.fromisoformat("2026-11-05T08:00:00+08:00")


class TravelRulesTests(unittest.TestCase):
    def setUp(self):
        self.sources = {s["id"]: s for s in json.loads((Path(__file__).parents[1] / "data/sources.json").read_text(encoding="utf-8"))}

    def evaluate(self, mode="air", operator="MU", hours=24, services=None, **updates):
        leg = dict(id="one", mode=mode, operator=operator,
                   marketing_carrier="MU" if operator in ("MU", "FM") else "CA",
                   services=services or ["guide_dog"], scope="mainland_domestic",
                   departure_at=(NOW + timedelta(hours=hours)).isoformat())
        if mode == "rail":
            leg["marketing_carrier"] = None
        leg.update(updates)
        return evaluate_leg(leg, self.sources, NOW)

    def test_air_guide_dog_deadline_inclusive_boundary(self):
        for operator, limit in (("MU", 24), ("FM", 24), ("CA", 48)):
            for hours, overdue in ((limit, False), (limit - 1 / 60, True), (limit + 1 / 60, False)):
                with self.subTest(operator=operator, hours=hours):
                    result = self.evaluate(operator=operator, hours=hours)
                    self.assertEqual("已过" in result["answer"], overdue)
                    self.assertIn(str(limit), result["answer"])
                    self.assertNotIn("不能登机", result["answer"])
                    self.assertNotIn("批准成功", result["answer"])
                    self.assertTrue(result["evidence"])
                    if overdue:
                        self.assertIn("联系", result["answer"])

    def test_rail_six_hours_and_sixty_minutes_are_distinct_boundaries(self):
        for minutes, phrase in ((360, "线上"), (359, "现场"), (61, "现场"), (60, "截止点"), (59, "已过")):
            with self.subTest(minutes=minutes):
                result = self.evaluate(mode="rail", operator="CR", hours=minutes / 60, services=["visual_assistance"])
                self.assertIn(phrase, result["answer"])
                self.assertIn("rail-12306-appointment-time", [e["source_id"] for e in result["evidence"]])

    def test_east_actual_and_marketing_carrier_required(self):
        for update, status in ((dict(operator=None), "needs_info"), (dict(marketing_carrier=None), "needs_info"),
                               (dict(marketing_carrier="CA"), "unsupported"), (dict(operator="OTHER"), "unsupported"),
                               (dict(scope=None), "needs_info"), (dict(scope="other"), "unsupported")):
            with self.subTest(update=update):
                result = self.evaluate(**update)
                self.assertEqual(result["status"], status)
                self.assertEqual(result["evidence"], [])

    def test_ordinary_visual_service_does_not_inherit_dog_deadlines(self):
        east = self.evaluate(hours=3, services=["visual_assistance"])
        self.assertNotIn("24小时", east["answer"])
        self.assertNotIn("48小时", east["answer"])
        self.assertIn("120分钟", east["answer"])
        self.assertNotIn("申请截止", east["answer"])
        ca = self.evaluate(operator="CA", hours=2, services=["visual_assistance"])
        self.assertIn("2小时", ca["answer"])
        self.assertIn("120分钟", ca["answer"])
        self.assertNotIn("48小时", ca["answer"])

    def test_missing_or_expired_departure_never_gives_current_window(self):
        unknown = self.evaluate(departure_at=None)
        self.assertEqual(unknown["status"], "needs_info")
        expired = self.evaluate(hours=-1)
        self.assertEqual(expired["status"], "needs_info")
        self.assertIn("已过", expired["answer"])

    def test_rail_guide_dog_uses_independent_boarding_rule(self):
        result = self.evaluate(mode="rail", operator="CR", services=["guide_dog"])
        ids = [e["source_id"] for e in result["evidence"]]
        self.assertIn("rail-12306-guide-dog-boarding", ids)
        self.assertNotIn("rail-12306-appointment-time", ids)
        self.assertNotIn("6小时", result["answer"])

    def test_removed_source_withdraws_its_deadline_guidance(self):
        self.sources.pop("air-ceair-domestic-guide-dog")
        result = self.evaluate()
        self.assertEqual(result["status"], "needs_info")
        self.assertNotIn("24小时", result["answer"])
        self.assertIn("核实", result["answer"])

    def test_wrong_service_or_route_metadata_cannot_support_rule(self):
        for field, value in (("service_type", "visual_assistance"), ("route_scope", "mainland_rail")):
            with self.subTest(field=field):
                sources = copy.deepcopy(self.sources)
                sources["air-ceair-domestic-guide-dog"][field] = value
                result = evaluate_leg(dict(id="one", mode="air", operator="MU", marketing_carrier="MU",
                                           scope="mainland_domestic", services=["guide_dog"],
                                           departure_at=(NOW + timedelta(hours=24)).isoformat()), sources, NOW)
                self.assertEqual(result["status"], "needs_info")
                self.assertNotIn("24小时", result["answer"])

    def test_air_materials_and_airport_limits_are_visible_not_only_hidden_in_sources(self):
        east = self.evaluate()
        for phrase in ("两端机场", "一式两份", "检疫", "工作证明", "120分钟"):
            self.assertIn(phrase, east["answer"] + "".join(east["next_steps"]))
        ca = self.evaluate(operator="CA", services=["visual_assistance"], hours=3)
        self.assertIn("数量", ca["answer"])
        self.assertIn("材料", ca["answer"] + "".join(ca["next_steps"]))
        dog = self.evaluate(operator="CA")
        self.assertIn("120分钟", dog["answer"])

    def test_revised_text_cannot_keep_a_withdrawn_deadline_alive(self):
        self.sources["air-ceair-domestic-guide-dog"]["text"] = "旧提前量已撤下，请联系官方核实。"
        result = self.evaluate()
        self.assertNotIn("24小时", result["answer"])
        self.assertEqual(result["status"], "needs_info")

    def test_rail_source_must_still_support_sixty_minute_deadline(self):
        self.sources["rail-12306-appointment-time"]["text"] = "线上预约须在乘车前6小时提出；线下办理时限请向车站核实。"
        result = self.evaluate(mode="rail", operator="CR", hours=2, services=["visual_assistance"])
        self.assertNotIn("60分钟", result["answer"])
        self.assertEqual(result["status"], "needs_info")

    def test_deadline_numbers_cannot_match_a_substring(self):
        self.sources["air-ceair-domestic-guide-dog"]["text"] = "请在起飞前124小时申请。"
        result = self.evaluate()
        self.assertNotIn("24小时", result["answer"])
        self.assertEqual(result["status"], "needs_info")


if __name__ == "__main__":
    unittest.main()
