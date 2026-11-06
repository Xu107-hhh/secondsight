const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRealtime } = require('../web/realtime.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const track = kind => ({ kind, enabled: true, readyState: 'live', stop() { this.readyState = 'ended'; }, addEventListener() {} });
const stream = (...tracks) => ({ getTracks: () => tracks, getAudioTracks: () => tracks.filter(t => t.kind === 'audio'), getVideoTracks: () => tracks.filter(t => t.kind === 'video') });
test('native realtime uses the same explicit Serena voice and semantic turn detection', async () => {
  const s = fixture(); await s.ready();
  assert.equal(s.sent[0].session.audio.output.voice, 'Serena');
  assert.equal(s.sent[0].session.turn_detection.type, 'semantic_vad');
});
function fixture(overrides = {}) {
  const mic = track('audio'), camera = track('video'), canvas = track('video');
  const sent = [], replacements = [], states = [], transcripts = [], marks = [], closed = [];
  let timerId = 0; const timers = new Map();
  const clock = { setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn() { timers.delete(id); fn(); }, ms }); return id; }, clearTimeout(id) { timers.delete(id); } };
  const audio = { muted: true, plays: 0, pauses: 0, srcObject: null, play() { this.plays++; return Promise.resolve(); }, pause() { this.pauses++; } };
  const dc = { readyState: 'open', send(value) { sent.push(JSON.parse(value)); }, close() { this.readyState = 'closed'; } };
  const peer = { iceGatheringState: 'complete', connectionState: 'new', localDescription: null, closed: false, senders: [],
    addTrack(t) { const s = { track: t, async replaceTrack(next) { this.track = next; replacements.push(next?.kind || null); }, async getStats() { return new Map([['audio', { type: 'outbound-rtp', kind: 'audio', packetsSent: 1 }]]); } }; this.senders.push(s); return s; },
    createDataChannel(name) { assert.equal(name, 'oai-events'); return dc; }, async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=offer\r\n' }; },
    async setLocalDescription(value) { this.localDescription = value; }, async setRemoteDescription(value) { this.remoteDescription = value; }, close() { this.closed = true; }, ...overrides.peer };
  const requests = [];
  const realtime = (overrides.createRealtime || createRealtime)({
    getUserMedia: overrides.getUserMedia || (async constraints => { requests.push(constraints); return stream(mic, camera); }),
    acquireCamera: overrides.acquireCamera,
    createPeer: overrides.createPeer || (() => peer), createAudio: overrides.createAudio || (() => audio),
    createVideo: overrides.useCanvasVideo ? undefined : () => ({ track: canvas, stream: stream(canvas), stop() { canvas.stop(); } }),
    fetch: overrides.fetch || (async (url, options) => { requests.push([url, options]); return { ok: true, json: async () => ({ ok: true, configured: true }), text: async () => 'v=0\no=answer\n' }; }),
    clock, onState: (...args) => states.push(args), onTranscript: (...args) => { transcripts.push(args); return overrides.onTranscript?.(...args); },
    onSpeechStart: overrides.onSpeechStart,
    onSpeechEnd: overrides.onSpeechEnd,
    onClose: value => closed.push(value), onTiming: (...args) => marks.push(args),
  });
  const event = data => dc.onmessage?.({ data: JSON.stringify(data) });
  const ready = async () => { await realtime.start({ video: {} }); event({ type: 'session.created' }); event({ type: 'session.updated' }); await tick(); };
  return { realtime, mic, camera, canvas, sent, replacements, states, transcripts, marks, peer, dc, audio, requests, closed, timers, event, ready };
}
test('media stays detached until session.created and session.updated; audio RTP precedes video', async () => {
  const s = fixture(); await s.realtime.start({ video: {} });
  assert.equal(s.mic.enabled, false); assert.equal(s.canvas.enabled, false);
  assert.ok(s.peer.senders.every(sender => sender.track === null));
  s.event({ type: 'session.updated' }); await tick();
  assert.ok(s.peer.senders.every(sender => sender.track === null));
  s.event({ type: 'session.created' });
  assert.equal(s.sent[0].type, 'session.update');
  assert.equal(s.sent[0].session.turn_detection.type, 'semantic_vad');
  assert.ok(s.peer.senders.every(sender => sender.track === null));
  s.event({ type: 'session.updated' }); await tick();
  assert.deepEqual(s.replacements, [null, null, 'audio', 'video']);
  assert.equal(s.realtime.state, 'listening');
  assert.equal(s.requests[0].audio.echoCancellation, true);
  assert.equal(s.requests[0].video.facingMode.ideal, 'environment');
  assert.equal(s.requests[0].video.width, undefined); assert.equal(s.requests[0].video.height, undefined);
  assert.equal(s.peer.remoteDescription.sdp, 'v=0\r\no=answer\r\n');
  s.realtime.stop();
});
test('ending while permission is pending stops late camera and mic without creating a session', async () => {
  const pending = deferred(); const s = fixture({ getUserMedia: () => pending.promise });
  const started = s.realtime.start({ video: {} }); await tick(); s.realtime.stop();
  pending.resolve(stream(s.mic, s.camera)); await started;
  assert.equal(s.mic.readyState, 'ended'); assert.equal(s.camera.readyState, 'ended');
  assert.equal(s.peer.localDescription, null); assert.equal(s.realtime.state, 'idle');
});
test('normal end keeps preview but closes microphone, canvas, connection and remote playback', async () => {
  const s = fixture(); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: '描述这个物品。' });
  s.event({ type: 'response.created', response: { id: 'r1' } }); await tick();
  s.realtime.stop({ keepCamera: true });
  assert.equal(s.mic.readyState, 'ended'); assert.equal(s.canvas.readyState, 'ended');
  assert.equal(s.camera.readyState, 'live'); assert.equal(s.peer.closed, true);
  assert.equal(s.dc.readyState, 'closed'); assert.equal(s.audio.srcObject, null); assert.equal(s.audio.muted, true);
  assert.equal(s.timers.size, 0); assert.equal(s.realtime.state, 'idle');
  assert.equal(s.closed.at(-1).cameraStream.getVideoTracks()[0], s.camera);
});
test('interrupt mutes old audio and ignores cancelled transcript until a fresh response', async () => {
  const s = fixture(); await s.ready(); s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么物品？' });
  s.event({ type: 'response.created', response: { id: 'old' } });
  s.event({ type: 'response.audio_transcript.delta', response_id: 'old', delta: '旧回答' });
  s.event({ type: 'input_audio_buffer.speech_started' });
  assert.equal(s.audio.muted, true); assert.equal(s.audio.srcObject, null);
  assert.ok(s.sent.some(e => e.type === 'response.cancel'));
  const count = s.transcripts.length;
  s.event({ type: 'response.audio_transcript.delta', response_id: 'old', delta: '不应出现' });
  s.event({ type: 'response.done', response: { id: 'old' } });
  assert.equal(s.transcripts.length, count); assert.equal(s.audio.muted, true);
  s.event({ type: 'input_audio_buffer.speech_stopped' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: '它是什么颜色？' });
  s.event({ type: 'response.created', response: { id: 'new' } });
  s.event({ type: 'response.audio_transcript.delta', response_id: 'new', delta: '新回答' });
  assert.equal(s.audio.muted, false); assert.equal(s.transcripts.at(-1)[1], '新回答');
  s.realtime.stop();
});
test('late signaling and track events cannot restart a stopped session', async () => {
  const answer = deferred(); const s = fixture({ fetch: async url => url.endsWith('health') ? { ok: true, json: async () => ({ ok: true, configured: true }) } : answer.promise });
  const started = s.realtime.start({ video: {} }); await tick();
  const lateTrack = s.peer.ontrack, lateMessage = s.dc.onmessage;
  s.realtime.stop(); answer.resolve({ ok: true, text: async () => 'v=0\n' }); await started;
  lateTrack({ streams: [stream(track('audio'))] }); lateMessage({ data: JSON.stringify({ type: 'session.created' }) });
  assert.equal(s.audio.plays, 0); assert.equal(s.peer.remoteDescription, undefined); assert.equal(s.sent.length, 0);
});
test('permission rejection and setup timeout return actionable errors and release media', async () => {
  const s = fixture({ getUserMedia: async () => { throw Object.assign(new Error(), { name: 'NotAllowedError' }); } });
  await s.realtime.start({ video: {} });
  assert.equal(s.realtime.state, 'idle'); assert.match(s.states.at(-1)[1], /权限/);
  const timeout = fixture(); await timeout.realtime.start({ video: {} });
  const setupTimer = [...timeout.timers.values()].find(t => t.ms === 25000); setupTimer.fn();
  assert.equal(timeout.realtime.state, 'idle'); assert.equal(timeout.mic.readyState, 'ended');
  assert.match(timeout.states.at(-1)[1], /通道未连通/);
});
test('unacknowledged configuration recovers on the same peer without opening media early', async () => {
  const s = fixture(); await s.realtime.start({ video: {} });
  // The provider delivers session.created on its own "txt" channel.
  const outbound = [], remote = { readyState: 'open', send: raw => outbound.push(JSON.parse(raw)), close() {} };
  s.peer.ondatachannel({ channel: remote });
  const receive = event => remote.onmessage({ data: JSON.stringify(event) });
  receive({ type: 'session.created' }); s.event({ type: 'session.created' });
  for (const delay of [2800, 5000]) {
    const pending = [...s.timers.values()].find(t => t.ms === delay);
    assert.ok(pending, 'missing bounded recovery on the existing connection'); pending.fn();
  }
  assert.equal(s.sent.length, 0);
  assert.equal(outbound.length, 3);
  assert.equal(new Set(outbound.map(event => event.event_id)).size, 3);
  for (const event of outbound) {
    assert.equal(event.type, 'session.update'); assert.deepEqual(event.session, outbound[0].session);
  }
  assert.deepEqual([...s.timers.values()].map(t => t.ms), [25000], 'no extra config retries');
  assert.equal(s.requests.filter(entry => entry[0] === '/realtime/session').length, 1);
  assert.ok(s.peer.senders.every(sender => sender.track === null));
  assert.ok(!s.states.some(([state]) => state === 'listening'));
  receive({ type: 'session.updated', session: outbound[0].session }); await tick();
  receive({ type: 'session.updated', session: outbound[1].session }); await tick();
  assert.deepEqual(s.replacements, [null, null, 'audio', 'video']);
  assert.equal(s.realtime.state, 'listening');
  assert.equal(s.timers.size, 0);
  s.realtime.stop();
});

