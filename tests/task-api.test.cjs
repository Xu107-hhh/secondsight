const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const p = path.join(__dirname, '../web/task-api.js');
const impl = fs.existsSync(p) ? require(p) : {};
test('turn uses same-origin contract, safe JSON and injected fetch', async () => {
  assert.equal(typeof impl.createTaskAPI, 'function');
  let request; const body = { state: null, text: '轮椅', images: [], action: 'turn', reuse_aid: false };
  const api = impl.createTaskAPI({ fetch: async (url, options) => { request = { url, options }; return { ok: true, json: async () => ({ state: {}, answer: '结果', speech: '结果', evidence: [], missing: [], next_steps: [], changes: [], warnings: [] }) }; } });
  await api.turn(body);
  assert.equal(request.url, '/task/turn');
  assert.ok(!/[^\x00-\x7f]/.test(request.options.body));
  assert.deepEqual(JSON.parse(request.options.body), body);
});

test('travel draft and structured confirmation pass through without losing task binding', async () => {
  const requests = [];
  const response = { state: { id: 't1', revision: 0 }, answer: '请确认', speech: '请确认', evidence: [], missing: [], next_steps: [], changes: [], warnings: [], travel_draft: { task_id: 't1', base_revision: 0, upserts: [], remove_ids: [] } };
  const api = impl.createTaskAPI({ fetch: async (_url, options) => { requests.push(JSON.parse(options.body)); return { ok: true, json: async () => response }; } });
  assert.deepEqual((await api.turn({ action: 'travel_draft', text: '明天出发', state: null })).travel_draft, response.travel_draft);
  const update = { task_id: 't1', base_revision: 0, upserts: [{ id: 'l1', mode: 'air', operator: null, services: ['guide_dog'] }], remove_ids: [] };
  await api.turn({ action: 'turn', state: response.state, travel_update: update });
  assert.deepEqual(requests[1].travel_update, update);
});

test('visual uses one image, validates result and exposes rate limit status', async () => {
  const image = { id: 'frame', label: '相机画面', data_url: 'data:image/jpeg;base64,/9j/dGVzdA==' };
  const api = impl.createTaskAPI({ fetch: async (url, options) => {
    assert.equal(url, '/task/visual');
    const { kind, image: sent } = JSON.parse(options.body);
    assert.deepEqual(sent, image);
    if (kind === 'observe') return { ok: false, status: 429 };
    if (kind === 'read') return { ok: true, json: async () => ({ text: '', has_content: false }) };
    return { ok: true, json: async () => ({ text: '', has_content: true }) };
  } });
  assert.deepEqual(await api.visual('read', image), { text: '', has_content: false });
  await assert.rejects(api.visual('observe', image), error => error.status === 429 && /次数/.test(error.message));
  await assert.rejects(api.visual('describe', image), /识别结果无法读取/);
});

test('visual cannot resolve with a late result after cancellation', async () => {
  const controller = new AbortController();
  const api = impl.createTaskAPI({ fetch: async () => {
    controller.abort();
    return { ok: true, json: async () => ({ text: '纸盒', has_content: true }) };
  } });
  await assert.rejects(api.visual('observe', {}, { signal: controller.signal }), { name: 'AbortError' });
});
test('ASR sends raw audio/wav and TTS uses binary endpoint without truncation', async () => {
  assert.equal(typeof impl.createTaskAPI, 'function'); const sent = [];
  const api = impl.createTaskAPI({ fetch: async (url, options) => { sent.push({ url, options }); return { ok: true, json: async () => ({ text: '转写' }), blob: async () => new Blob(['mp3'], { type: 'audio/mpeg' }) }; } });
  const wav = new Blob(['wav'], { type: 'audio/wav' });
  assert.equal(await api.transcribe(wav), '转写');
  assert.equal(sent[0].options.body, wav); assert.equal(sent[0].options.headers['Content-Type'], 'audio/wav');
  await api.synthesize('先确认。', 1.2);
  assert.equal(sent[1].url, '/tts?fmt=bin'); assert.equal(JSON.parse(sent[1].options.body).text, '先确认。');
});

