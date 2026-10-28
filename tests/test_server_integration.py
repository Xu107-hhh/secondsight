import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
import httpx
import server


class TaskIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        server._hits.clear()

    def test_health_reports_availability_without_credentials(self):
        response = self.client.get('/task/health')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(set(response.json()), {'ok', 'model'})

    def test_unconfigured_service_returns_actionable_503(self):
        with patch.object(server, 'API_KEY', ''):
            response = self.client.post('/task/turn', json={'text': '帮我比较助视器'})
        self.assertEqual(response.status_code, 503)
        self.assertNotIn('sk-', response.text)

    def test_invalid_input_does_not_call_model(self):
        response = self.client.post('/task/turn', json={'text': ['wrong type']})
        self.assertEqual(response.status_code, 422)

    def test_source_catalog_exposes_no_local_paths_or_keys(self):
        response = self.client.get('/task/sources')
        self.assertEqual(response.status_code, 200)
        self.assertIsInstance(response.json(), list)
        self.assertNotIn('api_key', response.text.lower())

    def test_legacy_health_endpoints_are_still_available(self):
        for route in ['/llm', '/asr', '/tts']:
            self.assertEqual(self.client.get(route).status_code, 200)

    def test_general_baseline_can_use_same_output_budget_as_v2(self):
        reply = httpx.Response(200, json={'choices': [{'message': {'content': '{"answer":"ok"}'}}]})
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(
            httpx.AsyncClient, 'post', AsyncMock(return_value=reply)
        ) as upstream:
            response = self.client.post('/llm', json={'model': 'test', 'messages': [], 'max_tokens': 4096})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(upstream.call_args.kwargs['json']['max_tokens'], 4096)

    def test_task_limit_cannot_be_bypassed_with_untrusted_forwarded_header(self):
        with patch.object(server, 'RATE_LIMIT_PER_HOUR', 1):
            statuses = [self.client.post('/task/turn', json={'action': 'end'},
                headers={'X-Forwarded-For': address}).status_code for address in ['ip-1', 'ip-1', 'ip-2']]
        self.assertEqual(statuses, [200, 429, 429])

    def test_task_errors_are_translated_to_http(self):
        from task_service import TaskError
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(
            server.task_service, 'process_turn', AsyncMock(side_effect=TaskError(502, '模型输出无法解析，请重试'))
        ):
            response = self.client.post('/task/turn', json={'text': '读一下'})
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()['detail'], '模型输出无法解析，请重试')

    def test_upstream_timeout_does_not_leak_request(self):
        from task_service import TaskError
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(
            httpx.AsyncClient, 'post', AsyncMock(side_effect=httpx.ReadTimeout('secret upstream body'))
        ):
            with self.assertRaises(TaskError) as caught:
                asyncio.run(server.complete_task([{'role': 'user', 'content': 'hello'}]))
        self.assertEqual(caught.exception.status_code, 504)
        self.assertNotIn('secret', caught.exception.detail)


if __name__ == '__main__':
    unittest.main()