test('a prompt configuration acknowledgement cancels the retry before enabling user media', async () => {
  const s = fixture(); await s.realtime.start({ video: {} });
  s.event({ type: 'session.created' });
  const pending = [...s.timers.values()].find(t => t.ms === 2800);
  s.event({ type: 'session.updated', session: s.sent[0].session }); await tick();
  pending.fn(); // Even if a cleared timer was already queued in the browser's event loop.
  assert.equal(s.sent.length, 1); assert.equal(s.realtime.state, 'listening');
  assert.equal(s.timers.size, 0); s.realtime.stop();
});

test('late configuration recovery and acknowledgement cannot reopen a superseded session', async () => {
  const next = fixture(); let restarted = false;
  const s = fixture({ createPeer: () => restarted ? next.peer : s.peer,
    getUserMedia: async () => restarted ? stream(next.mic) : stream(s.mic, s.camera) });
  await s.realtime.start({ video: {} });
  s.event({ type: 'session.created' });
  const pending = [...s.timers.values()].find(t => t.ms < 25000), oldMessage = s.dc.onmessage;
  assert.ok(pending, 'missing recovery to cancel');
  s.realtime.stop(); restarted = true; await s.realtime.start({ withVideo: false });
  pending.fn(); oldMessage({data:JSON.stringify({type:'session.updated', session:s.sent[0].session})});
  await tick();
  assert.equal(s.sent.length, 1); assert.equal(next.sent.length, 0);
  assert.ok(next.peer.senders.every(sender => sender.track === null));
  assert.ok(!s.states.some(([state]) => state === 'listening'));
  s.realtime.stop();
});

test('configuration acknowledgement timeout explains the failed stage and releases both tracks', async () => {
  const s = fixture(); await s.realtime.start({ video: {} });
  s.event({ type: 'session.created' });
  [...s.timers.values()].find(t => t.ms === 25000).fn();
  assert.equal(s.realtime.state, 'idle'); assert.ok(s.peer.closed);
  assert.equal(s.mic.readyState, 'ended'); assert.equal(s.camera.readyState, 'ended');
  assert.match(s.states.at(-1)[1], /(?:配置|设置).*确认|确认.*(?:配置|设置)/);
  assert.equal(s.timers.size, 0);
});