test('synthesis sends the quick flag only for the opted-in request', async () => {
  const sent = [];
  const api = impl.createTaskAPI({ fetch: async (url, options) => {
    assert.equal(url, '/tts?fmt=bin');
    sent.push(JSON.parse(options.body));
    return { ok: true, blob: async () => new Blob(['mp3']) };
  } });
  await api.synthesize('一个盒子。', 1.2, { quick: true });
  await api.synthesize('一个盒子。', 1.2, { quick: false });
  assert.deepEqual(sent, [{ text: '一个盒子。', rate: 1.2, quick: true }, { text: '一个盒子。', rate: 1.2 }]);
});
const ASR_LIMIT = 6 * 1024 * 1024;
function longWav(totalBytes = 8 * 1024 * 1024) {
  const { encodeWav } = require('../web/task-client.js');
  const samples = Float32Array.from({ length: (totalBytes - 44) / 2 }, (_, i) => (i % 103 + 1) / 103);
  return new Blob([encodeWav(samples, 16000)], { type: 'audio/wav' });
}

test('7–8 MiB WAVs split into provider-safe requests without losing or reordering samples', async () => {
  for (const totalBytes of [ASR_LIMIT + 2, 7 * 1024 * 1024, 8 * 1024 * 1024]) {
    const wav = longWav(totalBytes), parts = [];
    assert.equal(wav.size, totalBytes);
    const api = impl.createTaskAPI({ fetch: async (url, { body, headers }) => {
      assert.equal(url, '/asr');
      assert.equal(headers['Content-Type'], 'audio/wav');
      assert.ok(body.size <= ASR_LIMIT && body.size >= 6444, 'balanced chunks stay within the WAV limit and avoid a tiny tail');
      const bytes = Buffer.from(await body.arrayBuffer());
      assert.ok(bytes.toString('base64').length + 1024 < 10_000_000, 'encoded audio leaves room for provider JSON metadata under 10 MB');
      assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
      assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
      assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
      assert.equal(bytes.readUInt32LE(24), 16000);
      assert.ok((bytes.length - 44) / 2 / 16000 <= 300, 'each mono PCM16 chunk stays within the five-minute provider limit');
      assert.equal(bytes.toString('ascii', 36, 40), 'data');
      assert.equal(bytes.readUInt32LE(40), bytes.length - 44);
      assert.equal(bytes.length % 2, 0);
      parts.push(bytes.subarray(44));
      const text = parts.length === 1 ? '第一段。' : '第二段。';
      return { ok: true, json: async () => ({ text }) };
    } });
    assert.match(await api.transcribe(wav), /^第一段。\s*第二段。$/);
    assert.equal(parts.length, 2);
    assert.ok(Buffer.concat(parts).equals(Buffer.from(await wav.arrayBuffer()).subarray(44)));
  }
});

test('a WAV exactly at the safe inline limit remains a single unchanged request', async () => {
  const wav = longWav(ASR_LIMIT); let requests = 0;
  const api = impl.createTaskAPI({ fetch: async (_url, { body }) => {
    requests++; assert.equal(body, wav);
    assert.ok(Buffer.from(await body.arrayBuffer()).toString('base64').length + 1024 < 10_000_000);
    return { ok: true, json: async () => ({ text: '完整转写' }) };
  } });
  assert.equal(await api.transcribe(wav), '完整转写'); assert.equal(requests, 1);
});

test('cancel stops long transcription before the next request even if fetch resolves', async () => {
  const controller = new AbortController();
  let requests = 0;
  const api = impl.createTaskAPI({ fetch: async () => {
    requests++;
    controller.abort();
    return { ok: true, json: async () => ({ text: '已取消' }) };
  } });
  await assert.rejects(api.transcribe(longWav(), { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(requests, 1);
});

test('a failed long transcription never returns only the earlier words', async () => {
  let requests = 0;
  const api = impl.createTaskAPI({ fetch: async () => ++requests === 1
    ? { ok: true, json: async () => ({ text: '第一段。' }) }
    : { ok: false, status: 502 } });
  await assert.rejects(api.transcribe(longWav()), /长录音未完整转写/);
  assert.equal(requests, 2);
});

test('an unrecognized large recording is rejected before upload', async () => {
  let sent = false;
  const api = impl.createTaskAPI({ fetch: async () => { sent = true; } });
  await assert.rejects(api.transcribe(new Blob([new Uint8Array(ASR_LIMIT + 2)])), /无法分段.*重新录音/);
  assert.equal(sent, false);
});
test('deadline aborts requests and returns actionable error', async () => {
  assert.equal(typeof impl.createTaskAPI, 'function'); let aborted = false;
  const api = impl.createTaskAPI({ timeoutMs: 10, fetch: (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); })) });
  await assert.rejects(api.health(), /超时/); assert.equal(aborted, true);
});
test('upstream error text cannot leak provider payload or credentials', async () => {
  assert.equal(typeof impl.createTaskAPI, 'function');
  const api = impl.createTaskAPI({ fetch: async () => ({ ok: false, status: 502, json: async () => ({ detail: 'Bearer sk-private upstream secret' }) }) });
  await assert.rejects(api.health(), error => /服务/.test(error.message) && !/sk-private/.test(error.message));
});

