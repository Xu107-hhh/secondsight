const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const speechPath = require.resolve('../web/realtime.js').replace('realtime.js', 'speech.js');
const api = fs.existsSync(speechPath) ? require(speechPath) : {};
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function fixture(overrides = {}) {
  const timers = new Map(); let timerId = 0;
  const clock = { setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn: () => { timers.delete(id); fn(); }, ms }); return id; }, clearTimeout(id) { timers.delete(id); } };
  const track = { stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
  const stream = { getTracks: () => [track] };
  const nodes = [], contexts = [], sockets = [], requests = [];
  const createAudioContext = () => {
    const context = { sampleRate: 48000, currentTime: 0, state: 'running', destination: {}, closed: false,
      audioWorklet: { addModule: overrides.addModule || (async () => {}) }, resume: overrides.resume || (async () => {}), close() { this.closed = true; return Promise.resolve(); },
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; },
      createBuffer(channels, length, rate) { const data = new Float32Array(length); return { duration: length / rate, getChannelData: () => data }; },
      createBufferSource() { const node = { playbackRate: { value: 1 }, connect() {}, disconnect() {}, start(at) { this.startedAt = at; }, stop() { this.stopped = true; }, end() { this.onended?.(); } }; nodes.push(node); return node; },
    }; contexts.push(context); return context;
  };
  const capture = { connected: false, connect() { this.connected = true; }, disconnect() { this.connected = false; },
    port: { postMessage(message) { if (message.type === 'finish') this.onmessage?.({ data: { type: 'flushed' } }); } } };
  const speech = api.createSpeech({ clock, location: { href: 'https://example.test/index.html' },
    getUserMedia: overrides.getUserMedia || (async () => stream), createAudioContext: overrides.createAudioContext || createAudioContext,
    createWorkletNode: () => capture,
    createWebSocket(url) { const socket = { url, sent: [], readyState: 1, bufferedAmount: 0, send(data) { this.sent.push(data); }, close() { this.closed = true; } }; sockets.push(socket); return socket; },
    fetch: overrides.fetch || (async (...args) => { requests.push(args); return overrides.response; }),
  });
  const event = value => sockets[0].onmessage?.({ data: JSON.stringify(value) });
  const samples = value => capture.port.onmessage?.({ data: { type: 'samples', samples: new Float32Array(value) } });
  return { speech, track, stream, sockets, capture, contexts, nodes, requests, timers, event, samples };
}
function audioResponse() {
  let next = deferred(); const reader = { cancelled: false, read() { return next.promise; }, cancel() { this.cancelled = true; return Promise.resolve(); }, releaseLock() {} };
  return { reader, chunk(value) { const old = next; next = deferred(); old.resolve({ value: Uint8Array.from(value), done: false }); },
    end() { next.resolve({ done: true }); }, fail(error) { next.reject(error); },
    response: { ok: true, headers: { get: name => name.toLowerCase() === 'x-audio-sample-rate' ? '24000' : 'application/octet-stream' }, body: { getReader: () => reader } } };
}