test('permission waiting does not consume the network connection timeout', async () => {
  const permission = deferred(), s = fixture({ getUserMedia: () => permission.promise });
  const started = s.realtime.start({ video: {} }); await tick();
  assert.equal(s.timers.size, 0); assert.equal(s.realtime.state, 'connecting');
  permission.resolve(stream(s.mic, s.camera)); await started;
  assert.ok([...s.timers.values()].some(timer => timer.ms === 25000));
  assert.equal(s.realtime.state, 'connecting');
  assert.ok(!s.states.some(([state]) => state === 'listening'));
  s.event({ type: 'session.created' }); s.event({ type: 'session.updated' }); await tick();
  assert.equal(s.realtime.state, 'listening'); assert.equal(s.timers.size, 0);
  s.realtime.stop();
});
for (const [status, code, expected] of [
  [504, 'upstream_connect_timeout', /无法连到实时服务.*检查网络/],
  [504, 'upstream_timeout', /响应超时/],
  [503, 'upstream_auth', /权限验证/],
  [429, 'upstream_busy', /暂时繁忙/],
  [429, null, /本小时实时连接次数已达上限/],
  [502, 'upstream_network', /网络连接失败/],
  [502, 'toString', /实时连接没有成功/],
]) test(`connection failure explains safe category ${code || status} and releases media`, async () => {
  const s = fixture({ fetch: async url => url.endsWith('/health')
    ? { ok: true, json: async () => ({ ok: true, configured: true, connection_tested: false }) }
    : { ok: false, status, headers: { get: () => code },
      json: async () => { throw new Error('Raw response must not be read'); },
      text: async () => '凭据 private-secret v=0' } });
  assert.equal(await s.realtime.start({ video: {} }), false);
  assert.equal(s.realtime.state, 'idle'); assert.match(s.states.at(-1)[1], expected);
  assert.doesNotMatch(s.states.at(-1)[1], /private-secret|v=0|toString/);
  assert.equal(s.peer.remoteDescription, undefined);
  assert.equal(s.mic.readyState, 'ended'); assert.equal(s.camera.readyState, 'ended');
  assert.equal(s.peer.closed, true); assert.equal(s.timers.size, 0);
});
test('configuration check alone never reports an established media connection', async () => {
  const answer = deferred();
  const s = fixture({ fetch: async url => url.endsWith('/health')
    ? { ok: true, json: async () => ({ ok: true, configured: true, connection_tested: false }) }
    : answer.promise });
  const started = s.realtime.start({ video: {} }); await tick();
  assert.equal(s.realtime.state, 'connecting');
  [...s.timers.values()].find(timer => timer.ms === 25000).fn();
  assert.match(s.states.at(-1)[1], /连接超时/);
  assert.ok(!s.states.some(([state]) => state === 'listening'));
  answer.resolve({ ok: true, text: async () => 'v=0\n' }); await started;
  assert.equal(s.realtime.state, 'idle');
});
test('camera or microphone disconnect ends realtime instead of leaving stale connection', async () => {
  const s = fixture(); let ended;
  s.mic.addEventListener = (_, fn) => { ended = fn; };
  await s.ready(); ended();
  assert.equal(s.realtime.state, 'idle'); assert.equal(s.peer.closed, true);
});
test('late ASR from the previous spoken item cannot replace the current turn question', async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'first' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'first' });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'second' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'first', transcript: '旧问题' });
  assert.equal(s.transcripts.length, 0);
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'second' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'second', transcript: '新问题' });
  assert.equal(s.transcripts[0][1], '新问题'); assert.equal(s.transcripts[0][3].itemId, 'second');
  s.realtime.stop();
});
test('stopping while audio stats are pending cannot reattach the video sender', async () => {
  const pending = deferred(), s = fixture();
  await s.realtime.start({ video: {} }); s.peer.senders[0].getStats = () => pending.promise;
  s.event({ type: 'session.created' }); s.event({ type: 'session.updated' }); await tick();
  s.realtime.stop(); pending.resolve(new Map([['a', { type: 'outbound-rtp', kind: 'audio', packetsSent: 2 }]])); await tick();
  assert.deepEqual(s.replacements, [null, null, 'audio']); assert.equal(s.canvas.readyState, 'ended');
});
test('native connection errors do not expose transport internals in the UI', async () => {
  const s = fixture({ peer: { async createOffer() { throw new Error('internal SDP diagnostics'); } } });
  await s.realtime.start({ video: {} });
  assert.match(s.states.at(-1)[1], /请重试/); assert.doesNotMatch(s.states.at(-1)[1], /SDP|diagnostics/);
});
for (const doneFirst of [true, false]) test(`late ordinary ASR regenerates a complete response once, cancellation done first=${doneFirst}`, async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'one' });
  s.event({ type: 'response.created', response: { id: 'r1' } });
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'response.audio_transcript.delta', response_id: 'r1', delta: '这是蓝色杯子。' });
  assert.equal(s.audio.plays, 0); assert.equal(s.audio.muted, true); assert.equal(s.transcripts.length, 0);
  assert.equal(s.sent.filter(event => event.type === 'response.cancel').length, 1);
  if (doneFirst) s.event({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0);
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '这个杯子是什么颜色？' });
  assert.equal(s.audio.plays, 0);
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, doneFirst ? 1 : 0);
  if (!doneFirst) s.event({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  s.event({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '这个杯子是什么颜色？' });
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 1);
  assert.equal(s.transcripts.filter(item => item[0] === 'assistant').length, 0);
  s.event({ type: 'response.created', response: { id: 'r2' } });
  s.event({ type: 'response.audio_transcript.delta', response_id: 'r2', delta: '从头回答：这是蓝色杯子。' });
  assert.equal(s.audio.plays, 1); assert.equal(s.audio.muted, false);
  assert.equal(s.transcripts.at(-1)[1], '从头回答：这是蓝色杯子。'); assert.equal(s.realtime.state, 'speaking');
  s.realtime.stop();
});
for (const asrFirst of [true, false]) test(`specialty handoff closes the turn before audio, ASR first=${asrFirst}`, async () => {
  const s = fixture({ onTranscript(role) { if (role === 'user') { s.realtime.interrupt(); s.realtime.stop({ keepCamera: true }); } } });
  await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'one' });
  const answer = () => {
    s.event({ type: 'response.created', response: { id: 'r1' } });
    s.peer.ontrack({ streams: [stream(track('audio'))] });
    s.event({ type: 'response.audio_transcript.delta', response_id: 'r1', delta: '重量是105克。' });
  };
  if (!asrFirst) { answer(); s.event({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } }); }
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '请读屏幕尺寸和机身重量。' });
  if (asrFirst) answer();
  s.event({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  s.peer.ontrack({ streams: [stream(track('audio'))] }); await tick();
  assert.equal(s.audio.plays, 0); assert.equal(s.audio.muted, true); assert.equal(s.realtime.state, 'idle');
  assert.equal(s.transcripts.filter(item => item[0] === 'assistant').length, 0);
  assert.equal(s.camera.readyState, 'live');
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0);
});

for (const order of ['asr-first', 'response-first', 'done-first']) test(`external transcript claim keeps media live and suppresses model output, ${order}`, async () => {
  const s = fixture({ onTranscript(role) { if (role === 'user') return false; } }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'label' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'label' });
  if (order !== 'asr-first') s.event({ type: 'response.created', response: { id: 'label-answer' } });
  if (order === 'done-first') s.event({ type: 'response.done', response: { id: 'label-answer', status: 'cancelled' } });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '请读净含量。' });
  if (order === 'asr-first') s.event({ type: 'response.created', response: { id: 'label-answer' } });
  for (const type of ['response.text.delta', 'response.audio_transcript.delta', 'response.text.done', 'response.audio_transcript.done']) {
    s.event({ type, response_id: 'label-answer', delta: '105克', transcript: '105克', text: '105克' });
  }
  s.event({ type: 'response.done', response: { id: 'label-answer', status: 'cancelled' } });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '请读净含量。' });
  s.event({ type: 'response.created', response: { id: 'label-answer' } });
  assert.equal(s.transcripts.length, 1); assert.equal(s.transcripts[0][3].itemId, 'label');
  assert.equal(s.audio.plays, 0); assert.equal(s.audio.muted, true); assert.equal(s.audio.srcObject, null);
  assert.equal(s.realtime.active, true); assert.equal(s.peer.closed, false); assert.equal(s.dc.readyState, 'open');
  assert.equal(s.mic.readyState, 'live'); assert.equal(s.camera.readyState, 'live'); assert.equal(s.canvas.readyState, 'live');
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0);
  assert.equal(s.sent.filter(event => event.type === 'response.cancel').length, 1);
  assert.equal(s.timers.size, 0); s.realtime.stop();
});

