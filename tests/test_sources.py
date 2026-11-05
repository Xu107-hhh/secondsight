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
OFFICIAL_HOSTS = {
    "zoomax.com", "ambutech.com", "kyfw.12306.cn", "global.ceair.com",
    "m.airchina.com.cn",
}


class SourceCatalogueTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(CATALOGUE.is_file(), "The curated source catalogue is missing")
        self.sources = json.loads(CATALOGUE.read_text(encoding="utf-8"))

    def test_schema_and_unique_ids(self):
        self.assertIsInstance(self.sources, list)
        self.assertGreaterEqual(len(self.sources), 8)
        self.assertLessEqual(len(self.sources), 13)
        ids = []
        for source in self.sources:
            with self.subTest(source=source.get("id")):
                self.assertEqual(set(source), FIELDS)
                self.assertTrue(all(isinstance(value, str) for value in source.values()))
                self.assertRegex(source["id"], r"^[a-z][a-z0-9_-]+$")
                for field in FIELDS - {"model", "effective_on"}:
                    self.assertTrue(source[field].strip(), field)
                ids.append(source["id"])
        self.assertEqual(len(ids), len(set(ids)))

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
                expected_date = {"aid-zoomax-snow12-ocr-version": date(2026, 11, 1),
                                 "rail-12306-appointment-time": date(2026, 11, 4),
                                 "rail-12306-eligibility": date(2026, 11, 2)}.get(source["id"], date(2026, 10, 28))
                self.assertEqual(date.fromisoformat(source["verified_on"]), expected_date)
                self.assertTrue(any(version in source["location"] for version in ("未标版本", "2026年4月版", "V1.5")))
                if source["effective_on"]:
                    date.fromisoformat(source["effective_on"])
                    self.assertIn("生效日期", source["location"])
                if source["provider"] in {"Zoomax", "Ambutech"}:
                    self.assertIn("中文转述", source["location"])
                else:
                    self.assertIn("原文节选", source["location"])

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
        self.assertIn("第21", manual["location"])


if __name__ == "__main__":
    unittest.main()