test('speech exposes streaming recorder and player', () => {
  assert.equal(typeof api.createSpeech, 'function');
  assert.equal(typeof api.createPcmEncoder, 'function');
});
test('capability detection does not invoke the browser AudioContext getter', () => {
  const prior = global.AudioContext;
  global.AudioContext = class {};
  Object.defineProperty(global.AudioContext.prototype, 'audioWorklet', { get() { throw new Error('Illegal invocation'); } });
  try { assert.doesNotThrow(() => api.createSpeech()); } finally { global.AudioContext = prior; }
});
test('resampling is independent of chunk boundaries at 44.1 and 48 kHz', () => {
  for (const rate of [44100, 48000]) {
    const input = Float32Array.from({ length: rate / 10 }, (_, i) => Math.sin(i / 30));
    const whole = api.createPcmEncoder(rate), split = api.createPcmEncoder(rate);
    const expected = Buffer.concat([Buffer.from(whole.push(input)), Buffer.from(whole.flush())]);
    const parts = [];
    for (let i = 0; i < input.length; i += 127) parts.push(Buffer.from(split.push(input.subarray(i, i + 127))));
    parts.push(Buffer.from(split.flush()));
    assert.deepEqual(Buffer.concat(parts), expected);
    assert.equal(expected.length, 3200);
  }
  const encoder = api.createPcmEncoder(16000);
  assert.deepEqual([...new Uint8Array(encoder.push(new Float32Array([-2, 0, 2])))], [0, 128, 0, 0, 255, 127]);
});
test('capture streams before release; connecting release flushes PCM then one finish', async () => {
  const s = fixture(), partials = [];
  const handle = s.speech.startRecording({ onPartial: value => partials.push(value) }); await handle.ready;
  s.samples([0.5, 0.5, 0.5]); assert.equal(s.sockets[0].sent.length, 0);
  const result = handle.finish(); assert.equal(handle.finish(), result);
  s.event({ type: 'ready' });
  assert.equal(s.sockets[0].url, 'wss://example.test/speech/asr');
  assert.equal(s.sockets[0].sent.filter(value => typeof value !== 'string').length, 1);
  assert.deepEqual(s.sockets[0].sent.filter(value => typeof value === 'string').map(JSON.parse), [{ type: 'finish' }]);
  s.event({ type: 'partial', text: '一' }); s.event({ type: 'final', text: '一杯水' }); s.event({ type: 'final', text: '旧结果' });
  assert.equal(await result, '一杯水'); assert.deepEqual(partials, ['一']);
  assert.equal(s.track.stopped, true); assert.equal(s.contexts[0].closed, true); assert.equal(s.sockets[0].closed, true); assert.equal(s.timers.size, 0);
});
test('ready connection transmits held audio before finish', async () => {
  const s = fixture(), handle = s.speech.startRecording(); await handle.ready;
  s.event({ type: 'ready' }); s.samples([0.5, 0.5, 0.5]);
  assert.equal(s.sockets[0].sent.length, 1); assert.ok(s.sockets[0].sent[0] instanceof ArrayBuffer);
  handle.cancel(); await assert.rejects(handle.finish(), { name: 'AbortError' });
});
test('cancel while permission pending promptly settles and stops a late track', async () => {
  const permission = deferred(), s = fixture({ getUserMedia: () => permission.promise }), controller = new AbortController();
  const handle = s.speech.startRecording({ signal: controller.signal }); controller.abort();
  await assert.rejects(handle.ready, { name: 'AbortError' }); await assert.rejects(handle.finish(), { name: 'AbortError' });
  permission.resolve(s.stream); await tick(); assert.equal(s.track.stopped, true); assert.equal(s.sockets[0].closed, true);
});
test('release while permission pending returns no text and never captures after grant', async () => {
  const permission = deferred(), s = fixture({ getUserMedia: () => permission.promise });
  const handle = s.speech.startRecording(); assert.equal(await handle.finish(), '');
  permission.resolve(s.stream); await tick(); assert.equal(s.track.stopped, true); assert.equal(s.capture.connected, false);
});
test('cancel awaiting final ignores late transcript and releases all timers', async () => {
  const s = fixture(), handle = s.speech.startRecording(); await handle.ready; s.event({ type: 'ready' }); s.samples([1, 1, 1]);
  const result = handle.finish(); handle.cancel(); s.event({ type: 'final', text: '迟到' });
  await assert.rejects(result, { name: 'AbortError' }); assert.equal(s.timers.size, 0);
});
test('ASR ready before permission does not remove the startup deadline', async () => {
  const permission = deferred(), s = fixture({ getUserMedia: () => permission.promise }), handle = s.speech.startRecording();
  s.event({ type: 'ready' }); const timeout = [...s.timers.values()].find(timer => timer.ms === 15000);
  assert.ok(timeout); timeout.fn(); await assert.rejects(handle.ready, /超时/);
  permission.resolve(s.stream); await tick(); assert.equal(s.track.stopped, true);
});
test('recording ready waits for the audio device to resume', async () => {
  const resumed = deferred(), s = fixture({ resume: () => resumed.promise }), handle = s.speech.startRecording(); let ready = false;
  handle.ready.then(() => { ready = true; }); s.event({ type: 'ready' }); await tick(); assert.equal(ready, false);
  assert.ok([...s.timers.values()].some(timer => timer.ms === 15000)); resumed.resolve(); await handle.ready; assert.equal(ready, true);
  handle.cancel();
});
test('finish waits for worklet tail before committing and rejects duplicate late capture', async () => {
  const s = fixture(), handle = s.speech.startRecording(); await handle.ready; s.event({ type: 'ready' });
  s.capture.port.postMessage = () => {};
  const result = handle.finish(); assert.equal(s.sockets[0].sent.length, 0);
  s.samples([0.25, 0.25, 0.25]); const captureMessage = s.capture.port.onmessage;
  captureMessage({ data: { type: 'flushed' } }); captureMessage({ data: { type: 'samples', samples: new Float32Array([1, 1, 1]) } });
  assert.equal(s.sockets[0].sent.length, 2); s.event({ type: 'final', text: '尾音' }); assert.equal(await result, '尾音');
});
test('cancel during worklet module loading closes capture resources without attaching later', async () => {
  const module = deferred(), s = fixture({ addModule: () => module.promise }), handle = s.speech.startRecording(); await tick(); handle.cancel();
  await assert.rejects(handle.ready, { name: 'AbortError' }); module.resolve(); await tick();
  assert.equal(s.track.stopped, true); assert.equal(s.capture.connected, false); assert.equal(s.contexts[0].closed, true);
});
test('already aborted recording does not ask permission or create audio/socket resources', async () => {
  let calls = 0; const s = fixture({ getUserMedia: async () => { calls++; } }), controller = new AbortController(); controller.abort();
  const handle = s.speech.startRecording({ signal: controller.signal }); await assert.rejects(handle.ready, { name: 'AbortError' });
  assert.equal(calls, 0); assert.equal(s.contexts.length, 0); assert.equal(s.sockets.length, 0);
});
test('ASR errors reject and bounded startup audio cannot grow forever', async () => {
  const s = fixture(), handle = s.speech.startRecording(); await handle.ready;
  s.samples(new Float32Array(48000 * 9));
  await assert.rejects(handle.finish(), /连接|缓冲|网络/); assert.equal(s.track.stopped, true);
  const failure = fixture(), failed = failure.speech.startRecording(); await failed.ready;
  failure.event({ type: 'error', message: '语音暂不可用' }); await assert.rejects(failed.finish(), /语音暂不可用/);
});
test('TTS starts after a 20ms frame, preserves odd bytes, and waits for audible playback end', async () => {
  const audio = audioResponse(), s = fixture({ response: audio.response }); let started = 0, done = false;
  const playing = s.speech.speak('你好', { rate: 1.25, onStart: () => started++ }).then(() => { done = true; }); await tick();
  audio.chunk([0, 64, 0]); await tick(); assert.equal(s.nodes.length, 0);
  audio.chunk([128, ...new Array(956).fill(0)]); await tick(); assert.equal(s.nodes.length, 1);
  assert.ok(Math.abs(s.nodes[0].buffer.getChannelData()[0] - 0.425) < 0.00001);
  assert.ok(Math.abs(s.nodes[0].buffer.getChannelData()[1] + 0.85) < 0.00001);
  assert.equal(s.nodes[0].playbackRate.value, 1.25); assert.equal(started, 0);
  s.contexts[0].currentTime = 1;
  for (const timer of [...s.timers.values()].filter(item => item.ms <= 50)) timer.fn();
  assert.equal(started, 1); audio.end(); await tick(); assert.equal(done, false);
  s.nodes.forEach(node => node.end()); await playing; assert.equal(s.contexts[0].closed, true);
  assert.equal(s.requests[0][0], '/speech/tts'); assert.deepEqual(JSON.parse(s.requests[0][1].body), { text: '你好' });
});
test('TTS abort stops queued sources and blocks late chunks', async () => {
  const audio = audioResponse(), s = fixture({ response: audio.response }), controller = new AbortController();
  const playing = s.speech.speak('你好', { signal: controller.signal }); await tick();
  audio.chunk(new Uint8Array(960).fill(1)); await tick(); assert.equal(s.nodes.length, 1);
  controller.abort(); await assert.rejects(playing, { name: 'AbortError' });
  audio.chunk([0, 4]); await tick(); assert.equal(s.nodes.length, 1); assert.ok(s.nodes.every(node => node.stopped));
  assert.equal(audio.reader.cancelled, true); assert.equal(s.contexts[0].closed, true); assert.equal(s.timers.size, 0);
});