for (const late of [false, true]) test(`external turn followed by ordinary turn resumes on the same peer, late old creation=${late}`, async () => {
  const starts = [], s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('净含量') ? false : undefined,
    onSpeechStart: value => starts.push(value.itemId) }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'label' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'label' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '净含量是多少？' });
  if (!late) {
    s.event({ type: 'response.created', response: { id: 'label-answer' } });
    s.event({ type: 'response.done', response: { id: 'label-answer', status: 'cancelled' } });
  }
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'normal' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'normal' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'normal', transcript: '这是什么颜色？' });
  if (late) s.event({ type: 'response.created', response: { id: 'label-answer' } });
  s.event({ type: 'response.text.delta', response_id: 'label-answer', delta: '105克' });
  assert.equal(s.audio.plays, 0);
  s.event({ type: 'response.created', response: { id: 'normal-answer' } });
  s.event({ type: 'response.done', response: { id: 'label-answer', status: 'cancelled' } });
  s.event({ type: 'response.created', response: { id: 'label-answer' } });
  s.event({ type: 'response.audio_transcript.delta', response_id: 'normal-answer', delta: '蓝色。' });
  assert.equal(s.audio.plays, 1); assert.equal(s.realtime.state, 'speaking');
  assert.deepEqual(s.transcripts.filter(item => item[0] === 'assistant').map(item => item[1]), ['蓝色。']);
  assert.deepEqual(starts, ['label', 'normal']); assert.equal(s.peer.closed, false);
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0); s.realtime.stop();
});

test('two external turns keep their delayed responses suppressed before an ordinary turn', async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  for (const item of ['label1', 'label2', 'normal']) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript: item === 'normal' ? '什么颜色？' : '读标签。' });
  }
  for (const id of ['label-answer1', 'label-answer2']) {
    s.event({ type: 'response.created', response: { id } });
    s.event({ type: 'response.text.delta', response_id: id, delta: '105克' });
    assert.equal(s.audio.plays, 0);
  }
  s.event({ type: 'response.created', response: { id: 'normal-answer' } });
  for (const id of ['label-answer2', 'label-answer1']) s.event({ type: 'response.done', response: { id, status: 'cancelled' } });
  s.event({ type: 'response.text.done', response_id: 'normal-answer', text: '蓝色。' });
  assert.equal(s.audio.plays, 1); assert.equal(s.transcripts.at(-1)[1], '蓝色。');
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0); s.realtime.stop();
});

for (const skipped of [1, 2]) test(`ordinary turn recovers after ${skipped} externally handled response creations were skipped`, async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  for (let i = 0; i < skipped; i++) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: `label${i}` });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: `label${i}` });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: `label${i}`, transcript: '读标签。' });
  }
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'normal' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'normal' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'normal', transcript: '什么颜色？' });
  for (let i = 0; i < skipped; i++) {
    s.event({ type: 'response.created', response: { id: `ambiguous${i}` } });
    assert.equal(s.audio.plays, 0);
    s.event({ type: 'response.done', response: { id: `ambiguous${i}`, status: 'cancelled' } });
    s.event({ type: 'response.done', response: { id: `ambiguous${i}`, status: 'cancelled' } });
    const recovery = [...s.timers.values()].find(timer => timer.ms === 250); assert.ok(recovery); recovery.fn();
    assert.equal(s.sent.filter(event => event.type === 'response.create').length, i + 1);
  }
  s.event({ type: 'response.created', response: { id: 'fresh' } });
  s.event({ type: 'response.audio_transcript.done', response_id: 'fresh', transcript: '蓝色。' });
  assert.equal(s.audio.plays, 1); assert.equal(s.transcripts.at(-1)[1], '蓝色。');
  assert.equal(s.realtime.active, true); s.realtime.stop();
});

test('a pending regenerated response cannot leak into a new external turn', async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'normal' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'normal' });
  s.event({ type: 'response.created', response: { id: 'early' } });
  s.event({ type: 'response.done', response: { id: 'early', status: 'cancelled' } });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'normal', transcript: '什么颜色？' });
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 1);
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'label' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'label' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '读标签。' });
  for (const id of ['regenerated-old', 'label-answer']) {
    s.event({ type: 'response.created', response: { id } });
    s.event({ type: 'response.text.delta', response_id: id, delta: '105克' });
    s.event({ type: 'response.done', response: { id, status: 'cancelled' } });
  }
  assert.equal(s.audio.plays, 0); assert.equal(s.transcripts.filter(item => item[0] === 'assistant').length, 0);
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 1);
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'next' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'next' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'next', transcript: '什么颜色？' });
  s.event({ type: 'response.created', response: { id: 'next-answer' } });
  assert.equal(s.audio.plays, 1); s.realtime.stop();
});

test('duplicate speech events do not reopen a claimed turn or start an ASR timeout', async () => {
  const starts = [], s = fixture({ onTranscript: role => role === 'user' ? false : undefined,
    onSpeechStart: value => starts.push(value.itemId) }); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'label' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'label' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '读标签。' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'label' });
  assert.equal(s.timers.size, 0);
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'label' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '读标签。' });
  assert.equal(s.transcripts.length, 1); assert.deepEqual(starts, ['label']);
  s.event({ type: 'response.created', response: { id: 'label-answer' } });
  s.event({ type: 'response.done', response: { id: 'label-answer', status: 'cancelled' } });
  assert.equal(s.realtime.active, true); s.realtime.stop();
});

