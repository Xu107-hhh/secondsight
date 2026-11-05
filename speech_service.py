"""Bounded, cancellable DashScope realtime speech; credentials stay on the server."""
import asyncio
import base64
import json
import threading
import time
import uuid
from contextlib import asynccontextmanager, contextmanager
from urllib.parse import urlsplit

from starlette.websockets import WebSocketDisconnect
from starlette.requests import ClientDisconnect
from starlette.responses import StreamingResponse
from websockets.asyncio.client import connect

import realtime_service as realtime


ASR_MODEL = 'qwen3-asr-flash-realtime'
TTS_MODEL = 'qwen3-tts-flash-realtime'
VOICE = 'Serena'
SAMPLE_RATE = 24000
TEXT_LIMIT = 4000
START_TIMEOUT = 10
FINISH_TIMEOUT = 20
ASR_DURATION = 60
ASR_BYTES = 16000 * 2 * ASR_DURATION
FRAME_BYTES = 64 * 1024
TTS_DURATION = 180
TTS_BYTES = 32 * 1024 * 1024
_slots = threading.BoundedSemaphore(8)


class SpeechError(Exception):
    def __init__(self, message='语音服务暂时不可用，请重试。', status_code=502):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def check_request(request):
    error = realtime.configuration_error()
    if error:
        raise SpeechError('语音服务配置需要管理员检查。', 503)
    origin = request.headers.get('origin', '')
    try:
        parsed = urlsplit(origin)
        valid = origin == realtime.PUBLIC_ORIGIN if realtime.PUBLIC_ORIGIN else (
            parsed.scheme in {'http', 'https'} and parsed.netloc.lower() == request.url.netloc.lower()
            and not parsed.path and not parsed.query and not parsed.fragment
        )
    except ValueError:
        valid = False
    if not valid or request.headers.get('sec-fetch-site', 'same-origin') not in {'same-origin', 'none'}:
        raise SpeechError('请从当前页面使用语音。', 403)


@contextmanager
def capacity():
    if not _slots.acquire(blocking=False):
        raise SpeechError('语音服务繁忙，请稍后再试。', 429)
    try:
        yield
    finally:
        _slots.release()


@asynccontextmanager
async def open_upstream(model):
    if realtime.configuration_error():
        raise SpeechError('语音服务配置需要管理员检查。', 503)
    endpoint = (f'wss://{realtime.WORKSPACE_ID}.{realtime.REGION}.maas.aliyuncs.com'
                f'/api-ws/v1/realtime?model={model}')
    async with connect(endpoint, additional_headers={'Authorization': 'Bearer ' + realtime.API_KEY},
                       open_timeout=START_TIMEOUT, close_timeout=1, max_size=512 * 1024,
                       max_queue=8, compression=None, proxy=None) as upstream:
        yield upstream


async def send_event(upstream, kind, **fields):
    await upstream.send(json.dumps({'type': kind, 'event_id': uuid.uuid4().hex, **fields}))


async def receive_event(upstream):
    event = json.loads(await upstream.recv())
    if not isinstance(event, dict) or event.get('type') in {
        'error', 'conversation.item.input_audio_transcription.failed',
    }:
        raise SpeechError()
    return event


async def configure(upstream, settings):
    async with asyncio.timeout(START_TIMEOUT):
        await send_event(upstream, 'session.update', session=settings)
        while (await receive_event(upstream)).get('type') != 'session.updated':
            pass


async def cancel_tasks(*tasks):
    for task in tasks:
        if task is not None and not task.done():
            task.cancel()
    await asyncio.gather(*(task for task in tasks if task is not None), return_exceptions=True)


