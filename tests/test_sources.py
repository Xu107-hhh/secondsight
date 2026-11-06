"""Offline guardrails for the curated official evidence catalogue."""

import json
import re
import unittest
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlsplit
from travel_rules import CHINA_TZ


CATALOGUE = Path(__file__).resolve().parents[1] / "data" / "sources.json"
FIELDS = {
    "id", "title", "url", "domain", "category", "provider", "region", "model",
    "location", "verified_on", "effective_on", "text",
}
SCOPE_FIELDS = {"service_type", "route_scope"}
TIMING_FIELDS = {"deadline_hours", "deadline_event"}
PREPARATION_FIELDS = {"preparation_steps"}
AUTHORITY_FIELDS = {"issuer", "document_title", "source_level", "legal_level", "preparation_label"}
GENERAL_IDS = {f"travel-{mode}-preparation" for mode in ("metro", "bus", "taxi", "coach", "ferry", "walk")} | {
    "travel-general-guide-dog", "travel-urban-operation-info"}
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
} | GENERAL_IDS
OFFICIAL_HOSTS = {
    "zoomax.com", "ambutech.com", "www.svarovsky.cz", "kyfw.12306.cn", "global.ceair.com",
    "m.airchina.com.cn", "webresource.airchina.com.cn",
    "zc.gjzwfw.gov.cn", "www.mee.gov.cn",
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
                self.assertTrue(set(source) <= FIELDS | SCOPE_FIELDS | TIMING_FIELDS | PREPARATION_FIELDS | AUTHORITY_FIELDS)
                self.assertTrue(all(isinstance(source[field], str) for field in FIELDS | SCOPE_FIELDS))
                self.assertRegex(source["id"], r"^[a-z][a-z0-9_-]+$")
                for field in FIELDS - {"model", "effective_on"}:
                    self.assertTrue(source[field].strip(), field)
                ids.append(source["id"])
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(REQUIRED_IDS <= set(ids), REQUIRED_IDS - set(ids))

    def test_travel_authority_is_explicit_and_not_inferred_from_republishing_host(self):
        for source in self.sources:
            if source["domain"] != "travel":
                continue
            with self.subTest(source=source["id"]):
                self.assertTrue(AUTHORITY_FIELDS <= set(source))
                self.assertTrue(all(isinstance(source[key], str) and source[key].strip() for key in AUTHORITY_FIELDS))
                self.assertIn(source["source_level"], {"national", "operator", "local"})
                self.assertIn("非原文条款", source["preparation_label"])
                if source["id"] in GENERAL_IDS:
                    self.assertEqual(source["source_level"], "national")
                    self.assertNotEqual(source["issuer"], source["provider"])
                    self.assertNotIn("准备", source["document_title"])
                    if source["id"] == "travel-urban-operation-info":
                        self.assertEqual(source["issuer"], "国务院")
                        self.assertEqual(source["legal_level"], "行政法规")
                    else:
                        self.assertEqual(source["issuer"], "全国人民代表大会常务委员会")
                        self.assertEqual(source["legal_level"], "法律")
                else:
                    self.assertEqual(source["source_level"], "operator")
                    self.assertIn("非法律法规", source["legal_level"])
        rail = next(source for source in self.sources if source["id"] == "rail-12306-guide-dog-boarding")
        self.assertEqual(rail["issuer"], "中国国家铁路集团有限公司")
        self.assertIn("企业运输规则", rail["legal_level"])

    def test_every_category_has_an_official_source_with_specific_scope(self):
        self.assertEqual({source["category"] for source in self.sources},
                         {"magnifier", "cane", "rail", "air", "metro", "bus", "taxi", "coach", "ferry", "walk",
                          "general_transport", "urban_transport"})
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
                self.assertLessEqual(verified, datetime.now(CHINA_TZ).date())
                if source["id"] == "rail-12306-appointment-time":
                    self.assertEqual(verified, date(2026, 11, 4))
                self.assertTrue(any(version in source["location"] + source["title"]
                                    for version in ("未标版本", "2026年4月版", "V1.5", "V1.4", "2023年6月28日通过版本", "第793号")))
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
                    expected_scope = ("mainland_general" if source["id"] in GENERAL_IDS else
                                      "mainland_rail" if source["category"] == "rail" else "domestic_air")
                    self.assertEqual(source["route_scope"], expected_scope)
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

    def test_travel_preparation_steps_are_short_plain_independent_list_items(self):
        for source in self.sources:
            if source["domain"] != "travel":
                continue
            with self.subTest(source=source["id"]):
                steps = source.get("preparation_steps")
                self.assertIsInstance(steps, list)
                self.assertGreaterEqual(len(steps), 1)
                self.assertLessEqual(len(steps), 4)
                for step in steps:
                    self.assertIsInstance(step, str)
                    self.assertTrue(step.strip())
                    self.assertEqual(step, step.strip())
                    self.assertLessEqual(len(step), 100)
                    self.assertNotIn("\n", step)
                    self.assertIsNone(re.search(r"<[^>]+>|https?://|javascript:", step, re.I))
                self.assertEqual(len(steps), len(set(steps)))

    def test_rail_preparation_steps_keep_channels_materials_and_transfer_actions(self):
        by_id = {source["id"]: source for source in self.sources}
        first = by_id["rail-12306-eligibility"]["preparation_steps"][0]
        for fact in ("引导帮扶", "协助乘降", "提出"):
            self.assertIn(fact, first)
        eligibility = "".join(by_id["rail-12306-eligibility"]["preparation_steps"])
        self.assertIn("由铁路确认", eligibility)
        timing = by_id["rail-12306-appointment-time"]["preparation_steps"]
        self.assertTrue(any("6小时" in step and "线上" in step for step in timing))
        self.assertTrue(any(all(fact in step for fact in ("不足6小时", "实际乘车站", "现场", "60分钟"))
                            for step in timing))
        transfer = "".join(by_id["rail-12306-transfer"]["preparation_steps"])
        for fact in ("中转", "每一段", "分别提交"):
            self.assertIn(fact, transfer)
        prep = "".join(by_id["rail-12306-application-prep"]["preparation_steps"])
        for fact in ("有效车票", "实际乘车站", "到站", "车次", "所需服务", "对应旅客类型", "证明材料", "官方入口"):
            self.assertIn(fact, prep)

    def test_rail_dog_preparation_keeps_documents_distinct_from_booking_deadlines(self):
        source = next(source for source in self.sources if source["id"] == "rail-12306-guide-dog-boarding")
        steps = "".join(source["preparation_steps"])
        for fact in ("进站、乘车", "残疾人证", "导盲犬工作证", "动物健康免疫证明", "使用者信息",
                     "公安部门", "残联公章", "IGDF", "安全检查", "协助申请分开核对"):
            self.assertIn(fact, steps)
        self.assertNotRegex(steps, r"(?:6|24|48)小时")

    def test_east_preparation_preserves_scope_dog_consent_and_checkin_distinction(self):
        by_id = {source["id"]: source for source in self.sources}
        for source_id in ("air-ceair-visual-assistance", "air-ceair-domestic-guide-dog"):
            steps = "".join(by_id[source_id]["preparation_steps"])
            with self.subTest(source=source_id):
                for fact in ("国内", "东上航实际承运", "东上航航班号", "机场", "95530", "一式两份", "120分钟"):
                    self.assertIn(fact, steps)
        visual = "".join(by_id["air-ceair-visual-assistance"]["preparation_steps"])
        for fact in ("始发和到达", "特殊旅客乘机申请书", "不是申请截止", "未列"):
            self.assertIn(fact, visual)
        self.assertNotRegex(visual, r"(?:24|48)小时")
        dog = "".join(by_id["air-ceair-domestic-guide-dog"]["preparation_steps"])
        for fact in ("两端机场", "先申请视觉或听觉障碍", "始发地时间", "24小时（含）", "订座时", "事先同意",
                     "服务性动物运输申请书", "有效工作证明", "训练合格证明书", "工作证或身份证",
                     "动物检疫合格证明", "原件", "不等于服务申请成功", "数量"):
            self.assertIn(fact, dog)

    def test_airchina_preparation_preserves_service_limits_and_product_scope(self):
        by_id = {source["id"]: source for source in self.sources}
        visual = "".join(by_id["air-airchina-visual-assistance"]["preparation_steps"])
        for fact in ("国航实际承运", "国航航班号", "国内单段", "直达或经停", "2小时（含）", "国航热线",
                     "120分钟", "分别核对", "未满16周岁", "年满18周岁", "完全民事行为能力", "数量限制",
                     "未单列清单", "不套用服务犬材料", "先取消再重新办理"):
            self.assertIn(fact, visual)
        self.assertNotIn("48小时", visual)
        dog = "".join(by_id["air-airchina-guide-dog"]["preparation_steps"])
        for fact in ("48小时（含）", "国航热线", "普通视障协助不适用", "购票及乘机", "身份证明", "检疫证明",
                     "120分钟", "年满16周岁", "工作衫", "牵引索", "不占座", "不任意跑动", "载运数量", "不等于已获确认"):
            self.assertIn(fact, dog)
        scope = "".join(by_id["air-airchina-guide-dog-scope"]["preparation_steps"])
        for fact in ("国航实际承运", "直达航班（含经停）", "国内单段", "代码共享须另核",
                     "没有要求必须挂CA航班号", "不是官方禁令", "数量限制", "健康、安全、秩序或法规", "可拒绝运输"):
            self.assertIn(fact, scope)
        aids = "".join(by_id["air-airchina-cabin-aids"]["preparation_steps"])
        for fact in ("旅途中随时需要", "小型辅具", "盲杖", "助视器", "除安全原因外", "国航客舱",
                     "没有存放设施或空间", "免费托运"):
            self.assertIn(fact, aids)

    def test_general_transport_sources_distinguish_national_principles_and_local_arrangements(self):
        by_id = {source["id"]: source for source in self.sources}
        for source_id in GENERAL_IDS:
            source = by_id[source_id]
            with self.subTest(source_id=source_id):
                self.assertIn("全国性原则", source["region"])
                self.assertIn("当地", source["region"])
                self.assertEqual(source["route_scope"], "mainland_general")
                self.assertFalse(TIMING_FIELDS & set(source))
                self.assertTrue(source["effective_on"])
                self.assertEqual(urlsplit(source["url"]).hostname,
                                 "www.mee.gov.cn" if source_id == "travel-urban-operation-info" else "zc.gjzwfw.gov.cn")
                self.assertNotRegex("".join(source["preparation_steps"]), r"(?:6|24|48)小时")
        dog = by_id["travel-general-guide-dog"]
        self.assertIn("明显识别装备", "".join(dog["preparation_steps"]))
        self.assertIn("防护措施", dog["text"])
        self.assertIn("不提供", by_id["travel-walk-preparation"]["text"])
        self.assertIn("不能据此推定出租车", by_id["travel-urban-operation-info"]["text"])
        self.assertIn("每艘船", by_id["travel-ferry-preparation"]["text"])


if __name__ == "__main__":
    unittest.main()