test('TTS explains quota and connection failures without reading provider error details', async () => {
  for (const [status, expected] of [[429, /本小时.*上限/], [403, /刷新/], [502, /暂不可用/]]) {
    const s = fixture({ response: { ok: false, status, body: {} } });
    await assert.rejects(s.speech.speak('你好'), error => error.status === status && expected.test(error.message));
    assert.equal(s.nodes.length, 0);
  }
});

test('a prepared stream is reused without a duplicate synthesis request', async () => {
  const audio = audioResponse(), s = fixture({ response: audio.response }), controller = new AbortController();
  assert.equal(typeof s.speech.prepare, 'function');
  const preparedResponse = s.speech.prepare('下一段', { signal: controller.signal });
  const playing = s.speech.speak('下一段', { signal: controller.signal, preparedResponse }); await tick();
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0][1].signal, controller.signal);
  audio.chunk(new Uint8Array(960).fill(1)); await tick(); audio.end(); await tick();
  s.nodes.forEach(node => node.end()); await playing;
});
test('TTS abort before a delayed response never schedules audio', async () => {
  const response = deferred(), audio = audioResponse(), s = fixture({ fetch: () => response.promise }), controller = new AbortController();
  const playing = s.speech.speak('你好', { signal: controller.signal }); controller.abort();
  await assert.rejects(playing, { name: 'AbortError' }); response.resolve(audio.response); await tick();
  assert.equal(s.nodes.length, 0); assert.equal(audio.reader.cancelled, true);
});
test('gesture-prepared output context survives playback and abort; dispose closes it', async () => {
  const audio = audioResponse(), s = fixture({ response: audio.response }), controller = new AbortController();
  s.speech.preparePlayback(); assert.equal(s.contexts.length, 1);
  const playing = s.speech.speak('你好', { signal: controller.signal }); await tick();
  audio.chunk(new Uint8Array(960).fill(1)); await tick(); controller.abort(); await assert.rejects(playing, { name: 'AbortError' });
  assert.equal(s.contexts.length, 1); assert.equal(s.contexts[0].closed, false);
  assert.ok(s.nodes.every(node => node.stopped)); s.speech.dispose(); assert.equal(s.contexts[0].closed, true);
});
test('TTS abort before scheduled start never reports playback starting', async () => {
  const audio = audioResponse(), s = fixture({ response: audio.response }), controller = new AbortController(); let started = 0;
  const playing = s.speech.speak('你好', { signal: controller.signal, onStart: () => started++ }); await tick();
  audio.chunk(new Uint8Array(960).fill(1)); await tick(); const timers = [...s.timers.values()].filter(timer => timer.ms <= 50);
  controller.abort(); await assert.rejects(playing, { name: 'AbortError' }); s.contexts[0].currentTime = 1;
  timers.forEach(timer => timer.fn()); assert.equal(started, 0);
});
test('a stalled TTS stream fails promptly and cancels pending reads', async () => {
  const audio = audioResponse(), s = fixture({ response: audio.response }), playing = s.speech.speak('你好'); await tick();
  const timeout = [...s.timers.values()].find(timer => timer.ms === 20000); assert.ok(timeout); timeout.fn();
  await assert.rejects(playing, /超时/); assert.equal(audio.reader.cancelled, true);
});
test('truncated TTS and malformed odd final byte reject and silence queued playback', async () => {
  for (const failure of ['read', 'odd']) {
    const audio = audioResponse(), s = fixture({ response: audio.response }), playing = s.speech.speak('你好'); await tick();
    audio.chunk([...new Uint8Array(960).fill(1), 3]); await tick();
    if (failure === 'read') audio.fail(new Error('incomplete stream')); else audio.end();
    await assert.rejects(playing); assert.ok(s.nodes.every(node => node.stopped)); assert.equal(s.contexts[0].closed, true);
  }
});

