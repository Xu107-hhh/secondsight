import asyncio
import unittest
import io
import wave
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
import httpx
import server


class TaskIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        server._hits.clear()

    def test_health_reports_availability_without_credentials(self):
        with patch.object(server, 'API_KEY', ''), patch.object(
            server, 'find_spec', return_value=object(), create=True
        ):
            response = self.client.get('/task/health')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {'ok': False, 'model': server.MODEL_OVERRIDE or server.TASK_MODEL, 'local_ocr': True})

    def test_missing_ocr_dependencies_are_reported(self):
        with patch.object(server, 'find_spec', return_value=None, create=True):
            response = self.client.get('/task/health')
        self.assertIs(response.json().get('local_ocr'), False)

    def test_hosted_preview_uses_online_reading_even_if_ocr_is_installed(self):
        with patch.object(server, 'HOSTED_PREVIEW', True, create=True), patch.object(
            server, 'recognize_image'
        ) as recognize:
            self.assertIs(self.client.get('/task/health').json().get('local_ocr'), False)
            response = self.client.post('/local-ocr', files={'image': ('photo.png', b'example', 'image/png')})
        self.assertEqual(response.status_code, 503)
        self.assertIn('联网读图', response.json()['detail'])
        recognize.assert_not_called()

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

    def test_hosted_media_share_trusted_peer_logic(self):
        with patch.object(server, 'HOSTED_PREVIEW', True, create=True), patch.object(
            server, 'ASR_ENABLED', True
        ), patch.object(server, 'TTS_ENABLED', True), patch.object(
            server, 'RATE_LIMIT_PER_HOUR', 1
        ):
            for route in ('/asr', '/tts'):
                first = self.client.post(route, json={}, headers={'X-Forwarded-For': '192.0.2.1'})
                second = self.client.post(route, json={}, headers={'X-Forwarded-For': '192.0.2.2'})
                self.assertEqual(first.status_code, 400, route)
                self.assertEqual(second.status_code, 429, route)

    def test_trusted_proxy_chain_cannot_be_spoofed_by_prefix(self):
        with patch.object(server, 'TRUSTED_PROXY_IPS', {'testclient', '10.0.0.1'}), patch.object(
            server, 'RATE_LIMIT_PER_HOUR', 1
        ):
            first = self.client.post('/task/turn', json={'action': 'end'}, headers={
                'X-Forwarded-For': '192.0.2.1, 198.51.100.1, 10.0.0.1'})
            second = self.client.post('/task/turn', json={'action': 'end'}, headers={
                'X-Forwarded-For': '192.0.2.2, 198.51.100.1, 10.0.0.1'})
            third = self.client.post('/task/turn', json={'action': 'end'}, headers={
                'X-Forwarded-For': '198.51.100.2, 10.0.0.1'})
        self.assertEqual([first.status_code, second.status_code, third.status_code], [200, 429, 200])

    def test_hosted_cap_applies_across_routes_and_different_ips(self):
        with patch.object(server, 'HOSTED_PREVIEW', True, create=True), patch.object(
            server, 'HOSTED_RATE_LIMIT_PER_HOUR', 1, create=True
        ), patch.object(server, 'TRUSTED_PROXY_IPS', {'testclient'}), patch.object(
            server, 'API_KEY', 'test-only'
        ), patch.object(server, 'TTS_ENABLED', True), patch.object(
            server.task_service, 'process_turn', AsyncMock(return_value={})
        ) as task, patch.object(server, 'SpeechSynthesizer') as tts:
            first = self.client.post('/task/turn', json={'text': '问一下'}, headers={'X-Forwarded-For': '192.0.2.1'})
            second = self.client.post('/tts', json={'text': '你好'}, headers={'X-Forwarded-For': '192.0.2.2'})
            third = self.client.post('/task/turn', json={'action': 'next', 'text': '继续问'}, headers={'X-Forwarded-For': '192.0.2.3'})
        self.assertEqual([first.status_code, second.status_code, third.status_code], [200, 429, 429])
        task.assert_awaited_once()
        tts.assert_not_called()

    def test_hosted_legacy_model_is_unavailable(self):
        with patch.object(server, 'HOSTED_PREVIEW', True, create=True), patch.object(
            server, 'API_KEY', 'test-only'
        ), patch.object(httpx.AsyncClient, 'post', AsyncMock(return_value=httpx.Response(200, json={}))) as upstream:
            health = self.client.get('/llm')
            response = self.client.post('/llm', json={'model': 'test', 'messages': []})
        self.assertEqual(health.json(), {'ok': False})
        self.assertEqual(response.status_code, 404)
        upstream.assert_not_called()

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

    def test_interactive_qwen_request_disables_default_long_reasoning(self):
        reply = httpx.Response(200, json={'choices': [{'message': {'content': '{"answer":"ok"}'}}]})
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(server, 'PROVIDER', 'dashscope'), patch.object(server, 'TASK_MODEL', 'qwen3.8-flash'), patch.object(server, 'MODEL_OVERRIDE', ''), patch.object(
            httpx.AsyncClient, 'post', AsyncMock(return_value=reply)
        ) as upstream:
            asyncio.run(server.complete_task([{'role': 'user', 'content': 'read this'}]))
        self.assertIs(upstream.call_args.kwargs['json'].get('enable_thinking'), False)

    @staticmethod
    def asr_reply(text):
        return SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[
            SimpleNamespace(message=SimpleNamespace(content=[{'text': text}]))]))

    def test_asr_does_not_supply_vocabulary_that_silent_audio_can_echo(self):
        audio = 'data:audio/wav;base64,UklGRg=='
        with patch.object(server, 'ASR_ENABLED', True), patch.object(server.MultiModalConversation, 'call', return_value=self.asr_reply('助视器')) as upstream:
            response = self.client.post('/asr', json={'audio': audio})
        self.assertEqual(response.status_code, 200)
        messages = upstream.call_args.kwargs['messages']
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0]['role'], 'user')
        self.assertEqual(messages[-1]['content'][0]['audio'], audio)

    def test_asr_rejects_empty_transcription_instead_of_sending_empty_task(self):
        with patch.object(server, 'ASR_ENABLED', True), patch.object(server.MultiModalConversation, 'call', return_value=self.asr_reply('  ')):
            response = self.client.post('/asr', json={'audio': 'data:audio/wav;base64,UklGRg=='})
        self.assertEqual(response.status_code, 422)
        self.assertIn('重录', response.json()['detail'])

    def test_asr_sdk_failure_has_actionable_error_without_upstream_details(self):
        with patch.object(server, 'ASR_ENABLED', True), patch.object(server.MultiModalConversation, 'call', side_effect=RuntimeError('secret upstream detail')):
            response = TestClient(server.app, raise_server_exceptions=False).post('/asr', json={'audio': 'data:audio/wav;base64,UklGRg=='})
        self.assertEqual(response.status_code, 502)
        self.assertIn('重试', response.json()['detail'])
        self.assertNotIn('secret', response.text)

    @staticmethod
    def wav_audio(samples, rate=16000):
        import struct
        stream = io.BytesIO()
        with wave.open(stream, 'wb') as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(rate)
            wav.writeframes(struct.pack('<' + 'h' * len(samples), *samples))
        return stream.getvalue()

    def test_silent_recording_is_rejected_before_cloud_asr(self):
        with patch.object(server, 'ASR_ENABLED', True), patch.object(server.MultiModalConversation, 'call') as upstream:
            response = self.client.post('/asr', content=self.wav_audio([0] * 32000), headers={'Content-Type':'audio/wav'})
        self.assertEqual(response.status_code, 422)
        self.assertIn('声音', response.json()['detail'])
        upstream.assert_not_called()

    def test_short_or_broken_wav_is_rejected_without_cloud_call(self):
        with patch.object(server, 'ASR_ENABLED', True), patch.object(server.MultiModalConversation, 'call') as upstream:
            for content in [b'RIFF-invalid', self.wav_audio([500] * 800)]:
                response = self.client.post('/asr', content=content, headers={'Content-Type':'audio/wav'})
                self.assertEqual(response.status_code, 422)
        upstream.assert_not_called()

    def test_audible_raw_recording_reaches_asr_with_metadata_only_logging(self):
        with patch.object(server, 'ASR_ENABLED', True), patch.object(server.MultiModalConversation, 'call', return_value=self.asr_reply('你好')), self.assertLogs('uvicorn.error', level='INFO') as logs:
            response = self.client.post('/asr', content=self.wav_audio([500, -500] * 8000), headers={'Content-Type':'audio/wav'})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(any('audio_input' in line and 'rms=' in line for line in logs.output))
        self.assertFalse(any('你好' in line or 'data:audio' in line for line in logs.output))


if __name__ == '__main__':
    unittest.main()
