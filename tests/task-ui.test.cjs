const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const TaskClient = require('../web/task-client.js');
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
const result = () => ({ state: { id: 'a', revision: 1, status: 'active', domain: 'aid', goal: '助视器比较' }, answer: '先确认使用距离', speech: '先确认使用距离', evidence: [], changes: [], warnings: [], missing: [], next_steps: [] });

function page(overrides = {}) {
  const elements = new Map(); let doc; let recorder; const audios = []; const turns = [];
  class Element {
    constructor(id = '') { this.id = id; this.hidden = false; this.open = false; this.disabled = false; this.value = ''; this.checked = false; this.children = []; this.listeners = {}; this.attributes = {}; this.style = { setProperty() {} }; this.classList = { toggle() {} }; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type, properties = {}) { const event = { preventDefault() {}, target: this, ...properties }; for (const fn of this.listeners[type] || []) fn(event); }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    focus(options) { doc.activeElement = this; this.focusOptions = options; }
    querySelectorAll() { return this.children; }
    getClientRects() { return [1]; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatch('close'); }
    click() { this.dispatch('click'); }
    play() { return Promise.resolve(); }
    pause() {}
    load() {}
  }
  const html = fs.readFileSync(path.join(__dirname, '../web/index.html'), 'utf8');
  for (const match of html.matchAll(/id="([^"]+)"/g)) elements.set(match[1], new Element(match[1]));
  doc = { getElementById: id => elements.get(id), body: new Element(), documentElement: new Element(), activeElement: new Element(), createElement: () => new Element(), querySelectorAll: () => [] };
  const api = { turn: async body => { turns.push(body); return result(); }, synthesize: async () => new Blob(['audio']), transcribe: async () => '语音文本', health: async () => ({ ok: true }), ...overrides.api };
  const tracks = [{ stop() {} }];
  const saved = new Map([[TaskClient.PREFERENCES_KEY, JSON.stringify({ autoSpeak: overrides.autoSpeak || false })], ['ss_cfg', JSON.stringify({ rate: 1.2, legacy: true })]]);
  const window = { localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) }, addEventListener() {}, AudioContext: class { async decodeAudioData() { return { length: 1600, sampleRate: 16000, numberOfChannels: 1, getChannelData: () => new Float32Array(1600) }; } close() { return Promise.resolve(); } } };
  class Recorder {
    static isTypeSupported() { return true; }
    constructor() { recorder = this; this.state = 'inactive'; this.mimeType = 'audio/webm'; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['audio']) }); this.onstop?.(); }
  }
  const context = { document: doc, window, navigator: { mediaDevices: { getUserMedia: overrides.getUserMedia || (async () => ({ getTracks: () => tracks })) } }, TaskClient, TaskAPI: { createTaskAPI: () => api }, MediaRecorder: Recorder, Blob, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} }, Audio: class extends Element { constructor() { super(); audios.push(this); } }, DOMException, AbortController, setTimeout, clearTimeout, setInterval, clearInterval, console, Float32Array };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), context);
  return { get: id => elements.get(id), turns, audios, saved, active: () => doc.activeElement, recorder: () => recorder };
}

test('camera permission resolving after close always stops its tracks', async () => {
  const gum = deferred(); let stops = 0;
  const ui = page({ getUserMedia: () => gum.promise });
  ui.get('camera').click(); assert.equal(ui.get('camera-dialog').open, true);
  ui.get('stop').click(); gum.resolve({ getTracks: () => [{ stop() { stops++; } }] });
  await tick(); assert.equal(stops, 1); assert.equal(ui.get('camera-dialog').open, false);
});

test('late ASR cannot replace typed text or submit after an input edit', async () => {
  const transcript = deferred(); let signal;
  const ui = page({ api: { transcribe: (_wav, options) => { signal = options.signal; return transcript.promise; } } });
  ui.get('mic').click(); await tick();
  assert.equal(ui.recorder().state, 'recording');
  ui.get('mic').click(); await tick();
  ui.get('question').value = '保留这句'; ui.get('question').dispatch('input');
  assert.equal(signal.aborted, true);
  transcript.resolve('迟到的旧转写'); await tick();
  assert.equal(ui.get('question').value, '保留这句'); assert.equal(ui.turns.length, 0);
});