test('TTS flushes a short final frame once, while abort discards buffered speech', async () => {
  const audio = audioResponse(), s = fixture({ response: audio.response });
  const playing = s.speech.speak('短句'); await tick();
  audio.chunk([0, 32, 0, 64]); await tick(); assert.equal(s.nodes.length, 0);
  audio.end(); await tick();
  assert.equal(s.nodes.length, 1); assert.equal(s.nodes[0].buffer.getChannelData().length, 2);
  s.nodes[0].end(); await playing;

  const interrupted = audioResponse(), stopped = fixture({ response: interrupted.response }), controller = new AbortController();
  const cancelled = stopped.speech.speak('取消', { signal: controller.signal }); await tick();
  interrupted.chunk([0, 32]); await tick(); controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  interrupted.end(); await tick(); assert.equal(stopped.nodes.length, 0);
});
test('AudioWorklet retains tail samples and flushes once on release', () => {
  let Processor; const posted = [];
  vm.runInNewContext(fs.readFileSync(speechPath.replace('speech.js', 'pcm-capture.js'), 'utf8'), {
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: value => posted.push(value) }; } },
    registerProcessor(name, value) { assert.equal(name, 'secondsight-pcm-capture'); Processor = value; }, Float32Array,
  });
  const processor = new Processor(); processor.process([[new Float32Array([0.2, 0.4]), new Float32Array([0.4, 0.6])]]);
  processor.port.onmessage({ data: { type: 'finish' } }); processor.port.onmessage({ data: { type: 'finish' } });
  assert.equal(posted.length, 2); assert.equal(posted[0].samples.length, 2); assert.ok(Math.abs(posted[0].samples[0] - 0.3) < 1e-6);
  assert.equal(posted[1].type, 'flushed'); assert.equal(processor.process([]), false);
});
