"""Offline guardrails for the curated official evidence catalogue."""

import json
import re
import unittest
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit


CATALOGUE = Path(__file__).resolve().parents[1] / "data" / "sources.json"
FIELDS = {
    "id", "title", "url", "domain", "category", "provider", "region", "model",
    "location", "verified_on", "effective_on", "text",
}
SCOPE_FIELDS = {"service_type", "route_scope"}
TIMING_FIELDS = {"deadline_hours", "deadline_event"}
REQUIRED_IDS = {
    "aid-zoomax-snow12", "aid-zoomax-snow12-ocr-version",
    "aid-zoomax-snow12-manual-specs", "aid-zoomax-snow12-ocr-use",
    "aid-zoomax-luna6", "aid-zoomax-luna6-sound-and-view",
    "aid-ambutech-tip-attachment", "aid-ambutech-storage",
    "rail-12306-eligibility", "rail-12306-appointment-time", "rail-12306-transfer",
    "rail-12306-application-prep", "rail-12306-guide-dog-boarding",
    "air-ceair-visual-assistance", "air-ceair-domestic-guide-dog",
    "air-airchina-visual-assistance", "air-airchina-guide-dog",
    "air-airchina-guide-dog-scope", "air-airchina-cabin-aids",
}
OFFICIAL_HOSTS = {
    "zoomax.com", "ambutech.com", "kyfw.12306.cn", "global.ceair.com",
    "m.airchina.com.cn", "webresource.airchina.com.cn",
}


class SourceCatalogueTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(CATALOGUE.is_file(), "The curated source catalogue is missing")
        self.sources = json.loads(CATALOGUE.read_text(encoding="utf-8"))

    def test_schema_and_unique_ids(self):
        self.assertIsInstance(self.sources, list)
        ids = []
        for source in self.sources:
            with self.subTest(source=source.get("id")):
                self.assertTrue(FIELDS | SCOPE_FIELDS <= set(source))
                self.assertTrue(set(source) <= FIELDS | SCOPE_FIELDS | TIMING_FIELDS)
                self.assertTrue(all(isinstance(source[field], str) for field in FIELDS | SCOPE_FIELDS))
                self.assertRegex(source["id"], r"^[a-z][a-z0-9_-]+$")
                for field in FIELDS - {"model", "effective_on"}:
                    self.assertTrue(source[field].strip(), field)
                ids.append(source["id"])
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(REQUIRED_IDS <= set(ids), REQUIRED_IDS - set(ids))

    def test_every_category_has_an_official_source_with_specific_scope(self):
        self.assertEqual({source["category"] for source in self.sources},
                         {"magnifier", "cane", "rail", "air"})
        for source in self.sources:
            with self.subTest(source=source["id"]):
                parts = urlsplit(source["url"])
                self.assertEqual(parts.scheme, "https")
                self.assertIn(parts.hostname, OFFICIAL_HOSTS)
                self.assertIsNone(parts.username)
                self.assertIsNone(parts.password)
                expected_domain = "aid" if source["category"] in {"magnifier", "cane"} else "travel"
                self.assertEqual(source["domain"], expected_domain)
                if expected_domain == "aid":
                    self.assertTrue(source["model"].strip())
                else:
                    self.assertEqual(source["model"], "")

    def test_verification_and_version_metadata_are_explicit(self):
        for source in self.sources:
            with self.subTest(source=source["id"]):
                verified = date.fromisoformat(source["verified_on"])
                self.assertGreaterEqual(verified, date(2026, 10, 28))
                self.assertLessEqual(verified, date.today())
                if source["id"] == "rail-12306-appointment-time":
                    self.assertEqual(verified, date(2026, 11, 4))
                self.assertTrue(any(version in source["location"] + source["title"]
                                    for version in ("未标版本", "2026年4月版", "V1.5", "V1.4")))
                if source["effective_on"]:
                    date.fromisoformat(source["effective_on"])
                    self.assertIn("生效日期", source["location"])
                if source["provider"] in {"Zoomax", "Ambutech"}:
                    self.assertIn("中文转述", source["location"])
                else:
                    self.assertTrue(any(label in source["location"] for label in ("原文节选", "中文转述")))

    def test_source_text_is_plain_bounded_evidence(self):
        for source in self.sources:
            with self.subTest(source=source["id"]):
                self.assertLessEqual(len(source["text"]), 500)
                self.assertIsNone(re.search(r"<[^>]+>|javascript:|data:text/html", source["text"], re.I))
                self.assertNotIn("100Wh", source["text"])
                self.assertNotIn("160Wh", source["text"])
                self.assertNotIn("所有航空公司", source["text"])

    def test_current_rail_deadlines_and_separate_carrier_rules(self):
        by_id = {source["id"]: source for source in self.sources}
        rail = by_id["rail-12306-appointment-time"]
        self.assertIn("乘车前6小时线上提交申请", rail["text"])
        self.assertIn("不足6小时", rail["text"])
        self.assertIn("列车开车前60分钟", rail["text"])
        self.assertNotIn("2至72", "".join(source["text"] for source in self.sources))
        self.assertIn("24小时", by_id["air-ceair-domestic-guide-dog"]["text"])
        self.assertIn("48（含）小时", by_id["air-airchina-guide-dog"]["text"])
        self.assertNotIn("48", by_id["air-airchina-visual-assistance"]["text"])
        self.assertEqual(by_id["air-ceair-domestic-guide-dog"]["provider"], "中国东方航空")
        self.assertEqual(by_id["air-airchina-guide-dog"]["provider"], "中国国际航空")
        self.assertIn("国内", by_id["air-ceair-domestic-guide-dog"]["region"])
        self.assertIn("除安全原因外", by_id["air-airchina-cabin-aids"]["text"])

    def test_product_facts_preserve_the_specific_model(self):
        by_id = {source["id"]: source for source in self.sources}
        snow = by_id["aid-zoomax-snow12"]
        luna = by_id["aid-zoomax-luna6"]
        self.assertEqual(snow["model"], "Snow 12")
        self.assertIn("2.7", snow["text"])
        self.assertIn("OCR/TTS", snow["text"])
        self.assertEqual(luna["model"], "Luna 6")
        self.assertIn("5.5", luna["text"])
        self.assertIn("228", luna["text"])
        self.assertIn("Hook-on", by_id["aid-ambutech-tip-attachment"]["text"])

    def test_snow_reading_function_has_explicit_configuration_and_trial_scope(self):
        by_id = {source["id"]: source for source in self.sources}
        manual = by_id.get("aid-zoomax-snow12-ocr-version")
        self.assertIsNotNone(manual)
        self.assertEqual(manual["model"], "Snow 12")
        self.assertIn("不含OCR", manual["text"])
        self.assertIn("30次", manual["text"])
        self.assertIn("第18", manual["location"])
        self.assertIn("21", manual["location"])
        self.assertIn("经销商", manual["text"])
        self.assertIn("扫码", manual["text"])
        self.assertIn("具体销售", manual["text"])

    def test_migrated_manual_facts_do_not_mix_model_or_weight_scope(self):
        by_id = {source["id"]: source for source in self.sources}
        self.assertTrue(REQUIRED_IDS <= set(by_id), REQUIRED_IDS - set(by_id))
        snow = by_id["aid-zoomax-snow12-manual-specs"]
        for fact in ("1050克", "1230克", "2280克", "未计", "实际销售套装"):
            self.assertIn(fact, snow["text"])
        ocr = by_id["aid-zoomax-snow12-ocr-use"]["text"]
        for fact in ("单栏", "复杂排版", "中文读物"):
            self.assertIn(fact, ocr)
        luna = by_id["aid-zoomax-luna6"]["text"]
        for fact in ("92克", "160×80×11", "超过4小时"):
            self.assertIn(fact, luna)
        sound = by_id["aid-zoomax-luna6-sound-and-view"]["text"]
        self.assertIn("系统声音", sound)
        self.assertIn("无法据此确认", sound)
        self.assertNotIn("30次", sound)

    def test_service_scope_and_deadline_metadata_do_not_turn_checkin_into_application(self):
        expected_deadlines = {
            "rail-12306-appointment-time": (6, "train_departure"),
            "air-ceair-domestic-guide-dog": (24, "flight_departure"),
            "air-airchina-guide-dog": (48, "flight_departure"),
            "air-airchina-visual-assistance": (2, "flight_departure"),
        }
        for source in self.sources:
            with self.subTest(source=source["id"]):
                self.assertIn("service_type", source)
                self.assertIn("route_scope", source)
                if source["domain"] == "aid":
                    self.assertEqual(source["service_type"], "product_information")
                    self.assertEqual(source["route_scope"], "global_product")
                else:
                    self.assertIn(source["service_type"], {"visual_assistance", "guide_dog", "cabin_aids"})
                    self.assertEqual(source["route_scope"], "mainland_rail" if source["category"] == "rail" else "domestic_air")
                if source["id"] in expected_deadlines:
                    hours, event = expected_deadlines[source["id"]]
                    self.assertEqual(source.get("deadline_hours"), hours)
                    self.assertEqual(source.get("deadline_event"), event)
                    self.assertIsInstance(source["deadline_hours"], (int, float))
                else:
                    self.assertFalse(TIMING_FIELDS & set(source))

    def test_air_sources_include_carrier_scope_channels_and_material_boundaries(self):
        by_id = {source["id"]: source for source in self.sources}
        for source_id in ("air-ceair-visual-assistance", "air-ceair-domestic-guide-dog"):
            source = by_id[source_id]
            self.assertIn("实际承运", source["text"])
            self.assertIn("航班号", source["text"])
            self.assertIn("95530", source["text"])
            self.assertIn("机场", source["text"])
        ce_visual = by_id["air-ceair-visual-assistance"]["text"]
        self.assertIn("特殊旅客乘机申请书", ce_visual)
        self.assertIn("一式两份", ce_visual)
        self.assertNotIn("24小时", ce_visual)
        ce_dog = by_id["air-ceair-domestic-guide-dog"]["text"]
        for fact in ("服务性动物运输申请书", "工作证明", "动物检疫合格证明", "不视为服务申请成功"):
            self.assertIn(fact, ce_dog)
        ca_visual = by_id["air-airchina-visual-assistance"]
        self.assertIn("/blnd/", ca_visual["url"])
        for fact in ("实际承运", "航班号", "2小时", "120分钟", "国航热线", "材料"):
            self.assertIn(fact, ca_visual["text"])
        ca_dog = by_id["air-airchina-guide-dog"]["text"]
        for fact in ("国航热线", "身份证明", "检疫证明", "120分钟"):
            self.assertIn(fact, ca_dog)
        ca_scope = by_id["air-airchina-guide-dog-scope"]
        self.assertEqual(ca_scope["service_type"], "guide_dog")
        self.assertIn("首个国航区块", ca_scope["location"])
        self.assertIn("实际承运", ca_scope["text"])
        self.assertIn("没有写必须挂CA航班号", ca_scope["text"])

    def test_rail_dog_boarding_is_separate_from_assistance_booking(self):
        by_id = {source["id"]: source for source in self.sources}
        self.assertIn("rail-12306-guide-dog-boarding", by_id)
        boarding = by_id["rail-12306-guide-dog-boarding"]
        self.assertEqual(boarding["service_type"], "guide_dog")
        self.assertIn("第二十七条", boarding["location"])
        for fact in ("残疾人证", "导盲犬工作证", "动物健康免疫证明", "IGDF", "安全检查"):
            self.assertIn(fact, boarding["text"])
        self.assertNotIn("6小时", boarding["text"])
        self.assertNotIn("24小时", boarding["text"])
        self.assertIn("rail-12306-application-prep", by_id)
        prep = by_id["rail-12306-application-prep"]
        for fact in ("有效车票", "实际乘车站", "车次", "官方入口"):
            self.assertIn(fact, prep["text"])


if __name__ == "__main__":
    unittest.main()