test('TTS arriving after new task does not play or restore an old answer', async () => {
  const audio = deferred(); const ui = page({ autoSpeak: true, api: { synthesize: () => audio.promise } });
  ui.get('question').value = '比较助视器'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('new-task').click(); audio.resolve(new Blob(['late audio'])); await tick();
  assert.equal(ui.audios.length, 0); assert.equal(ui.get('answer').hidden, true);
});

test('late task response cannot survive ending or new task in actual UI', async () => {
  const answer = deferred(); const ui = page({ api: { turn: () => answer.promise } });
  ui.get('question').value = '旧问题'; ui.get('task-form').dispatch('submit');
  ui.get('new-task').click(); answer.resolve(result()); await tick();
  assert.equal(ui.get('answer').hidden, true);
  assert.equal(ui.get('question').value, ''); assert.equal(ui.get('task-status').textContent, '尚未开始');
});

test('evidence and next query stored context without an unnecessary new photo turn', async () => {
  const ui = page();
  ui.get('question').value = '比较助视器'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('query-evidence').click(); await tick();
  ui.get('query-next').click(); await tick();
  assert.equal(ui.turns[1].action, 'evidence'); assert.equal(ui.turns[1].text, '');
  assert.deepEqual(Array.from(ui.turns[1].images), []);
  assert.equal(ui.turns[2].action, 'next'); assert.equal(ui.turns[2].text, '');
});

test('server-ended task disables compose until the user starts a new task', async () => {
  const ui = page({ api: { turn: async body => { const data = result(); if (body.action === 'end') data.state.status = 'ended'; return data; } } });
  ui.get('question').value = '比较助视器'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('end-task').click(); await tick();
  assert.equal(ui.get('task-status').textContent, '已结束');
  assert.equal(ui.get('send').disabled, true); assert.equal(ui.get('mic').disabled, true);
  ui.get('new-task').click(); assert.equal(ui.get('send').disabled, false); assert.equal(ui.get('mic').disabled, false);
});

test('non-speaking send and retry move focus to the updated answer', async () => {
  const ui = page();
  ui.get('question').focus(); ui.get('question').value = '比较助视器'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.active(), ui.get('answer'));
  assert.equal(ui.active().focusOptions.preventScroll, false);
  let calls = 0;
  const retry = page({ api: { turn: async () => { if (!calls++) throw new Error('网络失败'); return result(); } } });
  retry.get('task-form').dispatch('submit'); await tick();
  retry.get('question').value = '比较助视器'; retry.get('task-form').dispatch('submit'); await tick();
  retry.get('retry').focus(); retry.get('retry').click(); await tick();
  assert.equal(retry.active(), retry.get('answer'));
});

test('clear preferences preserves the v1 configuration on the same origin', () => {
  const ui = page(); const legacy = ui.saved.get('ss_cfg');
  ui.get('clear-storage').click();
  assert.equal(ui.saved.has(TaskClient.PREFERENCES_KEY), false);
  assert.equal(ui.saved.get('ss_cfg'), legacy);
});

test('initial unavailable health is actionable in the primary status', async () => {
  const ui = page({ api: { health: async () => ({ ok: false }) } }); await tick();
  assert.match(ui.get('status').textContent, /服务.*(尚未|暂|无法)/);
  assert.match(ui.get('status').textContent, /稍后|联系/);
});

test('late initial health cannot overwrite an active task status', async () => {
  const health = deferred(); const turn = deferred(); let checks = 0;
  const ui = page({ api: { health: () => { checks++; return health.promise; }, turn: () => turn.promise } });
  ui.get('question').value = '比较助视器'; ui.get('task-form').dispatch('submit');
  const pending = ui.get('status').textContent;
  health.resolve({ ok: false }); await tick();
  assert.equal(checks, 1); assert.equal(ui.get('status').textContent, pending);
  turn.resolve(result()); await tick();
});
