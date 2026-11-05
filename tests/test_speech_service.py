import asyncio
import base64
import importlib.util
import json
import unittest
from contextlib import asynccontextmanager
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from starlette.requests import Request, ClientDisconnect

import server
import realtime_service as realtime


class Provider:
    def __init__(self, events=None):
        self.events = asyncio.Queue()
        self.sent = []
        self.closed = False
        self.results = events if events is not None else [
            {'type': 'conversation.item.input_audio_transcription.completed', 'transcript': '读一下'},
            {'type': 'session.finished'},
        ]

    async def send(self, raw):
        event = json.loads(raw)
        self.sent.append(event)
        if event['type'] == 'session.update':
            await self.events.put({'type': 'session.updated'})
        if event['type'] == 'session.finish':
            for result in self.results:
                await self.events.put(result)

    async def recv(self):
        event = await self.events.get()
        if isinstance(event, Exception):
            raise event
        return json.dumps(event)


class SpeechTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(importlib.util.find_spec('speech_service'), 'streaming speech module is missing')
        import speech_service
        self.speech = speech_service
        self.client = TestClient(server.app)
        server._hits.clear()
        self.config = patch.multiple(realtime, API_KEY='secret-test', WORKSPACE_ID='ws-test',
                                     REGION='cn-beijing', PUBLIC_ORIGIN='')
        self.config.start()
        self.addCleanup(self.config.stop)

    def upstream(self, provider):
        @asynccontextmanager
        async def open_provider(model):
            try:
                yield provider
            finally:
                provider.closed = True
        return patch.object(self.speech, 'open_upstream', open_provider)

    def test_asr_commit_once_final_once_and_close(self):
        provider = Provider()
        with self.upstream(provider):
            with self.client.websocket_connect('/speech/asr', headers={'Origin': 'http://testserver'}) as socket:
                self.assertEqual(socket.receive_json(), {'type': 'ready'})
                socket.send_bytes(b'\x10\x01' * 1600)
                socket.send_json({'type': 'finish'})
                socket.send_json({'type': 'finish'})
                self.assertEqual(socket.receive_json(), {'type': 'final', 'text': '读一下'})
                with self.assertRaises(WebSocketDisconnect):
                    socket.receive_json()
        self.assertTrue(provider.closed)
        kinds = [event['type'] for event in provider.sent]
        self.assertEqual(kinds.count('input_audio_buffer.commit'), 1)
        self.assertEqual(kinds.count('session.finish'), 1)
        settings = provider.sent[0]['session']
        self.assertIsNone(settings['turn_detection'])
        self.assertEqual(settings['sample_rate'], 16000)

    def test_asr_disconnect_closes_provider(self):
        provider = Provider([])
        with self.upstream(provider):
            with self.client.websocket_connect('/speech/asr', headers={'Origin': 'http://testserver'}) as socket:
                self.assertEqual(socket.receive_json()['type'], 'ready')
        self.assertTrue(provider.closed)

    def test_asr_malformed_and_oversized_audio_have_safe_errors(self):
        for message in ('not-json', b'x', b'\x01\x00' * 40000):
            with self.subTest(message_type=type(message).__name__):
                provider = Provider()
                with self.upstream(provider):
                    with self.client.websocket_connect('/speech/asr', headers={'Origin': 'http://testserver'}) as socket:
                        socket.receive_json()
                        socket.send_text(message) if isinstance(message, str) else socket.send_bytes(message)
                        event = socket.receive_json()
                        self.assertEqual(event['type'], 'error')
                        self.assertNotIn('secret-test', str(event))
                self.assertTrue(provider.closed)

    def test_cross_origin_missing_origin_and_forged_proxy_are_rejected(self):
        for headers in ({}, {'Origin': 'https://evil.invalid'},
                        {'Origin': 'https://evil.invalid', 'X-Forwarded-Host': 'evil.invalid'},
                        {'Origin': 'http://testserver', 'Sec-Fetch-Site': 'cross-site'}):
            with self.subTest(headers=headers), self.assertRaises(WebSocketDisconnect):
                with self.client.websocket_connect('/speech/asr', headers=headers):
                    pass
        response = self.client.post('/speech/tts', json={'text': '你好'}, headers={'Origin': 'https://evil.invalid'})
        self.assertEqual(response.status_code, 403)

    def test_tts_pcm_header_fixed_voice_and_failure_before_audio(self):
        pcm = b'\x05\x01' * 200
        provider = Provider([
            {'type': 'response.audio.delta', 'delta': base64.b64encode(pcm).decode()},
            {'type': 'response.done', 'response': {'status': 'completed'}},
            {'type': 'session.finished'},
        ])
        with self.upstream(provider):
            response = self.client.post('/speech/tts', json={'text': '你好'}, headers={'Origin': 'http://testserver'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, pcm)
        self.assertEqual(response.headers['X-Audio-Sample-Rate'], '24000')
        self.assertEqual(provider.sent[0]['session']['voice'], 'Serena')
        self.assertTrue(provider.closed)
        provider = Provider([{'type': 'error', 'error': {'message': 'secret-test'}}])
        with self.upstream(provider):
            response = self.client.post('/speech/tts', json={'text': '你好'}, headers={'Origin': 'http://testserver'})
        self.assertEqual(response.status_code, 502)
        self.assertNotIn('secret-test', response.text)

    def test_stream_yields_before_completion_and_truncation_raises(self):
        async def exercise():
            pcm = b'\x01\x02' * 100
            provider = Provider([{'type': 'response.audio.delta', 'delta': base64.b64encode(pcm).decode()},
                                 RuntimeError('private-upstream')])
            with self.upstream(provider):
                stream = self.speech.synthesize('你好')
                self.assertEqual(await anext(stream), pcm)
                self.assertFalse(provider.closed)
                with self.assertRaises(self.speech.SpeechError):
                    await anext(stream)
            self.assertTrue(provider.closed)
        asyncio.run(exercise())

    def test_stream_cancellation_closes_upstream(self):
        async def exercise():
            provider = Provider([{'type': 'response.audio.delta', 'delta': 'AQI='}])
            with self.upstream(provider):
                stream = self.speech.synthesize('你好')
                await anext(stream)
                await stream.aclose()
            self.assertTrue(provider.closed)
        asyncio.run(exercise())

    def test_asr_disconnect_during_setup_cancels_setup(self):
        provider = Provider()
        async def blocked_configuration(*args):
            await asyncio.Event().wait()
        with self.upstream(provider), patch.object(self.speech, 'configure', blocked_configuration):
            with self.client.websocket_connect('/speech/asr', headers={'Origin': 'http://testserver'}):
                pass
        self.assertTrue(provider.closed)

    def test_asr_disconnect_cancels_a_backpressured_audio_send(self):
        async def exercise():
            provider = Provider()
            original_send = provider.send
            stalled = asyncio.Event()
            incoming = asyncio.Queue()
            async def send(raw):
                if json.loads(raw)['type'] == 'input_audio_buffer.append':
                    stalled.set()
                    await asyncio.Event().wait()
                await original_send(raw)
            provider.send = send
            class Socket:
                async def receive(self):
                    return await incoming.get()
                async def send_json(self, event):
                    if event['type'] == 'ready':
                        incoming.put_nowait({'type': 'websocket.receive', 'bytes': b'\x01\x02'})
            with self.upstream(provider):
                work = asyncio.create_task(self.speech.recognize(Socket()))
                await asyncio.wait_for(stalled.wait(), 0.5)
                for _ in range(20):
                    incoming.put_nowait({'type': 'websocket.receive', 'bytes': b'\x01\x02'})
                incoming.put_nowait({'type': 'websocket.disconnect'})
                with self.assertRaises(WebSocketDisconnect):
                    await asyncio.wait_for(work, 0.5)
            self.assertTrue(provider.closed)
        asyncio.run(exercise())

    def test_asr_silence_and_empty_turn_do_not_commit(self):
        for pcm in (b'', b'\0\0' * 100):
            provider = Provider()
            with self.upstream(provider):
                with self.client.websocket_connect('/speech/asr', headers={'Origin': 'http://testserver'}) as socket:
                    socket.receive_json()
                    if pcm:
                        socket.send_bytes(pcm)
                    socket.send_json({'type': 'finish'})
                    self.assertEqual(socket.receive_json(), {'type': 'final', 'text': ''})
            self.assertNotIn('input_audio_buffer.commit', [event['type'] for event in provider.sent])

    def test_asr_finish_timeout_and_total_audio_bound(self):
        provider = Provider([])
        with self.upstream(provider), patch.object(self.speech, 'FINISH_TIMEOUT', 0.01):
            with self.client.websocket_connect('/speech/asr', headers={'Origin': 'http://testserver'}) as socket:
                socket.receive_json()
                socket.send_bytes(b'\x10\x01' * 100)
                socket.send_json({'type': 'finish'})
                self.assertEqual(socket.receive_json()['type'], 'error')
        self.assertTrue(provider.closed)
        provider = Provider()
        with self.upstream(provider), patch.object(self.speech, 'ASR_BYTES', 100):
            with self.client.websocket_connect('/speech/asr', headers={'Origin': 'http://testserver'}) as socket:
                socket.receive_json()
                socket.send_bytes(b'\x10\x01' * 30)
                socket.send_bytes(b'\x10\x01' * 30)
                self.assertEqual(socket.receive_json()['type'], 'error')
        self.assertTrue(provider.closed)

    def test_tts_rejects_capacity_and_payload_before_upstream(self):
        import threading
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        with patch.object(self.speech, '_slots', slots):
            response = self.client.post('/speech/tts', json={'text': '你好'}, headers={'Origin': 'http://testserver'})
        self.assertEqual(response.status_code, 429)
        for body in ({'text': 'x' * 4001}, {'text': ' '}, ['hello'], {'text': 5}):
            response = self.client.post('/speech/tts', json=body, headers={'Origin': 'http://testserver'})
            self.assertEqual(response.status_code, 400)

    def test_tts_midstream_error_never_returns_successful_response(self):
        provider = Provider([{'type': 'response.audio.delta', 'delta': 'AQI='},
                             {'type': 'error', 'error': {'message': 'private-detail'}}])
        with self.upstream(provider), self.assertRaises(self.speech.SpeechError):
            self.client.post('/speech/tts', json={'text': '你好'}, headers={'Origin': 'http://testserver'})
        self.assertTrue(provider.closed)

    def test_explicit_public_origin_and_invalid_workspace(self):
        provider = Provider()
        with self.upstream(provider), patch.object(realtime, 'PUBLIC_ORIGIN', 'https://candidate.example'):
            with self.client.websocket_connect('/speech/asr', headers={'Origin': 'https://candidate.example'}) as socket:
                self.assertEqual(socket.receive_json()['type'], 'ready')
        with patch.object(realtime, 'WORKSPACE_ID', 'bad.example/secret'):
            response = self.client.post('/speech/tts', json={'text': '你好'}, headers={'Origin': 'http://testserver'})
        self.assertEqual(response.status_code, 503)

    def test_http_disconnect_before_or_after_first_chunk_closes_provider(self):
        async def exercise(fail_on):
            provider = Provider([{'type': 'response.audio.delta', 'delta': 'AQI='}])
            uploaded = False
            async def receive():
                nonlocal uploaded
                if not uploaded:
                    uploaded = True
                    return {'type': 'http.request', 'body': b'{"text":"hello"}', 'more_body': False}
                await asyncio.Event().wait()
            scope = {'type': 'http', 'asgi': {'spec_version': '2.4'}, 'method': 'POST',
                     'scheme': 'http', 'path': '/speech/tts', 'query_string': b'',
                     'headers': [(b'host', b'testserver'), (b'origin', b'http://testserver')],
                     'client': ('127.0.0.1', 1234)}
            async def send(message):
                if message['type'] == fail_on:
                    raise OSError('client left')
            with self.upstream(provider):
                response = await server.speech_tts(Request(scope, receive))
                with self.assertRaises(ClientDisconnect):
                    await response(scope, receive, send)
                self.assertTrue(provider.closed)
        for fail_on in ('http.response.start', 'http.response.body'):
            with self.subTest(fail_on=fail_on):
                asyncio.run(exercise(fail_on))

    def test_configuration_send_is_bounded(self):
        async def exercise():
            provider = Provider()
            async def stalled_send(raw):
                await asyncio.Event().wait()
            provider.send = stalled_send
            with patch.object(self.speech, 'START_TIMEOUT', 0.01):
                started = asyncio.get_running_loop().time()
                with self.assertRaises(TimeoutError):
                    # The outer guard makes the missing inner deadline observable.
                    await asyncio.wait_for(self.speech.configure(provider, {}), 0.1)
                self.assertLess(asyncio.get_running_loop().time() - started, 0.07)
        asyncio.run(exercise())

    def test_stalled_http_send_times_out_and_releases_provider_capacity(self):
        import threading

        async def exercise(stall_on):
            provider = Provider([{'type': 'response.audio.delta', 'delta': 'AQI='}])
            slots = threading.BoundedSemaphore(1)
            stalled = asyncio.Event()
            async def receive():
                await asyncio.Event().wait()
            async def send(message):
                if message['type'] == stall_on:
                    stalled.set()
                    await asyncio.Event().wait()
            with self.upstream(provider), patch.object(self.speech, '_slots', slots), patch.object(
                self.speech, 'TTS_DURATION', 0.01
            ):
                source = self.speech.synthesize('hello')
                first = await anext(source)
                async def audio():
                    yield first
                    async for chunk in source:
                        yield chunk
                response = self.speech.SpeechResponse(audio(), source=source)
                work = asyncio.create_task(response({'type': 'http'}, receive, send))
                try:
                    await asyncio.wait_for(stalled.wait(), 0.5)
                    done, _ = await asyncio.wait({work}, timeout=0.15)
                    self.assertIn(work, done, 'stalled HTTP send exceeded the response deadline')
                    with self.assertRaises(self.speech.SpeechError) as raised:
                        await work
                    self.assertEqual(raised.exception.status_code, 504)
                    self.assertTrue(provider.closed)
                    self.assertTrue(slots.acquire(blocking=False), 'speech capacity was not released')
                    slots.release()
                finally:
                    work.cancel()
                    await asyncio.gather(work, return_exceptions=True)
        for stall_on in ('http.response.start', 'http.response.body'):
            with self.subTest(stall_on=stall_on):
                asyncio.run(exercise(stall_on))

    def test_middleware_never_sends_success_eof_after_partial_failure(self):
        async def exercise():
            provider = Provider([{'type': 'response.audio.delta', 'delta': 'AQI='},
                                 {'type': 'error', 'error': {'message': 'private'}}])
            uploaded = False
            messages = []
            async def receive():
                nonlocal uploaded
                if not uploaded:
                    uploaded = True
                    return {'type': 'http.request', 'body': b'{"text":"hello"}', 'more_body': False}
                await asyncio.Event().wait()
            async def send(message):
                messages.append(message)
            scope = {'type': 'http', 'asgi': {'spec_version': '2.4'}, 'method': 'POST',
                     'scheme': 'http', 'path': '/speech/tts', 'query_string': b'',
                     'headers': [(b'host', b'testserver'), (b'origin', b'http://testserver')],
                     'client': ('127.0.0.1', 1234)}
            with self.upstream(provider), self.assertRaises(self.speech.SpeechError):
                await server.app(scope, receive, send)
            self.assertTrue(any(message.get('body') == b'\x01\x02' for message in messages))
            self.assertFalse(any(message['type'] == 'http.response.body' and not message.get('more_body')
                                 for message in messages))
        asyncio.run(exercise())

    def test_real_http_transport_detects_truncation_and_cancels_provider(self):
        import socket
        import httpx
        import uvicorn

        async def exercise():
            listener = socket.socket()
            listener.bind(('127.0.0.1', 0))
            origin = f'http://127.0.0.1:{listener.getsockname()[1]}'
            host = uvicorn.Server(uvicorn.Config(server.app, log_level='critical', access_log=False,
                                                proxy_headers=False))
            worker = asyncio.create_task(host.serve(sockets=[listener]))
            try:
                async with asyncio.timeout(5):
                    while not host.started:
                        await asyncio.sleep(0.01)
                for fail in (True, False):
                    results = [{'type': 'response.audio.delta', 'delta': 'AQI='}]
                    if fail:
                        results.append({'type': 'error', 'error': {'message': 'private'}})
                    provider = Provider(results)
                    received = bytearray()
                    truncated = False
                    with self.upstream(provider):
                        async with httpx.AsyncClient(timeout=2) as client:
                            try:
                                async with client.stream('POST', origin + '/speech/tts', json={'text': 'hello'},
                                                         headers={'Origin': origin}) as response:
                                    self.assertEqual(response.status_code, 200)
                                    async for chunk in response.aiter_bytes():
                                        received.extend(chunk)
                                        if not fail:
                                            break
                            except httpx.RemoteProtocolError:
                                truncated = True
                        async with asyncio.timeout(1):
                            while not provider.closed:
                                await asyncio.sleep(0.01)
                    self.assertEqual(received, b'\x01\x02')
                    self.assertEqual(truncated, fail)
                    self.assertTrue(provider.closed)
            finally:
                host.should_exit = True
                await worker
                listener.close()
        asyncio.run(exercise())


if __name__ == '__main__':
    unittest.main()
