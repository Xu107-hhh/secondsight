const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const clientPath = path.join(__dirname, '../web/task-client.js');
const impl = fs.existsSync(clientPath) ? require(clientPath) : {};
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const response = (revision = 1) => ({ state: { id: 'task-a', revision, domain: 'aid', status: 'active', facts: { private: true } }, answer: '回答', speech: '只读这句', evidence: [], missing: [], next_steps: [], changes: [], warnings: [] });

test('cancel suppresses a late response even when the transport ignores abort', async () => {
  assert.equal(typeof impl.createTaskClient, 'function', 'task client must exist');
  const wait = deferred(); let signal;
  const client = impl.createTaskClient({ turn: (_body, options) => { signal = options.signal; return wait.promise; } });
  const pending = client.submit({ text: '旧问题', images: [] });
  client.cancel(); assert.equal(signal.aborted, true);
  wait.resolve(response()); await pending;
  assert.equal(client.snapshot().state, null);
  assert.equal(client.snapshot().busy, false);
});

test('new task and input changes invalidate captured ASR and speech tokens', () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  const client = impl.createTaskClient({ turn: async () => response() });
  const recording = client.token(); client.inputChanged();
  assert.equal(client.isCurrent(recording), false);
  const speech = client.token(); client.newTask();
  assert.equal(client.isCurrent(speech), false);
  assert.deepEqual(client.snapshot().history, []);
});

test('opaque state and all labeled images survive domain changes; reuse is explicit', async () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  const sent = []; const source = response();
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); return source; } });
  await client.submit({ text: '选辅具', images: [{ id: 'p1', data_url: 'data:image/jpeg;base64,AA==', label: '说明书' }] });
  const photos = [{ id: 'p1', data_url: 'data:image/jpeg;base64,AA==', label: '说明书' }];
  await client.submit({ text: '坐高铁', images: photos });
  assert.deepEqual(sent[1].state, source.state);
  assert.deepEqual(sent[1].images, photos);
  assert.equal(sent[1].reuse_aid, false);
  assert.equal(client.snapshot().history.length, 2);
  await client.submit({ text: '带这个辅具', images: photos, reuse_aid: true });
  assert.equal(sent[2].reuse_aid, true);
});

test('retry retains original failed payload and later edits cannot mutate it', async () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  let n = 0; const bodies = [];
  const client = impl.createTaskClient({ turn: async body => { bodies.push(structuredClone(body)); if (!n++) throw new Error('网络连接失败'); return response(); } });
  const images = [{ id: 'p1', data_url: 'data:image/jpeg;base64,AA==', label: '原图' }];
  await client.submit({ text: '检查承重', images }); images[0].label = '改变';
  assert.match(client.snapshot().error, /网络/);
  await client.retry(); assert.deepEqual(bodies[1], bodies[0]);
  assert.equal(client.snapshot().error, '');
});

test('ending a task invalidates previous work and accepts authoritative completed status', async () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  const wait = deferred(); const done = response(2); done.state.status = 'completed';
  const client = impl.createTaskClient({ turn: body => body.action === 'end' ? Promise.resolve(done) : wait.promise });
  const old = client.submit({ text: '继续' });
  await client.submit({ action: 'end' });
  wait.resolve(response()); await old;
  assert.equal(client.snapshot().state.status, 'completed');
  assert.equal(client.snapshot().history.length, 1);
});

test('settings allow only local preferences, tolerate corrupt or denied storage', () => {
  assert.equal(typeof impl.savePreferences, 'function');
  const map = new Map(); const storage = { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) };
  impl.savePreferences(storage, { font: 'large', rate: 1.2, autoSpeak: false, state: { secret: 1 }, images: ['private'], apiKey: 'secret' });
  const saved = JSON.parse([...map.values()][0]);
  assert.deepEqual(saved, { font: 'large', rate: 1.2, autoSpeak: false });
  assert.equal(impl.loadPreferences(storage).font, 'large');
  assert.equal(impl.loadPreferences({ getItem() { throw new Error('denied'); } }).rate, 1);
});

test('speech chunks preserve every character and prefer sentence boundaries under 300', () => {
  assert.equal(typeof impl.splitSpeech, 'function');
  const text = '先确认尺寸。' + '尺'.repeat(302) + '然后联系车站。' + 'A'.repeat(620);
  const parts = impl.splitSpeech(text);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every(part => part.length > 0 && part.length <= 300));
  assert.equal(parts[0], '先确认尺寸。');
  assert.deepEqual(impl.splitSpeech(''), []);
});

test('WAV conversion uses 16k mono PCM and preserves duration', () => {
  assert.equal(typeof impl.encodeWav, 'function');
  const bytes = impl.encodeWav(new Float32Array(48000).fill(0.5), 48000);
  const view = new DataView(bytes);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(40, true), 32000);
  assert.equal(bytes.byteLength, 32044);
});
