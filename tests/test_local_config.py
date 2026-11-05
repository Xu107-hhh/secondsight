"""Synthetic workspace exports only; never reads a real API key file."""
import csv
import io
import unittest

from scripts.run_local import parse_config_csv


def config_text(key="synthetic-key", workspace="llm-example", region="cn-beijing"):
    output = io.StringIO()
    host = f"{workspace}.{region}.maas.aliyuncs.com"
    csv.writer(output).writerows([
        ("id", "sample-id"), ("apiKey", key), ("apiHost", host),
        ("openAiCompatible", f"https://{host}/compatible-mode/v1"),
        ("dashScope", f"https://{host}/api/v1"), ("description", "synthetic test"),
        ("workspaceName", "sample"), ("workspaceId", workspace),
    ])
    return output.getvalue()


class LocalConfigTests(unittest.TestCase):
    def test_preserves_full_punctuation_key_and_consistent_region_environment(self):
        key = "  synthetic:key/with+punctuation=and,comma?&!._-" + "x" * 80 + "  "
        for region in ("cn-beijing", "ap-southeast-1"):
            with self.subTest(region=region):
                env = parse_config_csv(config_text(key=key, region=region))
                self.assertEqual(env["DASHSCOPE_API_KEY"], key.strip())
                self.assertEqual(env["DASHSCOPE_WORKSPACE"], "llm-example")
                self.assertEqual(env["REALTIME_WORKSPACE_ID"], "llm-example")
                self.assertEqual(env["DASHSCOPE_REGION"], region)
                self.assertEqual(env["REALTIME_REGION"], region)
                self.assertEqual(env["HOSTED_PREVIEW"], "0")
                self.assertEqual(env["UPSTREAM_PROVIDER"], "dashscope")

    def test_rejects_workspace_or_compatible_host_mismatch_without_echoing_values(self):
        for bad in (config_text().replace("workspaceId,llm-example", "workspaceId,llm-wrong"),
                    config_text().replace("https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                                          "https://llm-other.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"),
                    config_text().replace("apiHost,llm-example", "apiHost,https://@llm-example")):
            with self.subTest(), self.assertRaises(ValueError) as caught:
                parse_config_csv(bad)
            self.assertNotIn("synthetic-key", str(caught.exception))
            self.assertNotIn("llm-wrong", str(caught.exception))
            self.assertNotIn("llm-other", str(caught.exception))

    def test_rejects_duplicate_fields_without_echoing_key(self):
        with self.assertRaises(ValueError) as caught:
            parse_config_csv(config_text() + "apiKey,private-duplicate-key\n")
        self.assertIn("duplicate", str(caught.exception).lower())
        self.assertNotIn("private-duplicate-key", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