test('stop clears external response ownership and old events cannot affect a restarted peer', async () => {
  const next = fixture(); let restarted = false;
  const s = fixture({ createPeer: () => restarted ? next.peer : s.peer,
    createAudio: () => restarted ? next.audio : s.audio,
    getUserMedia: async () => restarted ? stream(next.mic) : stream(s.mic, s.camera),
    onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'label' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'label' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '读标签。' });
  const oldMessage = s.dc.onmessage, oldTrack = s.peer.ontrack, oldClose = s.dc.onclose;
  s.realtime.stop({ keepCamera: true }); restarted = true;
  await s.realtime.start({ cameraStream: s.closed.at(-1).cameraStream, withVideo: false });
  next.event({ type: 'session.created' }); next.event({ type: 'session.updated' }); await tick();
  next.event({ type: 'input_audio_buffer.speech_started', item_id: 'normal' });
  next.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'normal' });
  next.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'normal', transcript: '什么颜色？' });
  for (const event of [
    { type: 'response.created', response: { id: 'old' } },
    { type: 'response.done', response: { id: 'old', status: 'cancelled' } },
    { type: 'response.audio_transcript.done', response_id: 'old', transcript: '105克' },
    { type: 'input_audio_buffer.speech_started', item_id: 'label' },
  ]) oldMessage({ data: JSON.stringify(event) });
  oldTrack({ streams: [stream(track('audio'))] }); oldClose();
  next.event({ type: 'response.created', response: { id: 'fresh' } });
  next.peer.ontrack({ streams: [stream(track('audio'))] });
  next.event({ type: 'response.text.done', response_id: 'fresh', text: '蓝色。' });
  assert.equal(next.audio.plays, 1); assert.equal(s.audio.plays, 0); assert.equal(s.realtime.active, true);
  assert.deepEqual(s.transcripts.filter(item => item[0] === 'assistant').map(item => item[1]), ['蓝色。']);
  assert.equal(next.sent.filter(event => event.type === 'response.create').length, 0); s.realtime.stop();
});

test('superseded untranscribed input cannot inherit the next ordinary turn approval', async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'old-label' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'old-label' });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'new-normal' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'new-normal' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'new-normal', transcript: '什么颜色？' });
  s.event({ type: 'response.created', response: { id: 'old-label-response' } });
  s.event({ type: 'response.text.done', response_id: 'old-label-response', text: '保质期到2027年1月1日。' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'old-label', transcript: '读标签日期。' });
  assert.equal(s.audio.plays, 0); assert.equal(s.transcripts.filter(item => item[0] === 'assistant').length, 0);
  s.event({ type: 'response.done', response: { id: 'old-label-response', status: 'cancelled' } });
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0);
  s.event({ type: 'response.created', response: { id: 'new-normal-response' } });
  s.event({ type: 'response.text.done', response_id: 'new-normal-response', text: '蓝色。' });
  assert.equal(s.audio.plays, 1); assert.equal(s.transcripts.at(-1)[1], '蓝色。'); s.realtime.stop();
});

for (const fallback of [false, true]) test(`late cancelled response does not duplicate the next automatic answer, fallback sent=${fallback}`, async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  for (const [item, transcript] of [['label', '读标签。'], ['normal', '什么颜色？']]) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript });
  }
  s.event({ type: 'response.created', response: { id: 'label-response' } });
  s.event({ type: 'response.done', response: { id: 'label-response', status: 'cancelled' } });
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0);
  const recovery = [...s.timers.values()].find(timer => timer.ms === 250); assert.ok(recovery);
  if (fallback) recovery.fn();
  s.event({ type: 'response.created', response: { id: 'normal-auto' } });
  s.event({ type: 'response.text.done', response_id: 'normal-auto', text: '蓝色。' });
  s.event({ type: 'response.done', response: { id: 'normal-auto', status: 'completed' } });
  if (fallback) {
    s.event({ type: 'response.created', response: { id: 'normal-manual' } });
    s.event({ type: 'response.text.done', response_id: 'normal-manual', text: '重复的蓝色回答。' });
    s.event({ type: 'response.done', response: { id: 'normal-manual', status: 'cancelled' } });
  } else recovery.fn();
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, fallback ? 1 : 0);
  assert.deepEqual(s.transcripts.filter(item => item[0] === 'assistant').map(item => item[1]), ['蓝色。']);
  assert.equal(s.audio.plays, 1); assert.equal(s.realtime.active, true); s.realtime.stop();
});

test('cancelling a duplicate before either response done returns a delivered turn to listening', async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  for (const [item, transcript] of [['label', '读标签。'], ['normal', '什么颜色？']]) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript });
  }
  s.event({ type: 'response.created', response: { id: 'label-response' } });
  s.event({ type: 'response.done', response: { id: 'label-response', status: 'cancelled' } });
  [...s.timers.values()].find(timer => timer.ms === 250).fn();
  s.event({ type: 'response.created', response: { id: 'normal-auto' } });
  s.event({ type: 'response.text.done', response_id: 'normal-auto', text: '蓝色。' });
  s.event({ type: 'response.created', response: { id: 'normal-manual' } });
  s.event({ type: 'response.done', response: { id: 'normal-auto', status: 'completed' } });
  s.event({ type: 'response.done', response: { id: 'normal-manual', status: 'cancelled' } });
  assert.equal(s.realtime.state, 'listening'); assert.equal(s.audio.muted, true);
  assert.equal(s.realtime.active, true); assert.equal(s.timers.size, 0);
  assert.deepEqual(s.transcripts.filter(item => item[0] === 'assistant').map(item => item[1]), ['蓝色。']);
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 1); s.realtime.stop();
});

test('old speech event duplicates cannot reopen a completed turn and cancel the current answer', async () => {
  const starts = [], ends = [], s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined,
    onSpeechStart: value => starts.push(value.itemId), onSpeechEnd: value => ends.push(value.itemId) }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  for (const [item, transcript] of [['label', '读标签。'], ['normal', '什么颜色？']]) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript });
    s.event({ type: 'response.created', response: { id: `${item}-response` } });
    if (item === 'label') s.event({ type: 'response.done', response: { id: 'label-response', status: 'cancelled' } });
  }
  const cancels = s.sent.filter(event => event.type === 'response.cancel').length;
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'label' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'label' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'label', transcript: '读标签。' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'normal' });
  assert.deepEqual(starts, ['label', 'normal']); assert.deepEqual(ends, ['label', 'normal']);
  assert.equal(s.sent.filter(event => event.type === 'response.cancel').length, cancels);
  assert.equal(s.realtime.state, 'speaking'); assert.equal(s.audio.muted, false);
  assert.equal(s.transcripts.filter(item => item[0] === 'user').length, 2);
  s.event({ type: 'response.text.done', response_id: 'normal-response', text: '蓝色。' });
  assert.equal(s.transcripts.at(-1)[1], '蓝色。'); s.realtime.stop();
});

