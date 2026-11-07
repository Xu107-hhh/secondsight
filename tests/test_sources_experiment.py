"""Offline guardrails for the aid knowledge-base experiment catalogue.

Validates experiments/aid-kb/sources-experiment.json against the extended aid
vocabulary (policy-catalog / knowledge-guide / wearable) and asserts the
master catalogue stays an untouched prefix. Also pins the experiment-only
_category routing keywords (experiments/aid-kb/TESTS-ADAPTATION.md §1).
"""

import json
import re
import unittest
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlsplit

from travel_rules import CHINA_TZ
import task_service

ROOT = Path(__file__).resolve().parents[1]
CATALOGUE = ROOT / "experiments" / "aid-kb" / "sources-experiment.json"
MASTER = ROOT / "data" / "sources.json"

FIELDS = {
    "id", "title", "url", "domain", "category", "provider", "region", "model",
    "location", "verified_on", "effective_on", "text",
}
SCOPE_FIELDS = {"service_type", "route_scope"}
OFFICIAL_HOSTS = {
    "zoomax.com", "ambutech.com", "www.svarovsky.cz", "kyfw.12306.cn", "global.ceair.com",
    "m.airchina.com.cn", "webresource.airchina.com.cn",
    "zc.gjzwfw.gov.cn", "www.mee.gov.cn",
    "dx.doi.org", "fuju.bdpf.org.cn", "openstd.samr.gov.cn",
    "www.fjsx.gov.cn", "www.news.cn", "www.shdpf.org.cn",
}
AID_CATEGORIES_WITH_MODEL = {"magnifier", "cane", "wearable"}
AID_CATEGORIES_GENERIC = {"policy-catalog", "knowledge-guide"}
BANNED_TEXT = ("100Wh", "160Wh", "所有航空公司")


class ExperimentCatalogueTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(CATALOGUE.is_file(), "experiment catalogue missing")
        self.sources = json.loads(CATALOGUE.read_text(encoding="utf-8"))
        self.master = json.loads(MASTER.read_text(encoding="utf-8"))
        self.master_ids = {entry["id"] for entry in self.master}

    def test_master_catalogue_is_untouched_prefix(self):
        self.assertGreater(len(self.sources), len(self.master))
        self.assertEqual(self.sources[: len(self.master)], self.master)

    def test_schema_and_unique_ids(self):
        ids = []
        for source in self.sources:
            with self.subTest(source=source.get("id")):
                self.assertTrue(FIELDS | SCOPE_FIELDS <= set(source))
                self.assertTrue(all(isinstance(source[field], str) for field in FIELDS | SCOPE_FIELDS))
                self.assertRegex(source["id"], r"^[a-z][a-z0-9_-]+$")
                for field in FIELDS - {"model", "effective_on"}:
                    self.assertTrue(source[field].strip(), field)
                self.assertLessEqual(len(source["text"]), 500)
                for word in BANNED_TEXT:
                    self.assertNotIn(word, source["text"])
                verified = date.fromisoformat(source["verified_on"])
                self.assertGreaterEqual(verified, date(2026, 10, 28))
                self.assertLessEqual(verified, datetime.now(CHINA_TZ).date())
                if source["effective_on"] and source["id"] not in self.master_ids:
                    self.assertIn("生效日期", source["location"])
                ids.append(source["id"])
        self.assertEqual(len(ids), len(set(ids)))

    def test_extended_categories_hosts_and_domain_coupling(self):
        aid_categories = {source["category"] for source in self.sources if source["domain"] == "aid"}
        self.assertTrue(aid_categories <= AID_CATEGORIES_WITH_MODEL | AID_CATEGORIES_GENERIC)
        self.assertTrue(AID_CATEGORIES_GENERIC <= aid_categories, "experiment buckets missing")
        for source in self.sources:
            with self.subTest(source=source["id"]):
                parts = urlsplit(source["url"])
                self.assertEqual(parts.scheme, "https")
                self.assertIn(parts.hostname, OFFICIAL_HOSTS)
                if source["domain"] == "aid":
                    if source["category"] in AID_CATEGORIES_WITH_MODEL:
                        self.assertTrue(source["model"].strip())
                    else:
                        self.assertEqual(source["model"], "")
                else:
                    self.assertEqual(source["model"], "")


class ExperimentCategoryRoutingTests(unittest.TestCase):
    """Pins the experiment-only aid routing; shopping-flow wording must stay on
    its original routes (no 怎么选/适合 bare keywords)."""

    def test_policy_catalog_routing(self):
        for text in (
            "我是福建的视力残疾人，买一台手持式电子助视器能补多少钱？台式的呢？",
            "我想申请辅具补贴，流程是什么？要去哪评估？",
            "语音血压计和会报时的盲人手表算辅具吗？属于哪一类？",
            "台式电子助视器是国家补贴目录里的吗？最低用几年、要什么评估？",
            "光学助视器具体都有哪些种类？和电子的怎么分？",
        ):
            self.assertEqual(task_service._category(text, "aid"), "policy-catalog", text)

    def test_knowledge_guide_routing(self):
        for text in (
            "电子助视器比放大镜好在哪？贵那么多值吗？",
            "我矫正视力 0.08，看书读报用什么助视器合适？",
            "给孩子上学用，手持电子助视器和台式的怎么选？台式的什么人适合用？",
            "我有一台杂牌的 4.3 寸手持电子助视器，上面只印了 DV-4300，倍率多少？",
        ):
            self.assertEqual(task_service._category(text, "aid"), "knowledge-guide", text)

    def test_wearable_routing(self):
        for text in (
            "Rokid 的无障碍眼镜和天视的助盲眼镜，作为电子助视类辅具多少钱？残联能补吗？",
            "智能眼镜型号是Glass-X，能折叠吗",
        ):
            self.assertEqual(task_service._category(text, "aid"), "wearable", text)

    def test_existing_routes_unchanged(self):
        self.assertEqual(task_service._category("我的 Snow 12 能朗读纸上的字吗？怎么确认我这台开没开这个功能？", "aid"), "magnifier")
        self.assertEqual(task_service._category("帮我配盲杖，多长合适？我身高 175。", "aid"), "cane")
        self.assertEqual(task_service._category("Luna 6 怎么在近看和远看之间切换？", "aid"), "magnifier")
        self.assertEqual(task_service._category("我想选一根结实的盲杖，起身时用它借力，怎么选？", "aid"), "cane")
        # Shopping-flow wording must not be pulled into the new buckets.
        text = "这个辅具型号是U-9，说明写着实体按键，怎么选"
        self.assertNotIn(task_service._category(text, "aid"), {"policy-catalog", "knowledge-guide"})


if __name__ == "__main__":
    unittest.main()
