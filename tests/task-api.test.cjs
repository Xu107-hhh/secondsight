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
test('ASR sends raw audio/wav and TTS uses binary endpoint without truncation', async () => {
  assert.equal(typeof impl.createTaskAPI, 'function'); const sent = [];
  const api = impl.createTaskAPI({ fetch: async (url, options) => { sent.push({ url, options }); return { ok: true, json: async () => ({ text: '转写' }), blob: async () => new Blob(['mp3'], { type: 'audio/mpeg' }) }; } });
  const wav = new Blob(['wav'], { type: 'audio/wav' });
  assert.equal(await api.transcribe(wav), '转写');
  assert.equal(sent[0].options.body, wav); assert.equal(sent[0].options.headers['Content-Type'], 'audio/wav');
  await api.synthesize('先确认。', 1.2);
  assert.equal(sent[1].url, '/tts?fmt=bin'); assert.equal(JSON.parse(sent[1].options.body).text, '先确认。');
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