for (const errorFirst of [true, false]) test(`correlated fallback creation failure preserves the automatic response, error first=${errorFirst}`, async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  for (const [item, transcript] of [['label', '读标签。'], ['normal', '什么颜色？']]) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript });
  }
  s.event({ type: 'response.created', response: { id: 'label-response' } });
  s.event({ type: 'response.done', response: { id: 'label-response', status: 'cancelled' } });
  [...s.timers.values()].find(timer => timer.ms === 250).fn();
  const requested = s.sent.find(event => event.type === 'response.create'); assert.ok(requested);
  const rejected = () => s.event({ type: 'error', error: { event_id: requested.event_id, code: 'response_already_in_progress', message: 'private-provider-diagnostic' } });
  if (errorFirst) rejected();
  assert.equal(s.realtime.active, true);
  s.event({ type: 'response.created', response: { id: 'normal-auto' } });
  if (!errorFirst) rejected();
  assert.equal(s.realtime.active, true); assert.equal(s.realtime.state, 'speaking');
  s.event({ type: 'response.text.done', response_id: 'normal-auto', text: '蓝色。' });
  s.event({ type: 'response.done', response: { id: 'normal-auto', status: 'completed' } });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'next' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'next' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'next', transcript: '是什么形状？' });
  s.event({ type: 'response.created', response: { id: 'next-auto' } });
  s.event({ type: 'response.text.done', response_id: 'next-auto', text: '圆形。' });
  assert.equal(s.audio.plays, 2);
  assert.deepEqual(s.transcripts.filter(item => item[0] === 'assistant').map(item => item[1]), ['蓝色。', '圆形。']);
  assert.doesNotMatch(JSON.stringify(s.states), /private-provider/); s.realtime.stop();
});

for (const action of ['next-turn', 'stop']) test(`stale response recovery timer cannot create an answer after ${action}`, async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  for (const [item, transcript] of [['label', '读标签。'], ['normal', '什么颜色？']]) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript });
  }
  s.event({ type: 'response.created', response: { id: 'label-response' } });
  s.event({ type: 'response.done', response: { id: 'label-response', status: 'cancelled' } });
  const recovery = [...s.timers.values()].find(timer => timer.ms === 250); assert.ok(recovery);
  if (action === 'stop') s.realtime.stop();
  else s.event({ type: 'input_audio_buffer.speech_started', item_id: 'next' });
  recovery.fn();
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0); s.realtime.stop();
});

test('a newer cancelled response replaces the recovery timer instead of leaving the current turn silent', async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  for (const [item, transcript] of [['label1', '读标签。'], ['label2', '读标签。'], ['normal', '什么颜色？']]) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript });
  }
  s.event({ type: 'response.created', response: { id: 'label-response1' } });
  s.event({ type: 'response.done', response: { id: 'label-response1', status: 'cancelled' } });
  const oldRecovery = [...s.timers.values()].find(timer => timer.ms === 250); assert.ok(oldRecovery);
  s.event({ type: 'response.created', response: { id: 'label-response2' } });
  s.event({ type: 'response.done', response: { id: 'label-response2', status: 'cancelled' } });
  oldRecovery.fn();
  const recovery = [...s.timers.values()].find(timer => timer.ms === 250); assert.ok(recovery);
  recovery.fn();
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 1);
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'response.created', response: { id: 'fresh' } });
  assert.equal(s.audio.plays, 1); s.realtime.stop();
});

for (const externalNext of [true, false]) test(`late fallback response cannot become the following turn, external=${externalNext}`, async () => {
  const s = fixture({ onTranscript: (role, text) => role === 'user' && text.includes('标签') ? false : undefined }); await s.ready();
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  for (const [item, transcript] of [['label', '读标签。'], ['normal', '什么颜色？']]) {
    s.event({ type: 'input_audio_buffer.speech_started', item_id: item });
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: item });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript });
  }
  s.event({ type: 'response.created', response: { id: 'label-response' } });
  s.event({ type: 'response.done', response: { id: 'label-response', status: 'cancelled' } });
  [...s.timers.values()].find(timer => timer.ms === 250).fn();
  s.event({ type: 'response.created', response: { id: 'normal-auto' } });
  s.event({ type: 'response.text.done', response_id: 'normal-auto', text: '蓝色。' });
  s.event({ type: 'response.done', response: { id: 'normal-auto', status: 'completed' } });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'next' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'next' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'next', transcript: externalNext ? '读标签日期。' : '是什么形状？' });
  s.event({ type: 'response.created', response: { id: 'normal-manual' } });
  s.event({ type: 'response.text.done', response_id: 'normal-manual', text: '旧的重复回答。' });
  s.event({ type: 'response.done', response: { id: 'normal-manual', status: 'cancelled' } });
  s.event({ type: 'response.created', response: { id: 'next-auto' } });
  s.event({ type: 'response.text.done', response_id: 'next-auto', text: externalNext ? '2027年1月1日。' : '圆形。' });
  assert.deepEqual(s.transcripts.filter(item => item[0] === 'assistant').map(item => item[1]), externalNext ? ['蓝色。'] : ['蓝色。', '圆形。']);
  assert.equal(s.audio.plays, externalNext ? 1 : 2); assert.equal(s.realtime.active, true); s.realtime.stop();
});
test('the normal ASR-first conversation does not request an extra response', async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'one' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '这是什么物品？' });
  s.event({ type: 'response.created', response: { id: 'r1' } });
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  assert.equal(s.audio.plays, 1); assert.equal(s.sent.filter(event => /response\.(create|cancel)/.test(event.type)).length, 0);
  s.realtime.stop();
});
for (const action of ['next-turn', 'stop']) test(`deferred generation is cleared on ${action}`, async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'one' });
  s.event({ type: 'response.created', response: { id: 'r1' } });
  if (action === 'stop') s.realtime.stop();
  else s.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
  s.event({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '旧问题' });
  if (action === 'next-turn') {
    s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'two' });
    s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'two', transcript: '新问题' });
  }
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0); assert.equal(s.audio.plays, 0);
  s.realtime.stop();
});

test('transient disconnect keeps the same session and clears the grace timer on recovery', async () => {
  const s = fixture(); await s.ready();
  const requestCount = s.requests.length;
  s.peer.connectionState = 'disconnected'; s.peer.onconnectionstatechange();
  assert.equal(s.realtime.active, true); assert.equal(s.peer.closed, false);
  assert.match(s.states.at(-1)[1], /恢复|重连/);
  const grace = [...s.timers.values()].find(timer => timer.ms === 6000);
  assert.ok(grace);
  s.peer.onconnectionstatechange();
  assert.equal(s.timers.size, 1);
  s.peer.connectionState = 'connected'; s.peer.onconnectionstatechange();
  assert.equal(s.timers.size, 0); assert.equal(s.realtime.state, 'listening');
  grace.fn();
  assert.equal(s.realtime.active, true); assert.equal(s.requests.length, requestCount);
  s.realtime.stop();
});

for (const action of ['timeout', 'failed', 'stop']) test(`disconnect cleanup on ${action} cannot revive a session`, async () => {
  const s = fixture(); await s.ready();
  s.peer.connectionState = 'disconnected'; s.peer.onconnectionstatechange();
  const grace = [...s.timers.values()].find(timer => timer.ms === 6000);
  assert.ok(grace);
  if (action === 'timeout') grace.fn();
  else if (action === 'failed') { s.peer.connectionState = 'failed'; s.peer.onconnectionstatechange(); }
  else s.realtime.stop();
  assert.equal(s.realtime.active, false); assert.equal(s.timers.size, 0);
  assert.equal(s.mic.readyState, 'ended');
  s.peer.connectionState = 'connected'; s.peer.onconnectionstatechange(); grace.fn();
  assert.equal(s.realtime.state, 'idle');
});