test('task verification failure suggests a retry without displaying a provider payload', async () => {
  const api = impl.createTaskAPI({ fetch: async () => ({
    ok: false, status: 502, headers: new Headers({ 'X-Task-Error': 'unverified_answer' }),
    json: async () => ({ detail: 'private diagnostic' })
  }) });
  await assert.rejects(api.turn({ text: '问题' }), error => /核实/.test(error.message) && /重试/.test(error.message) && !/private/.test(error.message));
});

test('invalid recording asks for a new recording without discarding the current task', async () => {
  for (const status of [400, 422]) {
    const api = impl.createTaskAPI({ fetch: async () => ({ ok: false, status, json: async () => ({ detail: 'private-provider-error' }) }) });
    await assert.rejects(api.transcribe(new Blob(['wav'])), error => /录音/.test(error.message) && /重录|重新录/.test(error.message) && !/新建任务|照片|private-provider/.test(error.message));
  }
});

test('local OCR sends the attached image as multipart data to the same origin', async () => {
  let request;
  const response = { status: 'ok', text: '型号 A\n重量 200 g' };
  const api = impl.createTaskAPI({ fetch: async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => response };
  } });
  assert.deepEqual(await api.localOCR('data:image/jpeg;base64,/9j/dGVzdA=='), response);
  assert.equal(request.url, '/local-ocr');
  assert.equal(request.options.method, 'POST');
  const image = request.options.body.get('image');
  assert.equal(image.type, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), Uint8Array.of(255, 216, 255, 116, 101, 115, 116));
});

test('local OCR distinguishes an empty image from unavailable recognition', async () => {
  const image = 'data:image/jpeg;base64,/9j/dGVzdA==';
  const blank = { status: 'no_text', text: '' };
  const empty = impl.createTaskAPI({ fetch: async () => ({ ok: true, json: async () => blank }) });
  assert.deepEqual(await empty.localOCR(image), blank);
  const unavailable = impl.createTaskAPI({ fetch: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(unavailable.localOCR(image), /本机识别.*稍后/);
});

test('ASR service failures name recognition and distinguish busy, connection and timeout without provider details', async () => {
  for (const [status, expected] of [[429, /繁忙/], [502, /连接失败/], [503, /暂不可用/], [504, /超时/]]) {
    const api = impl.createTaskAPI({ fetch: async () => ({ ok: false, status, json: async () => ({ detail: 'private-provider-token' }) }) });
    await assert.rejects(api.transcribe(new Blob(['wav'])), error => error.status === status && error.retryable === true
      && expected.test(error.message) && /语音识别/.test(error.message) && /重新识别或输入文字/.test(error.message) && !/private-provider|新建任务|照片/.test(error.message));
  }
  const offline = impl.createTaskAPI({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline.transcribe(new Blob(['wav'])), error => error.retryable === true && /语音识别服务连接失败/.test(error.message));
  const timeout = impl.createTaskAPI({ timeoutMs: 5, fetch: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))) });
  await assert.rejects(timeout.transcribe(new Blob(['wav'])), error => error.retryable === true && /语音识别等待超时/.test(error.message));
});

test('invalid or empty recording cannot be offered as a retryable service failure', async () => {
  for (const status of [400, 413, 415, 422]) {
    const api = impl.createTaskAPI({ fetch: async () => ({ ok: false, status }) });
    await assert.rejects(api.transcribe(new Blob(['wav'])), error => error.retryable === false && /录音/.test(error.message));
  }
  const empty = impl.createTaskAPI({ fetch: async () => ({ ok: true, json: async () => ({ text: ' ' }) }) });
  await assert.rejects(empty.transcribe(new Blob(['wav'])), error => error.retryable === false && /重录/.test(error.message));
});

test('travel source catalogue is a read-only request and keeps issuer and scope metadata', async () => {
  let called;
  const data = { modes: [{ mode: 'rail', sources: [{ issuer: '发布机关', region: '适用范围', document_title: '文件名称' }] }] };
  const api = impl.createTaskAPI({ fetch: async (url, options) => { called = { url, options }; return { ok: true, json: async () => data }; } });
  assert.deepEqual(await api.travelSources(), data); assert.equal(called.url, '/travel/sources'); assert.equal(called.options.body, undefined);
  const bad = impl.createTaskAPI({ fetch: async () => ({ ok: true, json: async () => ({ modes: [{ mode: 'rail', sources: null }] }) }) });
  await assert.rejects(bad.travelSources(), /来源目录格式/);
});
