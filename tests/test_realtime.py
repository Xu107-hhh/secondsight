import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
import httpx
from starlette.requests import Request

import server
import realtime_service as realtime


OFFER = b'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n'
ANSWER = OFFER.replace(b'123 2', b'456 2')
HEADERS = {'Content-Type': 'application/sdp', 'Origin': 'http://testserver'}


class ChunkStream(httpx.AsyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


class RealtimeIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        server._hits.clear()
        self.hosted = patch.multiple(server, HOSTED_PREVIEW=True, TRUSTED_PROXY_IPS={'192.0.2.254'})
        self.hosted.start()
        self.addCleanup(self.hosted.stop)
        self.config = patch.multiple(realtime, API_KEY='test-secret', WORKSPACE_ID='ws-test', REGION='cn-beijing',
                                     PUBLIC_ORIGIN='')
        self.config.start()
        self.addCleanup(self.config.stop)
        self.requests = []

        def provider(request):
            self.requests.append(request)
            return httpx.Response(200, content=ANSWER, headers={'Content-Type': 'application/sdp'})

        self.provider = provider
        self.upstream = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: self.provider(request)))
        self.pool = patch.object(server.app.state, 'realtime_client', self.upstream, create=True)
        self.pool.start()
        self.addCleanup(self.pool.stop)
        self.addCleanup(lambda: asyncio.run(self.upstream.aclose()))

    def post(self, body=OFFER, **kwargs):
        return self.client.post('/realtime/session', content=body, headers=kwargs.pop('headers', HEADERS), **kwargs)

    def test_health_reports_configuration_without_contacting_provider(self):
        response = self.client.get('/realtime/health')
        self.assertEqual(response.status_code, 200)
        self.assertIn('configured', response.json())
        self.assertIs(response.json()['configured'], True)
        self.assertEqual(response.json()['model'], 'qwen3.8-omni-flash-realtime')
        self.assertIs(response.json()['connection_tested'], False)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertEqual(self.requests, [])

    def test_unconfigured_session_returns_actionable_error(self):
        with patch.object(realtime, 'WORKSPACE_ID', ''):
            response = self.post()
            health = self.client.get('/realtime/health')
        self.assertEqual(response.status_code, 503)
        self.assertIn('业务空间', response.json()['detail'])
        self.assertIn('基础', response.json()['detail'])
        self.assertEqual(health.json(), {'ok': False, 'configured': False, 'model': realtime.MODEL,
                                         'connection_tested': False})
        self.assertEqual(self.requests, [])

    def test_missing_key_and_invalid_server_config_do_not_send_requests(self):
        for field, value in [('API_KEY', ''), ('REGION', 'https://attacker.invalid'),
                             ('WORKSPACE_ID', 'ws-test.attacker.invalid'), ('WORKSPACE_ID', 'a/b')]:
            with self.subTest(field=field, value=value), patch.object(realtime, field, value):
                self.assertFalse(self.client.get('/realtime/health').json()['configured'])
                self.assertEqual(self.post().status_code, 503)
        self.assertEqual(self.requests, [])

    def test_success_uses_fixed_endpoint_model_key_and_dedicated_pool(self):
        ordinary_pool = SimpleNamespace(stream=AsyncMock(side_effect=AssertionError('Wrong pool')))
        with patch.object(server.app.state, 'model_client', ordinary_pool, create=True):
            response = self.client.post('/realtime/session?model=attacker&url=https://attacker.invalid',
                                        content=OFFER, headers=HEADERS)
        ordinary_pool.stream.assert_not_called()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, ANSWER)
        self.assertEqual(response.headers['content-type'], 'application/sdp')
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertEqual(len(self.requests), 1)
        request = self.requests[0]
        self.assertEqual(str(request.url), 'https://ws-test.cn-beijing.maas.aliyuncs.com/api/v1/webrtc/realtime?model=qwen3.8-omni-flash-realtime')
        self.assertEqual(request.headers['Authorization'], 'Bearer test-secret')
        self.assertEqual(request.headers['Content-Type'], 'application/sdp')
        self.assertEqual(request.content, OFFER)
        self.assertEqual(request.extensions['timeout']['connect'], 5)
        self.assertNotIn('test-secret', response.text)

    def test_missing_pool_also_uses_direct_client_factory(self):
        with patch.object(server.app.state, 'realtime_client', None), patch.object(
            realtime, 'create_client', return_value=self.upstream
        ) as factory:
            self.assertEqual(self.post().status_code, 200)
        factory.assert_called_once_with()
        self.assertEqual(len(self.requests), 1)

    def test_singapore_endpoint_is_supported(self):
        with patch.object(realtime, 'REGION', 'ap-southeast-1'):
            self.assertEqual(self.post().status_code, 200)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.requests[0].url.host, 'ws-test.ap-southeast-1.maas.aliyuncs.com')

    def test_non_sdp_cross_origin_and_malformed_offers_never_reach_provider(self):
        cases = [
            ({'Content-Type': 'text/plain'}, OFFER, 415),
            ({**HEADERS, 'Origin': 'https://attacker.invalid'}, OFFER, 403),
            ({**HEADERS, 'Origin': 'null'}, OFFER, 403),
            ({**HEADERS, 'Sec-Fetch-Site': 'cross-site'}, OFFER, 403),
            (HEADERS, b'', 400),
            (HEADERS, b'private-non-sdp', 400),
            (HEADERS, b'v=0\r\nprivate-non-sdp', 400),
            (HEADERS, OFFER + b'\x00', 400),
            (HEADERS, b'\xff', 400),
            (HEADERS, b'x' * (64 * 1024 + 1), 413),
            ({**HEADERS, 'Content-Length': 'wrong'}, OFFER, 400),
        ]
        for headers, body, status in cases:
            with self.subTest(status=status, headers=headers):
                response = self.post(body, headers=headers)
                self.assertEqual(response.status_code, status)
                self.assertNotIn('private-non-sdp', response.text)
        self.assertEqual(self.requests, [])

    def test_same_host_https_origin_works_behind_tls_terminating_proxy(self):
        response = self.post(headers={**HEADERS, 'Origin': 'https://testserver', 'Sec-Fetch-Site': 'same-origin'})
        self.assertEqual(response.status_code, 200)

    def test_configured_public_origin_survives_proxy_host_rewrite(self):
        public = 'https://candidate.example.com'
        with patch.object(realtime, 'PUBLIC_ORIGIN', public):
            response = self.post(headers={**HEADERS, 'Origin': public, 'Sec-Fetch-Site': 'same-origin'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, ANSWER)
        self.assertEqual(len(self.requests), 1)

    def test_public_origin_rejects_other_origins_downgrade_and_forwarded_spoofing(self):
        public = 'https://candidate.example.com'
        with patch.object(realtime, 'PUBLIC_ORIGIN', public):
            for origin in ['https://evil.example.com', 'http://candidate.example.com', 'https://testserver', None]:
                headers = {'Content-Type': 'application/sdp', 'Sec-Fetch-Site': 'same-origin',
                           'X-Forwarded-Host': 'candidate.example.com', 'X-Forwarded-Proto': 'https',
                           'Forwarded': 'host=candidate.example.com;proto=https'}
                if origin is not None:
                    headers['Origin'] = origin
                with self.subTest(origin=origin):
                    self.assertEqual(self.post(headers=headers).status_code, 403)
        self.assertEqual(self.requests, [])

    def test_invalid_public_origin_configuration_fails_closed(self):
        invalid = ['http://candidate.example.com', 'https://candidate.example.com/path',
                   'https://user@candidate.example.com', 'https://user:pass@candidate.example.com',
                   'https://*.example.com', 'https://candidate.example.com/',
                   'https://candidate.example.com?x=1', 'https://candidate.example.com#fragment',
                   'https://candidate..example.com', 'https://candidate.example.com:99999']
        for public in invalid:
            with self.subTest(public=public), patch.object(realtime, 'PUBLIC_ORIGIN', public):
                self.assertFalse(self.client.get('/realtime/health').json()['configured'])
                self.assertEqual(self.post().status_code, 503)
        self.assertEqual(self.requests, [])

    def test_unconfigured_public_origin_keeps_local_host_rules_and_ignores_forwarded_host(self):
        self.assertEqual(self.post().status_code, 200)
        response = self.post(headers={**HEADERS, 'Origin': 'https://candidate.example.com',
                                    'X-Forwarded-Host': 'candidate.example.com', 'X-Forwarded-Proto': 'https'})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(len(self.requests), 1)

    def test_upstream_failures_are_bounded_safe_and_do_not_follow_redirects(self):
        for upstream_status, expected in [(400, 502), (401, 503), (403, 503), (429, 429), (500, 502), (302, 502)]:
            with self.subTest(upstream_status=upstream_status):
                server._hits.clear()
                self.provider = lambda request: httpx.Response(upstream_status,
                    content=b'private-provider-error test-secret', headers={'Location': 'https://attacker.invalid'})
                response = self.post()
                self.assertEqual(response.status_code, expected)
                self.assertNotIn('test-secret', response.text)
                self.assertNotIn('private-provider-error', response.text)
                self.assertIn(response.headers['x-realtime-error'],
                              {'upstream_auth', 'upstream_busy', 'upstream_rejected'})

    def test_network_errors_are_safe(self):
        for error, expected, code in [(httpx.ReadTimeout('private-provider-error'), 504, 'upstream_timeout'),
                                     (httpx.ConnectTimeout('private-provider-error'), 504, 'upstream_connect_timeout'),
                                     (httpx.ConnectError('private-provider-error'), 502, 'upstream_network')]:
            def fail(request):
                raise error
            self.provider = fail
            with self.assertLogs('secondsight.realtime', level='INFO') as logs:
                response = self.post()
            self.assertEqual(response.status_code, expected)
            self.assertEqual(response.headers['x-realtime-error'], code)
            self.assertNotIn('private-provider-error', response.text)
            self.assertNotIn('private-provider-error', ' '.join(logs.output))
            self.assertNotIn('test-secret', ' '.join(logs.output))

    def test_malformed_or_oversized_upstream_is_rejected_and_stream_closed(self):
        for content, content_type in [(b'private-provider-error', 'application/sdp'),
                                      (ANSWER, 'application/json'),
                                      (b'x' * (64 * 1024 + 1), 'application/sdp'),
                                      (b'\xff', 'application/sdp')]:
            with self.subTest(content_type=content_type, size=len(content)):
                stream = ChunkStream([content[:100], content[100:]])
                self.provider = lambda request: httpx.Response(200, stream=stream, headers={'Content-Type': content_type})
                response = self.post()
                self.assertEqual(response.status_code, 502)
                self.assertTrue(stream.closed)
                self.assertNotIn('private-provider-error', response.text)

    def test_plain_text_answer_is_normalized(self):
        self.provider = lambda request: httpx.Response(200, content=ANSWER.replace(b'\r\n', b'\n').rstrip(),
                                                      headers={'Content-Type': 'text/plain'})
        response = self.post()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, ANSWER)

    def test_session_budget_does_not_use_observation_budget_and_cannot_spoof_peer(self):
        server._hits['observe:global'] = [server.time.monotonic()] * server.OBSERVE_SITE_LIMIT_PER_HOUR
        with patch.object(server, 'REALTIME_CLIENT_LIMIT_PER_HOUR', 1, create=True):
            first = self.post(headers={**HEADERS, 'X-Forwarded-For': '192.0.2.1'})
            second = self.post(headers={**HEADERS, 'X-Forwarded-For': '192.0.2.2'})
        self.assertEqual([first.status_code, second.status_code], [200, 429])
        self.assertEqual(len(self.requests), 1)

    def test_site_session_budget_applies_across_clients(self):
        with patch.object(server, 'REALTIME_SITE_LIMIT_PER_HOUR', 1, create=True), patch.object(
            server, 'TRUSTED_PROXY_IPS', {'testclient'}
        ):
            first = self.post(headers={**HEADERS, 'X-Forwarded-For': '192.0.2.1'})
            second = self.post(headers={**HEADERS, 'X-Forwarded-For': '192.0.2.2'})
        self.assertEqual([first.status_code, second.status_code], [200, 429])

    def test_failed_negotiation_still_consumes_attempt_budget(self):
        self.provider = lambda request: httpx.Response(500)
        with patch.object(server, 'REALTIME_CLIENT_LIMIT_PER_HOUR', 1, create=True):
            self.assertEqual(self.post().status_code, 502)
            self.assertEqual(self.post().status_code, 429)

    def test_successful_handshakes_reach_exact_hosted_client_budget(self):
        statuses = [self.post().status_code for _ in range(7)]
        self.assertEqual(statuses, [200] * 6 + [429])
        self.assertEqual(len(self.requests), 6)

    def test_local_reconnections_ignore_existing_hourly_connection_buckets(self):
        server._hits['realtime:testclient'] = [server.time.monotonic()] * 40
        server._hits['realtime:global'] = [server.time.monotonic()] * 30
        with patch.object(server, 'HOSTED_PREVIEW', False):
            self.assertEqual([self.post().status_code for _ in range(10)], [200] * 10)
        self.assertEqual(len(self.requests), 10)

    def test_hosted_shared_peer_can_use_site_budget_without_trusting_forwarded_ips(self):
        with patch.object(server, 'HOSTED_PREVIEW', True), patch.object(server, 'TRUSTED_PROXY_IPS', set()):
            statuses = [self.post(headers={**HEADERS, 'X-Forwarded-For': f'192.0.2.{i}'}).status_code
                        for i in range(1, 32)]
        self.assertEqual(statuses, [200] * 30 + [429])
        self.assertEqual(len(self.requests), 30)
        self.assertEqual(set(server._hits), {'realtime:testclient', 'realtime:global'})
        self.assertEqual(len(server._hits['realtime:global']), 30)

    def test_hosted_global_budget_still_applies_across_transport_peers(self):
        clients = [TestClient(server.app, client=(f'198.51.100.{i}', 1234)) for i in (1, 2)]
        with patch.object(server, 'HOSTED_PREVIEW', True), patch.object(server, 'TRUSTED_PROXY_IPS', set()):
            statuses = [clients[i % 2].post('/realtime/session', content=OFFER,
                        headers={**HEADERS, 'X-Forwarded-For': f'192.0.2.{i + 1}'}).status_code
                        for i in range(31)]
        self.assertEqual(statuses, [200] * 30 + [429])
        self.assertEqual(len(self.requests), 30)
        self.assertEqual(set(server._hits), {'realtime:198.51.100.1', 'realtime:198.51.100.2', 'realtime:global'})

    def test_hosted_verified_proxy_keeps_six_attempts_per_client(self):
        with patch.object(server, 'HOSTED_PREVIEW', True), patch.object(server, 'TRUSTED_PROXY_IPS', {'testclient'}):
            statuses = [self.post(headers={**HEADERS, 'X-Forwarded-For': '192.0.2.1'}).status_code
                        for _ in range(7)]
            other = self.post(headers={**HEADERS, 'X-Forwarded-For': '192.0.2.2'})
        self.assertEqual(statuses, [200] * 6 + [429])
        self.assertEqual(other.status_code, 200)

    def test_hosted_shared_peer_still_obeys_general_rate_cap(self):
        with patch.object(server, 'HOSTED_PREVIEW', True), patch.object(server, 'TRUSTED_PROXY_IPS', set()), patch.object(
            server, 'RATE_LIMIT_PER_HOUR', 8
        ):
            statuses = [self.post().status_code for _ in range(9)]
        self.assertEqual(statuses, [200] * 8 + [429])
        self.assertEqual(len(self.requests), 8)

    def test_expired_session_budget_is_reclaimed(self):
        server._hits['realtime:testclient'] = [server.time.monotonic() - 3601] * 6
        server._hits['realtime:global'] = [server.time.monotonic() - 3601] * 30
        self.assertEqual(self.post().status_code, 200)


class RealtimeCancellationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.config = patch.multiple(realtime, API_KEY='test-secret', WORKSPACE_ID='ws-test', REGION='cn-beijing',
                                     PUBLIC_ORIGIN='')
        self.config.start()
        self.addCleanup(self.config.stop)
        self.request = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))

    async def test_direct_client_never_loads_system_or_environment_proxy(self):
        # Regression: macOS system proxies are discovered even without *_PROXY
        # variables; the shared model client previously sent TLS into that proxy.
        with patch('httpx._client.get_environment_proxies', side_effect=AssertionError('Proxy lookup')):
            async with realtime.create_client() as client:
                self.assertIsInstance(client, httpx.AsyncClient)

    def slow_stream(self):
        class SlowStream(httpx.AsyncByteStream):
            def __init__(self):
                self.started = asyncio.Event()
                self.closed = False

            async def __aiter__(self):
                self.started.set()
                await asyncio.Event().wait()
                yield b''

            async def aclose(self):
                self.closed = True

        return SlowStream()

    async def test_whole_handshake_timeout_cancels_upstream_and_closes_stream(self):
        stream = self.slow_stream()
        transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=stream,
            headers={'Content-Type': 'application/sdp'}))
        async with httpx.AsyncClient(transport=transport) as client:
            with patch.object(realtime, 'HANDSHAKE_TIMEOUT', 0.02), self.assertRaises(HTTPException) as caught:
                await realtime.negotiate(OFFER, client, self.request)
        self.assertEqual(caught.exception.status_code, 504)
        self.assertTrue(stream.closed)

    async def test_caller_cancellation_propagates_and_closes_upstream(self):
        stream = self.slow_stream()
        transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=stream,
            headers={'Content-Type': 'application/sdp'}))
        async with httpx.AsyncClient(transport=transport) as client:
            task = asyncio.create_task(realtime.negotiate(OFFER, client, self.request))
            await asyncio.wait_for(stream.started.wait(), 1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertTrue(stream.closed)

    async def test_browser_disconnect_cancels_upstream(self):
        stream = self.slow_stream()
        transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=stream,
            headers={'Content-Type': 'application/sdp'}))
        async with httpx.AsyncClient(transport=transport) as client:
            task = asyncio.create_task(realtime.negotiate(OFFER, client, self.request))
            await asyncio.wait_for(stream.started.wait(), 1)
            self.request.is_disconnected.return_value = True
            with self.assertRaises(HTTPException) as caught:
                await asyncio.wait_for(task, 1)
        self.assertEqual(caught.exception.status_code, 499)
        self.assertTrue(stream.closed)

    def body_request(self, receive):
        return Request({'type': 'http', 'method': 'POST', 'path': '/realtime/session', 'scheme': 'http',
                        'server': ('testserver', 80), 'headers': [(b'content-type', b'application/sdp')]}, receive=receive)

    async def test_chunked_body_limit_applies_without_content_length(self):
        chunks = iter([{'type': 'http.request', 'body': b'x' * 40000, 'more_body': True},
                       {'type': 'http.request', 'body': b'x' * 40000, 'more_body': False}])

        async def receive():
            return next(chunks)

        with self.assertRaises(HTTPException) as caught:
            await realtime.read_offer(self.body_request(receive))
        self.assertEqual(caught.exception.status_code, 413)

    async def test_body_timeout_is_bounded(self):
        async def receive():
            await asyncio.Event().wait()

        with patch.object(realtime, 'BODY_TIMEOUT', 0.01), self.assertRaises(HTTPException) as caught:
            await realtime.read_offer(self.body_request(receive))
        self.assertEqual(caught.exception.status_code, 408)

    async def test_disconnect_during_body_upload_is_cancelled(self):
        request = self.body_request(AsyncMock(return_value={'type': 'http.disconnect'}))
        with self.assertRaises(HTTPException) as caught:
            await realtime.read_offer(request)
        self.assertEqual(caught.exception.status_code, 499)


if __name__ == '__main__':
    unittest.main()