for (const outcome of ['failed', 'empty', 'timeout']) test(`ASR ${outcome} closes the ambiguous connection and ignores old callbacks after explicit restart`, async () => {
  const next = fixture(); let restarted = false;
  const s = fixture({
    createPeer: () => restarted ? next.peer : s.peer,
    createAudio: () => restarted ? next.audio : s.audio,
    getUserMedia: async () => restarted ? stream(next.mic) : stream(s.mic, s.camera),
  }); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'one' });
  s.event({ type: 'response.created', response: { id: 'r1' } });
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  const oldMessage = s.dc.onmessage, oldTrack = s.peer.ontrack, oldState = s.peer.onconnectionstatechange;
  const oldClose = s.dc.onclose, oldTimer = [...s.timers.values()].find(timer => timer.ms === 10000);
  const oldCancel = s.sent.find(event => event.type === 'response.cancel');
  if (outcome === 'timeout') {
    assert.ok(oldTimer); oldTimer.fn();
  } else s.event({ type: `conversation.item.input_audio_transcription.${outcome === 'empty' ? 'completed' : 'failed'}`, item_id: 'one', transcript: '' });
  assert.equal(s.realtime.active, false); assert.equal(s.realtime.state, 'idle');
  assert.match(s.states.at(-1)[1], /没有听清|识别/); assert.match(s.states.at(-1)[1], /重新连接/);
  assert.match(s.states.at(-1)[1], /点按录音/);
  assert.equal(s.mic.readyState, 'ended'); assert.equal(s.camera.readyState, 'live');
  assert.equal(s.closed.at(-1).cameraStream.getVideoTracks()[0], s.camera);
  assert.equal(s.peer.closed, true); assert.equal(s.timers.size, 0);
  s.event({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '迟到的旧问题' });
  s.event({ type: 'response.created', response: { id: 'late' } });
  assert.equal(s.sent.filter(event => event.type === 'response.create').length, 0);
  assert.equal(s.transcripts.length, 0); assert.equal(s.audio.plays, 0);
  restarted = true;
  assert.equal(await s.realtime.start({ cameraStream: s.closed.at(-1).cameraStream, withVideo: false }), true);
  next.event({ type: 'session.created' }); next.event({ type: 'session.updated' }); await tick();
  next.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
  next.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'two' });
  next.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'two', transcript: '它是什么颜色？' });
  // Old response events carry no input turn ID, so they must stay on the closed generation.
  oldMessage({ data: JSON.stringify({ type: 'response.created', response: { id: 'old-late' } }) });
  oldMessage({ data: JSON.stringify({ type: 'error', error: { event_id: oldCancel.event_id, code: 'response_cancel_not_active' } }) });
  oldMessage({ data: JSON.stringify({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'one' }) });
  oldTrack({ streams: [stream(track('audio'))] }); oldClose(); oldTimer.fn();
  s.peer.connectionState = 'failed'; oldState();
  assert.equal(s.realtime.active, true); assert.equal(next.peer.closed, false); assert.equal(next.audio.plays, 0);
  next.event({ type: 'response.created', response: { id: 'fresh' } });
  next.peer.ontrack({ streams: [stream(track('audio'))] });
  assert.equal(next.audio.plays, 1); assert.equal(s.transcripts[0][1], '它是什么颜色？');
  s.realtime.stop();
});

test('old ASR errors and timers cannot interrupt a newer turn', async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'one' });
  const oldTimer = [...s.timers.values()].find(timer => timer.ms === 10000);
  assert.ok(oldTimer);
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'two' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'two', transcript: '新问题' });
  s.event({ type: 'response.created', response: { id: 'old' } });
  s.event({ type: 'response.done', response: { id: 'old', status: 'cancelled' } });
  s.event({ type: 'response.created', response: { id: 'new' } });
  s.event({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'one' }); oldTimer.fn();
  assert.equal(s.realtime.state, 'speaking'); assert.equal(s.timers.size, 0);
  s.realtime.stop();
});

test('failed response silences playback and invites retry within the same session', async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么？' });
  s.event({ type: 'response.created', response: { id: 'r1' } });
  s.peer.ontrack({ streams: [stream(track('audio'))] });
  s.event({ type: 'response.done', response: { id: 'r1', status: 'failed', status_details: { error: { message: 'private-provider-error' } } } });
  assert.equal(s.realtime.active, true); assert.equal(s.realtime.state, 'listening');
  assert.equal(s.audio.muted, true); assert.equal(s.audio.srcObject, null);
  assert.match(s.states.at(-1)[1], /未能|再说|重试/); assert.doesNotMatch(s.states.at(-1)[1], /private/);
  s.event({ type: 'response.audio_transcript.delta', response_id: 'r1', delta: '迟到的旧回答' });
  assert.equal(s.transcripts.filter(item => item[0] === 'assistant').length, 0);
  s.realtime.stop();
});

for (const status of ['failed', 'incomplete']) test(`terminal ${status} response cannot send a cancel error into the next turn`, async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么？' });
  s.event({ type: 'response.created', response: { id: 'r1' } });
  s.event({ type: 'response.done', response: { id: 'r1', status } });
  const terminalCancel = s.sent.find(event => event.type === 'response.cancel');
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'two' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'two', transcript: '它是什么颜色？' });
  s.event({ type: 'response.created', response: { id: 'r2' } });
  if (terminalCancel) s.event({ type: 'error', error: { event_id: terminalCancel.event_id, code: 'response_cancel_not_active' } });
  assert.equal(s.realtime.active, true); assert.equal(s.realtime.state, 'speaking');
  assert.equal(terminalCancel, undefined);
  s.realtime.stop();
});

for (const code of ['response_cancel_not_active', 'no_active_response']) test(`correlated harmless ${code} cannot close the next healthy response`, async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么？' });
  s.event({ type: 'response.created', response: { id: 'r1' } });
  s.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
  const cancel = s.sent.find(event => event.type === 'response.cancel'); assert.ok(cancel);
  s.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'two' });
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'two', transcript: '什么颜色？' });
  s.event({ type: 'response.created', response: { id: 'r2' } });
  s.event({ type: 'error', error: { event_id: cancel.event_id, code } });
  assert.equal(s.realtime.active, true); assert.equal(s.realtime.state, 'speaking');
  s.realtime.stop();
});

test('cancel request correlation retains only the most recent 64 requests', async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么？' });
  for (let i = 0; i < 65; i++) {
    s.event({ type: 'response.created', response: { id: `r${i}` } }); s.realtime.interrupt();
  }
  const cancels = s.sent.filter(event => event.type === 'response.cancel');
  s.event({ type: 'response.created', response: { id: 'current' } });
  s.event({ type: 'error', error: { event_id: cancels.at(-1).event_id, code: 'no_active_response' } });
  assert.equal(s.realtime.active, true);
  s.event({ type: 'error', error: { event_id: cancels[0].event_id, code: 'no_active_response' } });
  assert.equal(s.realtime.active, false);
});