async def recognize(socket):
    """One manual utterance. The client reader also cancels a pending handshake."""
    # Total bytes are bounded below. Never block this reader on upstream
    # backpressure: it must still see browser disconnects while a send stalls.
    queue = asyncio.Queue(maxsize=2048)

    async def read_client():
        size = 0
        finished = False
        while True:
            message = await socket.receive()
            if message['type'] == 'websocket.disconnect':
                raise WebSocketDisconnect()
            pcm = message.get('bytes')
            if pcm is not None:
                size += len(pcm)
                if finished or not pcm or len(pcm) % 2 or len(pcm) > FRAME_BYTES or size > ASR_BYTES:
                    raise SpeechError('录音格式或时长不正确，请重新录音。', 400)
                queue.put_nowait(pcm)
            else:
                raw = message.get('text', '')
                if len(raw) > 128:
                    raise SpeechError('录音请求格式不正确。', 400)
                try:
                    event = json.loads(raw)
                except ValueError:
                    raise SpeechError('录音请求格式不正确。', 400) from None
                if event != {'type': 'finish'}:
                    raise SpeechError('录音请求格式不正确。', 400)
                if not finished:
                    finished = True
                    queue.put_nowait(None)

    async def exchange():
        async with open_upstream(ASR_MODEL) as upstream:
            await configure(upstream, {'input_audio_format': 'pcm', 'sample_rate': 16000,
                                      'input_audio_transcription': {'language': 'zh'}, 'turn_detection': None})
            await socket.send_json({'type': 'ready'})
            deadline = time.monotonic() + ASR_DURATION + 5
            finished = False
            nonzero = False
            incoming = asyncio.create_task(queue.get())
            response = asyncio.create_task(receive_event(upstream))
            try:
                while True:
                    done, _ = await asyncio.wait({task for task in (incoming, response) if task is not None},
                                                 timeout=max(0, deadline - time.monotonic()),
                                                 return_when=asyncio.FIRST_COMPLETED)
                    if not done:
                        raise SpeechError('语音识别超时，请重新录音。', 504)
                    if incoming in done:
                        pcm = incoming.result()
                        if pcm is None:
                            finished = True
                            if not nonzero:
                                await socket.send_json({'type': 'final', 'text': ''})
                                return
                            deadline = time.monotonic() + FINISH_TIMEOUT
                            await send_event(upstream, 'input_audio_buffer.commit')
                            await send_event(upstream, 'session.finish')
                            incoming = None
                        else:
                            nonzero = nonzero or any(pcm)
                            await send_event(upstream, 'input_audio_buffer.append',
                                             audio=base64.b64encode(pcm).decode('ascii'))
                            incoming = asyncio.create_task(queue.get())
                    if response in done:
                        event = response.result()
                        kind = event.get('type')
                        if kind == 'conversation.item.input_audio_transcription.text':
                            text = event.get('text', '') + event.get('stash', '')
                            if isinstance(text, str) and text:
                                await socket.send_json({'type': 'partial', 'text': text[:4000]})
                        elif kind in {'conversation.item.input_audio_transcription.completed', 'session.finished'}:
                            if not finished:
                                raise SpeechError()
                            text = event.get('transcript', '')
                            if not isinstance(text, str) or len(text) > 4000:
                                raise SpeechError()
                            await socket.send_json({'type': 'final', 'text': text.strip()})
                            return
                        response = asyncio.create_task(receive_event(upstream))
            finally:
                await cancel_tasks(incoming, response)

    with capacity():
        reader = asyncio.create_task(read_client())
        worker = asyncio.create_task(asyncio.wait_for(exchange(), ASR_DURATION + 2 * START_TIMEOUT + FINISH_TIMEOUT))
        try:
            done, _ = await asyncio.wait({reader, worker}, return_when=asyncio.FIRST_COMPLETED)
            # A disconnect or invalid input wins a simultaneous upstream result.
            await (reader if reader in done else worker)
        except (SpeechError, WebSocketDisconnect, asyncio.CancelledError):
            raise
        except Exception:
            raise SpeechError() from None
        finally:
            await cancel_tasks(reader, worker)


async def synthesize(text, *, audio_format='pcm', rate=1.0):
    """Yield audio immediately; only session.finished can complete the stream."""
    try:
        with capacity():
            async with open_upstream(TTS_MODEL) as upstream:
                async with asyncio.timeout(START_TIMEOUT):
                    await configure(upstream, {'voice': VOICE, 'mode': 'commit', 'language_type': 'Chinese',
                                              'response_format': audio_format, 'sample_rate': SAMPLE_RATE,
                                              'speech_rate': rate})
                    await send_event(upstream, 'input_text_buffer.append', text=text)
                    await send_event(upstream, 'input_text_buffer.commit')
                    await send_event(upstream, 'session.finish')
                size = 0
                completed = False
                deadline = time.monotonic() + TTS_DURATION
                while True:
                    event = await asyncio.wait_for(receive_event(upstream),
                                                   min(FINISH_TIMEOUT, max(0, deadline - time.monotonic())))
                    kind = event.get('type')
                    if kind == 'response.audio.delta':
                        chunk = base64.b64decode(event['delta'], validate=True)
                        size += len(chunk)
                        if not chunk or size > TTS_BYTES or (audio_format == 'pcm' and len(chunk) % 2):
                            raise SpeechError()
                        yield chunk
                    elif kind == 'response.done':
                        if event.get('response', {}).get('status') != 'completed':
                            raise SpeechError()
                        completed = True
                    elif kind == 'session.finished':
                        if not size or not completed:
                            raise SpeechError()
                        return
    except SpeechError:
        raise
    except TimeoutError:
        raise SpeechError('语音合成超时，请重试。', 504) from None
    except Exception:
        raise SpeechError() from None


async def until_disconnect(awaitable, request):
    """Cancel setup/legacy synthesis when the HTTP client leaves."""
    async def watch():
        while not await request.is_disconnected():
            await asyncio.sleep(0.05)
    work = asyncio.create_task(awaitable)
    disconnected = asyncio.create_task(watch())
    try:
        done, _ = await asyncio.wait({work, disconnected}, return_when=asyncio.FIRST_COMPLETED)
        if disconnected in done:
            raise SpeechError('连接已取消。', 499)
        return await work
    finally:
        await cancel_tasks(work, disconnected)


class SpeechResponse(StreamingResponse):
    """Always watch disconnects, including while waiting for another audio chunk."""
    def __init__(self, content, *, source, **kwargs):
        super().__init__(content, **kwargs)
        self.source = source

    async def __call__(self, scope, receive, send):
        stream = asyncio.create_task(self.stream_response(send))
        disconnected = asyncio.create_task(self.listen_for_disconnect(receive))
        try:
            # The provider generator is paused during ASGI send. Its own read
            # deadline cannot release capacity when a slow client stops reading.
            async with asyncio.timeout(TTS_DURATION):
                done, _ = await asyncio.wait({stream, disconnected}, return_when=asyncio.FIRST_COMPLETED)
                if stream in done:
                    await stream
        except TimeoutError:
            raise SpeechError('语音传输超时，请重试。', 504) from None
        except OSError:
            raise ClientDisconnect() from None
        finally:
            await cancel_tasks(stream, disconnected)
            await self.body_iterator.aclose()
            await self.source.aclose()
