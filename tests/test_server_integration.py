import asyncio
import unittest
import io
import wave
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
import httpx
import server


class TaskIntegrationTests(unittest.TestCase):
    VISUAL_IMAGE = {'id': 'camera-frame', 'label': '当前画面', 'data_url': 'data:image/jpeg;base64,/9j/dGVzdA=='}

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

    def test_offline_start_does_not_create_a_cloud_client(self):
        with patch.object(server, 'API_KEY', ''), patch.object(httpx, 'AsyncClient') as connection:
            with TestClient(server.app) as client:
                self.assertIs(client.get('/task/health').json()['ok'], False)
            connection.assert_not_called()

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

    def test_workspace_configuration_routes_http_and_sdk_to_the_same_space(self):
        import dashscope
        with patch.object(dashscope, 'set_region') as configure, patch.object(
            dashscope, 'base_compatible_api_url', 'https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
        ):
            endpoint = server.configure_dashscope_workspace('llm-test', 'cn-beijing')
        configure.assert_called_once_with('cn-beijing', workspace_id='llm-test')
        self.assertEqual(endpoint, 'https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions')

    def test_unconfigured_workspace_keeps_legacy_gateway(self):
        import dashscope
        with patch.object(dashscope, 'set_region') as configure:
            self.assertEqual(server.configure_dashscope_workspace('', 'cn-beijing'),
                             'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
        configure.assert_not_called()

    def test_manual_journey_confirmation_does_not_require_cloud_credentials(self):
        with patch.object(server, 'API_KEY', ''), patch.object(
            server.task_service, 'complete', AsyncMock(side_effect=AssertionError('No cloud call expected'))
        ) as complete:
            draft = self.client.post('/task/turn', json={'action': 'travel_draft'})
            self.assertEqual(draft.status_code, 200)
            state = draft.json()['state']
            response = self.client.post('/task/turn', json={
                'state': state, 'travel_update': {'task_id': state['id'], 'base_revision': state['revision'],
                    'upserts': [{'id': 'rail-manual', 'mode': 'rail', 'operator': 'CR',
                                 'scope': 'mainland_domestic', 'services': ['visual_assistance']}], 'remove_ids': []}})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(len(response.json()['journey_view']['legs']), 1)
            complete.assert_not_awaited()

    def test_next_without_steps_accepts_a_real_issued_state_without_upstream(self):
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(
            server.task_service, 'complete', AsyncMock(side_effect=AssertionError('No model call expected'))
        ) as complete:
            greeting = self.client.post('/task/turn', json={'text': '你好'})
            self.assertEqual(greeting.status_code, 200)
            state = greeting.json()['state']
            self.assertTrue(state['signature'])
            self.assertEqual(state['next_steps'], [])
            response = self.client.post('/task/turn', json={'state': state, 'action': 'next', 'text': '', 'images': []})
        self.assertEqual(response.status_code, 200)
        self.assertIn('没有额外的下一步', response.json()['answer'])
        self.assertEqual(response.json()['state'], state)
        self.assertEqual(response.json()['next_steps'], [])
        self.assertEqual(response.json()['meta']['llm_calls'], 0)
        complete.assert_not_awaited()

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
        ) as task, patch.object(server.speech, 'synthesize') as tts:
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

    def test_quick_and_normal_speech_share_provider_rate_and_cache(self):
        self.addCleanup(server._TTS_CACHE.clear)
        server._TTS_CACHE.clear()
        audio = b'N' * 300
        calls = []
        async def synthesize(text, **kwargs):
            calls.append((text, kwargs))
            yield audio
        with patch.object(server, 'TTS_ENABLED', True), patch.object(server.speech, 'synthesize', synthesize):
            url = '/tts?fmt=bin'
            body = {'text': 'A box beside the book.', 'rate': 1.2}
            self.assertEqual(self.client.post(url, json={**body, 'quick': True}).content, audio)
            self.assertEqual(self.client.post(url, json=body).content, audio)
            self.assertEqual(self.client.post(url, json={**body, 'quick': 'true'}).content, audio)
            cached = self.client.post(url, json={**body, 'quick': True})
            self.assertEqual(cached.content, audio)
            self.assertEqual(cached.headers['X-Cached'], '1')
            self.assertEqual(self.client.post(url, json={'text': 'a' * 71, 'quick': True}).content, audio)
            encoded = self.client.post('/tts', json=body).json()
            self.assertTrue(encoded['audio'].startswith('data:audio/mpeg;base64,'))
        self.assertEqual(calls, [(body['text'], {'audio_format': 'mp3', 'rate': 1.2}),
                                 ('a' * 71, {'audio_format': 'mp3', 'rate': 1.0})])

    def test_quick_speech_failure_does_not_switch_voice(self):
        self.addCleanup(server._TTS_CACHE.clear)
        server._TTS_CACHE.clear()
        calls = []
        async def synthesize(text, **kwargs):
            calls.append(text)
            raise server.speech.SpeechError()
            yield b''
        with patch.object(server, 'TTS_ENABLED', True), patch.object(server.speech, 'synthesize', synthesize):
            for text in ('A box on the table.', 'A book on the shelf.'):
                response = self.client.post('/tts?fmt=bin', json={'text': text, 'quick': True})
                self.assertEqual(response.status_code, 502)
        self.assertEqual(len(calls), 2)

    def test_task_errors_are_translated_to_http(self):
        from task_service import TaskError
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(
            server.task_service, 'process_turn', AsyncMock(side_effect=TaskError(502, '模型输出无法解析，请重试'))
        ):
            response = self.client.post('/task/turn', json={'text': '读一下'})
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()['detail'], '模型输出无法解析，请重试')

    def test_visual_reads_one_image_without_task_state_and_reuses_connection(self):
        provider_requests = []

        async def provider_post(client, _url, *, json, headers):
            provider_requests.append((client, json))
            return httpx.Response(200, json={'choices': [{'message': {'content': '{"has_content":true,"text":"型号 A\\n重量 200 g"}'}}]})

        with patch.object(server, 'API_KEY', 'test-only'), patch.object(httpx.AsyncClient, 'post', provider_post), TestClient(server.app) as client:
            for kind in ('read', 'describe', 'observe'):
                response = client.post('/task/visual', json={'kind': kind, 'image': self.VISUAL_IMAGE})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json(), {'text': '型号 A\n重量 200 g', 'has_content': True})
        for connection, payload in provider_requests:
            self.assertIs(connection, provider_requests[0][0])
            parts = [part for message in payload['messages'] if isinstance(message['content'], list) for part in message['content']]
            self.assertEqual([p['image_url']['url'] for p in parts if p['type'] == 'image_url'], [self.VISUAL_IMAGE['data_url']])
            self.assertLess(payload['max_tokens'], 4096)

    def test_live_question_uses_one_current_image_and_literal_question(self):
        complete = AsyncMock(return_value='{"has_content":true,"text":"这是一个杯子。"}')
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(server, 'complete_task', complete):
            response = self.client.post('/task/visual', json={'kind': 'question', 'image': self.VISUAL_IMAGE, 'question': '眼前是什么？'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['text'], '这是一个杯子。')
        messages = complete.call_args.args[0]
        self.assertIn('眼前是什么？', messages[-1]['content'][-1]['text'])
        self.assertEqual(messages[-1]['content'][0]['image_url']['url'], self.VISUAL_IMAGE['data_url'])
        self.assertIn('不能', messages[0]['content'])

    def test_visual_validates_single_image_without_echo_or_model_call(self):
        private_input = 'private-input-photo'
        invalid = [
            {'kind': 'travel', 'image': self.VISUAL_IMAGE},
            {'kind': 'observe', 'image': [self.VISUAL_IMAGE]},
            {'kind': 'read', 'image': {**self.VISUAL_IMAGE, 'data_url': private_input}},
            {'kind': 'read', 'image': self.VISUAL_IMAGE, 'state': {}},
        ]
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(httpx.AsyncClient, 'post', AsyncMock()) as upstream:
            for body in invalid:
                response = self.client.post('/task/visual', json=body)
                self.assertEqual(response.status_code, 422, body)
                self.assertNotIn(private_input, response.text)
            upstream.assert_not_awaited()

    def test_visual_distinguishes_empty_content_from_bad_model_output(self):
        def reply(content):
            return httpx.Response(200, json={'choices': [{'message': {'content': content}}]})

        replies = [reply('{"has_content":false,"text":""}'), reply('{"has_content":true,"text":""}')]
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(httpx.AsyncClient, 'post', AsyncMock(side_effect=replies)), TestClient(server.app) as client:
            body = {'kind': 'read', 'image': self.VISUAL_IMAGE}
            empty = client.post('/task/visual', json=body)
            bad = client.post('/task/visual', json=body)
        self.assertEqual(empty.json(), {'text': '', 'has_content': False})
        self.assertEqual(bad.status_code, 502)

    def test_label_check_formats_only_current_visible_label_fields(self):
        cases = [
            ({'visible_text': None, 'shelf_life': None, 'production_date': None, 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '面包 配料 小麦粉', 'shelf_life': None, 'production_date': None, 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '保质期：12个月\n生产日期：2026-10-01', 'shelf_life': '保质期：12个月', 'production_date': '生产日期：2026-10-01', 'expiry_date': None}, '12个月', '2026-10-01'),
            ({'visible_text': '生产日期：2026-10-01', 'shelf_life': None, 'production_date': '生产日期：2026-10-01', 'expiry_date': None}, '没有读到保质期', '2026-10-01'),
            ({'visible_text': '保质期：?个月', 'shelf_life': '保质期：?个月', 'production_date': None, 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '保质期：12', 'shelf_life': '保质期：12', 'production_date': None, 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '生产日期：2026-10-', 'shelf_life': None, 'production_date': '生产日期：2026-10-', 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '生产日期：2026-02-31', 'shelf_life': None, 'production_date': '生产日期：2026-02-31', 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '保质期至2026年11月', 'shelf_life': '保质期至2026年11月', 'production_date': None, 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '保质期：见包装\n生产日期：2026年10月1日', 'shelf_life': '保质期：见包装\n生产日期：2026年10月1日', 'production_date': None, 'expiry_date': None}, '没有读到', None),
            ({'visible_text': '生产日期：见包装\n有效期至2026-10-01', 'shelf_life': None, 'production_date': '生产日期：见包装\n有效期至2026-10-01', 'expiry_date': None}, '没有读到', None),
        ]
        with patch.object(server, 'API_KEY', 'test-only'):
            for content, expected, date in cases:
                with patch.object(server, 'complete_task', AsyncMock(return_value=json.dumps(content))):
                    response = self.client.post('/task/visual', json={'kind': 'label', 'image': self.VISUAL_IMAGE, 'question': '面包保质期多久'})
                self.assertEqual(response.status_code, 200)
                answer = response.json()['text']
                self.assertIn(expected, answer)
                self.assertNotIn('可以吃', answer)
                if date:
                    self.assertIn(date, answer)
                else:
                    self.assertNotRegex(answer, r'\d')

    def test_label_check_rejects_unquoted_or_inferred_date(self):
        content = {'visible_text': '面包', 'shelf_life': '保质期12个月', 'production_date': None, 'expiry_date': None}
        with patch.object(server, 'API_KEY', 'test-only'), patch.object(server, 'complete_task', AsyncMock(return_value=json.dumps(content))):
            response = self.client.post('/task/visual', json={'kind': 'label', 'image': self.VISUAL_IMAGE})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn('12', response.json()['text'])
        self.assertIn('没有读到', response.json()['text'])

    def test_observation_reserves_both_observation_and_shared_hosted_budgets(self):
        reply = httpx.Response(200, json={'choices': [{'message': {'content': '{"has_content":true,"text":"桌面有一个纸盒。"}'}}]})
        body = {'kind': 'observe', 'image': self.VISUAL_IMAGE}

        with patch.object(server, 'HOSTED_PREVIEW', True), patch.object(server, 'HOSTED_RATE_LIMIT_PER_HOUR', 61), patch.object(server, 'TRUSTED_PROXY_IPS', {'testclient'}), patch.object(server, 'API_KEY', 'test-only'), patch.object(httpx.AsyncClient, 'post', AsyncMock(return_value=reply)) as upstream, patch.object(server.task_service, 'process_turn', AsyncMock(return_value={})), TestClient(server.app) as client:
            def observe(peer):
                return client.post('/task/visual', json=body, headers={'X-Forwarded-For': peer}).status_code

            for i in range(1, 6):
                self.assertEqual([observe(f'192.0.2.{i}') for _ in range(13)], [200] * 12 + [429])
            self.assertEqual(observe('192.0.2.6'), 429)
            # A rejected automatic frame cannot burn the last slot for a manual request.
            self.assertEqual(client.post('/task/visual', json={**body, 'kind': 'describe'}).status_code, 200)
            self.assertEqual(client.post('/task/turn', json={'text': '问一下'}).status_code, 429)
            self.assertEqual(upstream.await_count, 61)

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