for (const error of [
  { code: 'response_cancel_not_active', event_id: 'unrelated-event' },
  { code: 'server_error', message: 'cannot cancel internal operation' },
]) test(`uncorrelated or genuine error ${error.code} remains visible`, async () => {
  const s = fixture(); await s.ready();
  s.event({ type: 'error', error });
  assert.equal(s.realtime.active, false); assert.match(s.states.at(-1)[1], /不可用|重试/);
});

for (const [status, expected] of [[429, /繁忙|次数|上限/], [503, /管理员|配置|暂不可用/], [504, /超时/]]) test(`SDP status ${status} gives a safe actionable error`, async () => {
  const s = fixture({ fetch: async url => url.endsWith('health')
    ? { ok: true, json: async () => ({ ok: true, configured: true }) }
    : { ok: false, status, json: async () => ({ detail: 'private-provider-error secret-token' }) } });
  assert.equal(await s.realtime.start({ video: {} }), false);
  assert.match(s.states.at(-1)[1], expected); assert.doesNotMatch(s.states.at(-1)[1], /private|secret/);
  assert.equal(s.mic.readyState, 'ended'); assert.equal(s.timers.size, 0);
});

test('realtime frames follow intrinsic video dimensions through metadata and rotation', async () => {
  const video = { readyState: 0, videoWidth: 0, videoHeight: 0 };
  const captured = track('video'), draws = [], canvas = {
    width: 0, height: 0, getContext: () => ({ drawImage(...args) { draws.push(args); } }),
    captureStream: () => stream(captured),
  };
  let drawFrame, stopped = false;
  const sandbox = { module: { exports: {} }, AbortController,
    document: { createElement: () => canvas },
    setInterval(fn, ms) { assert.equal(ms, 1000); drawFrame = fn; return 1; },
    clearInterval() { stopped = true; },
  };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../web/realtime.js'), 'utf8'), sandbox);
  const s = fixture({ createRealtime: sandbox.module.exports.createRealtime, useCanvasVideo: true });
  s.camera.getSettings = () => ({ width: 1920, height: 1080 });
  await s.realtime.start({ video });
  assert.equal(canvas.width, 640); assert.equal(canvas.height, 360); assert.equal(draws.length, 0);
  video.readyState = 2; video.videoWidth = 1080; video.videoHeight = 1920; drawFrame();
  assert.equal(canvas.width, 360); assert.equal(canvas.height, 640);
  assert.deepEqual(draws.at(-1).slice(1), [0, 0, 360, 640]);
  video.videoWidth = 1280; video.videoHeight = 720; drawFrame();
  assert.equal(canvas.width, 640); assert.equal(canvas.height, 360);
  assert.deepEqual(draws.at(-1).slice(1), [0, 0, 640, 360]);
  s.realtime.stop(); assert.equal(stopped, true); assert.equal(captured.readyState, 'ended');
});


test('realtime without preview acquires shared selected camera before microphone', async () => {
  const selected = track('video'), mic = track('audio'), requests = []; let acquisitions = 0;
  const s = fixture({ acquireCamera: async guard => { acquisitions++; assert.equal(guard(), true); return stream(selected); },
    getUserMedia: async constraints => { requests.push(constraints); return stream(mic); } });
  await s.realtime.start({ video: {} });
  assert.equal(acquisitions, 1); assert.equal(requests[0].video, false);
  s.realtime.stop(); assert.equal(selected.readyState, 'ended'); assert.equal(mic.readyState, 'ended');
});

test('ending while shared camera selection is pending releases late camera without microphone', async () => {
  const pending = deferred(), selected = track('video'); let microphoneCalls = 0;
  const s = fixture({ acquireCamera: () => pending.promise, getUserMedia: async () => { microphoneCalls++; return stream(); } });
  const started = s.realtime.start({ video: {} }); await tick(); s.realtime.stop();
  pending.resolve(stream(selected)); await started;
  assert.equal(selected.readyState, 'ended'); assert.equal(microphoneCalls, 0);
});


test('wire session update remains below the small control-message budget with full allowed instructions', async () => {
  const s = fixture(); await s.realtime.start({ video: {}, instructions: '你'.repeat(125) });
  s.event({ type: 'session.created' });
  assert.ok(Buffer.byteLength(JSON.stringify(s.sent[0]), 'utf8') <= 800);
  assert.equal(s.sent[0].session.audio.output.voice, 'Serena');
  assert.equal(s.sent[0].session.turn_detection.silence_duration_ms, 800);
  s.realtime.stop();
});

test('shopping transcription-only session never generates or plays a remote answer', async () => {
  const s = fixture({ onTranscript: () => false });
  await s.realtime.start({ video: {}, withVideo: false, transcriptionOnly: true });
  s.event({ type: 'session.created' }); s.event({ type: 'session.updated' }); await tick();
  assert.equal(s.sent[0].session.turn_detection.create_response, false);
  assert.equal(s.sent[0].session.turn_detection.silence_duration_ms, 1200);
  assert.equal(s.peer.senders.length, 1);
  s.event({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: '我想买盲杖' });
  s.event({ type: 'response.created', response: { id: 'unexpected' } });
  s.event({ type: 'response.audio_transcript.delta', response_id: 'unexpected', delta: '未经核对' });
  s.peer.ontrack({ streams: [stream(track('audio'))] }); await tick();
  assert.equal(s.transcripts.filter(t => t[0] === 'user').length, 1);
  assert.equal(s.transcripts.filter(t => t[0] === 'assistant').length, 0);
  assert.equal(s.audio.plays, 0);
  assert.ok(!s.sent.some(e => e.type === 'response.create'));
  s.realtime.stop(); assert.equal(s.mic.readyState, 'ended');
});

test('shopping keeps a local preview without a remote video sender', async () => {
  const preview = stream(track('video'));
  const s = fixture({ acquireCamera: async () => preview });
  await s.realtime.start({ video: {}, withVideo: true, transcriptionOnly: true });
  s.event({ type: 'session.created' }); s.event({ type: 'session.updated' }); await tick();
  assert.equal(s.peer.senders.length, 1); assert.equal(s.realtime.state, 'listening');
  s.realtime.stop({ keepCamera: true }); assert.equal(preview.getVideoTracks()[0].readyState, 'live');
});
test('shopping can listen when camera permission is denied', async () => {
  const s = fixture({ acquireCamera: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); } });
  await s.realtime.start({ withVideo: true, transcriptionOnly: true });
  s.event({ type: 'session.created' }); s.event({ type: 'session.updated' }); await tick();
  assert.equal(s.requests[0].video, false); assert.equal(s.realtime.state, 'listening');
  s.realtime.stop();
});
