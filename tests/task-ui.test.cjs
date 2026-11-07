const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const TaskClient = require('../web/task-client.js');
const SceneObserver = require('../web/observe.js');
const SecondSightChat = require('../web/desktop-chat.js');
const SecondSightJourney = require('../web/journey.js');
const SecondSightTravelGuide = require('../web/travel-guide.js');
const SecondSightSaved = require('../web/saved-results.js');
const SecondSightSources = require('../web/sources.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
const result = () => ({ state: { id: 'a', revision: 1, status: 'active', domain: 'aid', goal: '助视器比较' }, answer: '先确认使用距离', speech: '先确认使用距离', evidence: [], changes: [], warnings: [], missing: [], next_steps: [] });

function fakeClock() {
  let now = 0; let nextId = 0; const timers = new Map();
  const schedule = (fn, delay, repeat) => { const id = ++nextId; timers.set(id, { fn, at: now + delay, repeat }); return id; };
  return {
    setTimeout: (fn, delay) => schedule(fn, delay, 0), clearTimeout: id => timers.delete(id),
    setInterval: (fn, delay) => schedule(fn, delay, delay), clearInterval: id => timers.delete(id),
    advance(ms) {
      const end = now + ms;
      while (true) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due; now = timer.at;
        if (timer.repeat) timer.at += timer.repeat; else timers.delete(id);
        timer.fn();
      }
      now = end;
    },
  };
}

function page(overrides = {}) {
  let realtimeOptions; const realtimeCalls = [];
  const realtime = { active: false, state: 'idle', start(value) { realtimeCalls.push(['start', value]); this.active = true; this.state = 'listening'; realtimeOptions.onState('listening', '已连接'); }, stop(value) { if (!this.active) return; realtimeCalls.push(['stop', value]); this.active = false; this.state = 'idle'; realtimeOptions.onState('idle'); }, interrupt() { realtimeCalls.push(['interrupt']); }, resumeAudio() {} };
  const elements = new Map(); let doc; let recorder; const audios = []; const turns = []; const images = []; const offlineRenders = []; const frameDraws = []; const documentEvents = new Map();
  class Element {
    get ownerDocument() { return doc; }
    constructor(id = '') { this.id = id; this.srcObject = null; this.hidden = false; this.open = false; this.disabled = false; this.value = ''; this.checked = false; this.children = []; this.listeners = {}; this.attributes = {}; this.style = { setProperty() {} }; this.classList = { toggle() {} }; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(listener => listener !== fn); }
    dispatch(type, properties = {}) { const event = { preventDefault() {}, target: this, ...properties }; for (const fn of this.listeners[type] || []) fn(event); }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    focus(options) { doc.activeElement = this; this.focusOptions = options; }
    querySelectorAll() { return this.children; }
    getClientRects() { return [1]; }
    getBoundingClientRect() { return overrides.micBounds; }
    showModal() { this.open = true; }
    close() { this.open = false; if (overrides.asyncDialogClose) queueMicrotask(() => this.dispatch('close')); else this.dispatch('close'); }
    click() { this.dispatch('click'); }
    play() {
      if (this.id === 'camera-video') { this.videoWidth ??= 640; this.videoHeight ??= 480; this.readyState ??= 4; this.paused = false; }
      return Promise.resolve();
    }
    pause() { this.pauseCalls = (this.pauseCalls || 0) + 1; }
    load() {}
    getContext() { return { drawImage(...args) { frameDraws.push(args); } }; }
    toDataURL() { return overrides.frameData ? overrides.frameData() : 'data:image/jpeg;base64,/9j/dGVzdA=='; }
  }
  const html = fs.readFileSync(path.join(__dirname, '../web/index.html'), 'utf8');
  for (const [, id, tail] of html.matchAll(/id="([^"]+)"([^>]*)/g)) {
    const element = new Element(id); elements.set(id, element);
    const pressed = /aria-pressed="([^"]+)"/.exec(tail);
    if (pressed) element.setAttribute('aria-pressed', pressed[1]);
  }
  doc = { visibilityState: overrides.autoCamera && !overrides.hidden ? 'visible' : 'hidden', getElementById: id => elements.get(id), body: new Element(), documentElement: new Element(), activeElement: new Element(), createElement: () => new Element(), querySelectorAll: () => [], addEventListener: (type, fn) => documentEvents.set(type, fn) };
  const api = { turn: async body => { turns.push(body); return result(); }, synthesize: async () => new Blob(['audio']), transcribe: async () => '语音文本', health: async () => ({ ok: true }), ...overrides.api };
  const tracks = [{ stop() {} }];
  const saved = new Map([[TaskClient.PREFERENCES_KEY, JSON.stringify({ autoSpeak: overrides.autoSpeak || false })], ['ss_cfg', JSON.stringify({ rate: 1.2, legacy: true })]]);
  const window = { localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) }, addEventListener() {}, AudioContext: class { async decodeAudioData() { if (overrides.decodeError) throw overrides.decodeError; return overrides.decodedAudio || { length: 1600, duration: 0.1, sampleRate: 16000, numberOfChannels: 1, getChannelData: () => new Float32Array(1600) }; } close() { return Promise.resolve(); } }, OfflineAudioContext: class {
    constructor(channels, length, rate) { this.channels = channels; this.length = length; this.rate = rate; this.destination = {}; offlineRenders.push(this); }
    createBufferSource() { this.source = { connect: target => { this.connectedTo = target; }, start: () => { this.started = true; } }; return this.source; }
    startRendering() { return overrides.renderAudio ? overrides.renderAudio(this) : Promise.resolve({ getChannelData: () => new Float32Array(this.length).fill(0.25) }); }
  } };
  class Recorder {
    static isTypeSupported() { return true; }
    constructor(stream, options) { recorder = this; this.state = 'inactive'; this.mimeType = 'audio/webm'; this.options = options; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['audio']) }); this.onstop?.(); }
  }
  window.speechSynthesis = overrides.speechSynthesis;
  if (overrides.storage) window.localStorage = overrides.storage;
  window.matchMedia = () => ({ matches: Boolean(overrides.mobile), addEventListener() {} });
  window.confirm = overrides.confirm || (() => true);
  window.RTCPeerConnection = class {};
  const context = { document: doc, window, navigator: { mediaDevices: { getUserMedia: overrides.getUserMedia || (async () => ({ getTracks: () => tracks })), enumerateDevices: overrides.enumerateDevices } }, TaskClient, SceneObserver, TaskAPI: { createTaskAPI: () => api }, MediaRecorder: Recorder, Image: class { constructor() { images.push(this); this.naturalWidth = 100; this.naturalHeight = 100; } }, Blob, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} }, Audio: class extends Element {
    constructor() { super(); audios.push(this); }
    play() { return overrides.playAudio ? overrides.playAudio(audios.length) : super.play(); }
  }, SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }, DOMException, AbortController, setTimeout, clearTimeout, setInterval, clearInterval, console, Float32Array, ...overrides.clock };
  context.SecondSightRealtime = { createRealtime(options) { realtimeOptions = options; return realtime; } };
  context.SecondSightChat = SecondSightChat;
  context.SecondSightJourney = SecondSightJourney;
  context.SecondSightTravelGuide = SecondSightTravelGuide;
  context.SecondSightSaved = SecondSightSaved;
  context.SecondSightSources = SecondSightSources;
  if (overrides.cameraCapture) context.SecondSightCamera = overrides.cameraCapture;
  if (overrides.speech) context.SecondSightSpeech = { createSpeech: () => overrides.speech };
  const createElement = doc.createElement;
  doc.createElement = tag => { const element = createElement(); element.tagName = tag.toUpperCase(); return element; };
  if (overrides.initialFocus) doc.activeElement = elements.get(overrides.initialFocus);
  // Existing focused regressions mount without the automatic visible-page lifecycle.
  // Automatic camera cases opt into a visible mount or dispatch show() explicitly.
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), context);
  if (!overrides.hidden) doc.visibilityState = 'visible';
  return { get: id => elements.get(id), turns, audios, images, saved, offlineRenders, frameDraws, realtime, realtimeCalls, realtimeOptions: () => realtimeOptions, active: () => doc.activeElement, recorder: () => recorder,
    hide() { doc.visibilityState = 'hidden'; documentEvents.get('visibilitychange')?.(); },
    show() { doc.visibilityState = 'visible'; documentEvents.get('visibilitychange')?.(); } };
}

function descendants(element) { return [element, ...(element.children || []).flatMap(descendants)]; }
const child = (ui, container, id) => descendants(ui.get(container)).find(e => e.id === id);
const travelResponse = (body, revision = 0) => {
  const state = { id: body.state?.id || 'new-travel', revision, domain: 'travel', status: 'active', facts: [], journey: { legs: body.travel_update?.upserts || [] } };
  const base = { ...result(), state, answer: '行程已核对', speech: '行程已核对' };
  if (body.action === 'travel_draft') return { ...base, travel_draft: { task_id: state.id, base_revision: revision, upserts: body.text ? [{ id: 'l1', mode: 'rail', operator: 'CR', services: ['visual_assistance'], scope: 'mainland_domestic', departure_at: '2026-11-06T09:30:00+08:00' }] : [], remove_ids: [], summary: '请确认行程', missing: [] } };
  return { ...base, journey_view: { legs: state.journey.legs.map(leg => ({ ...leg, result: { answer: '本段结果', evidence: [], missing: [], warnings: [], next_steps: [], evaluated_at: '2026-11-05T12:00:00+08:00' } })), changed_leg_ids: state.journey.legs.map(x => x.id) } };
};

test('travel landing groups eight transport modes without any itinerary controls on mobile and desktop', async () => {
  for (const mobile of [true, false]) {
    const ui = page({ mobile }); ui.get('scene-travel').click();
    for (const mode of ['metro', 'bus', 'taxi', 'rail', 'air', 'coach', 'ferry', 'walk']) assert.ok(child(ui, 'travel-guide', `travel-mode-${mode}`));
    for (const id of ['journey-tools', 'journey-draft', 'journey-results', 'travel-manual', 'travel-draft-question', 'travel-apply-window', 'travel-follow-up']) assert.equal(ui.get(id), undefined);
    const text = descendants(ui.get('travel-guide')).map(e => e.textContent || '').join(' ');
    assert.match(text, /市内出行/); assert.match(text, /跨城出行/); assert.match(text, /步行接驳/);
    child(ui, 'travel-guide', 'travel-mode-metro').click(); child(ui, 'travel-guide', 'travel-topic-visual_assistance').click(); await tick();
    assert.equal(ui.turns[0].action, 'travel_info'); assert.deepEqual(ui.turns[0].travel_info, { mode: 'metro', service: 'visual_assistance', operator: null });
    assert.equal(ui.turns[0].travel_update, undefined);
  }
});


test('an old server draft response cannot bring back the removed itinerary form', async () => {
  const ui = page({ api: { turn: async body => travelResponse({ ...body, action: 'travel_draft' }) } });
  ui.get('scene-travel').click(); ui.get('question').value = '想了解明天的火车接应安排'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.get('journey-draft'), undefined); assert.equal(ui.get('answer').hidden, true);
  assert.match(ui.get('status').textContent, /选择需要的出行帮助/);
});


test('travel voice asks once through hold, keyboard toggle, or the desktop composer, without sending an existing draft', async () => {
  for (const control of ['hold', 'keyboard', 'composer']) {
    const calls = []; const ui = page({ mobile: control !== 'composer', api: {
      transcribe: async () => '高铁进站需要协助',
      turn: async body => { calls.push(body); return travelResponse(body); },
    } });
    ui.get('scene-travel').click(); ui.get('question').value = '另一个还没写完的问题';
    if (control === 'hold') {
      ui.get('mic').dispatch('pointerdown', { button: 0, pointerId: 19, isPrimary: true }); await tick();
      ui.get('mic').dispatch('pointerup', { pointerId: 19 }); ui.get('mic').dispatch('click', { detail: 1 });
    } else {
      const mic = ui.get(control === 'composer' ? 'composer-mic' : 'mic');
      mic.click(); await tick(); mic.click();
    }
    await tick();
    assert.equal(calls.length, 1, control);
    assert.equal(calls[0].text, '高铁进站需要协助'); assert.equal(calls[0].action, 'turn'); assert.equal(calls[0].dialogue_version, 1); assert.ok(calls[0].turn_id);
    assert.equal(ui.get('question').value, '另一个还没写完的问题', control);
    assert.equal(descendants(ui.get('desktop-chat')).filter(e => e.textContent === '高铁进站需要协助').length, 1);
  }
});

test('travel hold-to-talk handles an airline clarification without requiring a text send', async () => {
  const utterances = ['我带盲杖坐飞机，需要注意什么？', '实际承运是国航'];
  const calls = []; const ui = page({ mobile: true, speech: {
    supported: true, preparePlayback() {}, startRecording() { return { ready: Promise.resolve(), cancel() {}, finish: async () => utterances.shift() }; }
  }, api: { turn: async body => {calls.push(body); return travelResponse(body);} } });
  ui.get('scene-travel').click();
  for (const pointerId of [10, 11]) {
    ui.get('mic').dispatch('pointerdown', { button: 0, pointerId, isPrimary: true }); await tick();
    ui.get('mic').dispatch('pointerup', { pointerId }); await tick();
  }
  assert.equal(calls.length, 2); assert.equal(calls[0].text, '我带盲杖坐飞机，需要注意什么？');
  assert.equal(calls[1].text, '实际承运是国航'); assert.equal(calls[1].state.id, calls[0].state?.id || 'new-travel');
  assert.ok(calls.every(call => call.action === 'turn' && call.dialogue_version === 1 && !call.travel_info));
  assert.equal(ui.get('question').value, '');
});

test('spoken travel question uses ordinary advice and a late reply is dropped on new task', async () => {
  const calls = []; const wait = deferred();
  const ui = page({ api: { transcribe: async () => '明天乘飞机，需要导盲犬服务', turn: async body => { calls.push(body); return wait.promise; } } });
  ui.get('scene-travel').click(); ui.get('tap-mic').click(); await tick(); ui.get('tap-mic').click(); await tick();
  assert.equal(calls.length, 1); assert.match(calls[0].text, /导盲犬/);
  assert.equal(calls[0].action, 'turn'); assert.equal(calls[0].travel_update, undefined);
  ui.get('new-task').click(); wait.resolve(travelResponse(calls[0])); await tick();
  assert.equal(ui.get('journey-draft'), undefined); assert.equal(ui.get('answer').hidden, true);
});

test('all non-air transport topics query directly without carrier or ticket fields', async () => {
  for (const mode of ['metro', 'bus', 'taxi', 'coach', 'ferry', 'walk']) {
    const ui = page(); ui.get('scene-travel').click(); child(ui, 'travel-guide', `travel-mode-${mode}`).click();
    assert.equal(child(ui, 'travel-guide', 'travel-carrier-CA'), undefined);
    child(ui, 'travel-guide', 'travel-topic-visual_assistance').click(); await tick();
    assert.equal(ui.turns[0].travel_info.mode, mode); assert.equal(ui.turns[0].travel_info.operator, null);
    assert.equal(child(ui, 'travel-guide', 'travel-check-time'), undefined);
  }
});


test('old saved itinerary recheck returns to transport topics without submitting dates or opening forms', async () => {
  const leg = { id: 'old-leg', mode: 'rail', operator: 'CR', services: ['visual_assistance'], scope: 'mainland_domestic', departure_at: '2026-11-06T09:30:00+08:00', result: { answer: '历史建议', next_steps: [], missing: [], evidence: [], warnings: [] } };
  const old = SecondSightSaved.project({ ...result(), state: { domain: 'travel', goal: '旧铁路行程', journey: { legs: [leg] } }, journey_view: { legs: [leg] } });
  const ui = page({ storage: { getItem: key => key === SecondSightSaved.STORAGE_KEY ? JSON.stringify([old]) : null, setItem() {} } });
  ui.get('open-saved').click(); descendants(ui.get('saved-list')).find(e => e.textContent === '查看结果').click();
  ui.get('saved-recheck').click(); await tick();
  assert.equal(ui.turns.length, 0); assert.equal(ui.get('journey-draft'), undefined);
  assert.ok(child(ui, 'travel-guide', 'travel-topic-transfer'));
  assert.match(ui.get('status').textContent, /旧记录中的日期和行程没有用于本次查询/);
});


test('a browser storage failure is visible while the current result keeps its export action', async () => {
  const ui = page({ storage: { getItem(key) { if (key === TaskClient.PREFERENCES_KEY) return '{"autoSpeak":false}'; throw new Error('denied'); }, setItem() { throw new Error('quota'); } } });
  ui.get('scene-aid').click();
  ui.get('question').value = '核对这款辅具'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('save-result').click();
  assert.match(ui.get('save-status').textContent, /无法保存/);
  assert.equal(ui.get('result-save-actions').hidden, false);
  ui.get('open-saved').click(); assert.match(ui.get('saved-status').textContent, /无法保存/);
});

test('travel knowledge failure keeps the previous answer and retries the same selected topic', async () => {
  let fail = true; const calls = [];
  const ui = page({ api: { turn: async body => {
    calls.push(body);
    if (body.travel_info.service === 'guide_dog' && fail) { fail = false; throw new Error('服务暂未就绪，请稍后重试。'); }
    return travelResponse(body);
  } } });
  ui.get('scene-travel').click(); child(ui, 'travel-guide', 'travel-mode-rail').click();
  child(ui, 'travel-guide', 'travel-topic-visual_assistance').click(); await tick();
  child(ui, 'travel-guide', 'travel-topic-guide_dog').click(); await tick();
  assert.equal(ui.get('answer').hidden, false); assert.equal(ui.get('retry').hidden, false);
  ui.get('retry').click(); await tick();
  assert.equal(calls.at(-1).action, 'travel_info'); assert.equal(calls.at(-1).travel_info.service, 'guide_dog');
  assert.equal(ui.get('error-panel').hidden, true); assert.equal(ui.get('journey-draft'), undefined);
});


test('saved detail leads with results, avoids duplicate metadata and folds complete linked sources', async () => {
  const response = result(); response.evidence = [{ title: '厂家手册', location: '第18页', verified_on: '2026-11-05', url: 'https://example.com/manual', quote: '需要核对激活条件。'.repeat(40) }];
  response.missing = ['请确认套餐']; response.next_steps = ['联系卖家'];
  const ui = page({ api: { turn: async () => response } });
  ui.get('question').value = '核对辅具'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('save-result').click(); ui.get('open-saved').click();
  descendants(ui.get('saved-list')).find(e => e.textContent === '查看结果').click();
  const body = descendants(ui.get('saved-detail-body'));
  const text = body.map(e => e.textContent || '').join(' ');
  assert.match(text, /先确认使用距离/); assert.match(text, /请确认套餐/); assert.match(text, /联系卖家/);
  assert.doesNotMatch(text, /助视器比较|历史快照|保存时间/);
  assert.match(ui.get('saved-detail-time').textContent, /北京时间/);
  assert.doesNotMatch(ui.get('saved-detail-time').textContent, /T\d\d:|\.\d+Z/);
  const sources = body.find(e => e.tagName === 'DETAILS'); assert.ok(sources); assert.equal(sources.open, false);
  assert.equal(descendants(sources).find(e => e.tagName === 'A').href, 'https://example.com/manual');
  assert.ok(descendants(sources).some(e => e.textContent === response.evidence[0].quote));
});

test('realtime requires its own consent and the mic interrupts without closing the live connection', async () => {
  const ui = page({ mobile: true });
  ui.get('realtime-toggle').click();
  assert.equal(ui.get('realtime-consent').open, true); assert.equal(ui.realtimeCalls.length, 0);
  ui.get('realtime-confirm').click(); await tick();
  assert.equal(ui.realtimeCalls[0][0], 'start'); assert.equal(ui.get('realtime-panel').hidden, false);
  ui.get('tap-mic').click(); await tick();
  assert.equal(ui.realtimeCalls.at(-1)[0], 'interrupt'); assert.equal(ui.realtime.active, true); assert.equal(ui.recorder(), undefined);
  ui.hide();
});
test('realtime handoff preserves prior photos and draft and prepares an evidence question', async () => {
  const ui = page({ mobile: true }); await uploadPhotos(ui);
  ui.get('question').value = '之前的补充';
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.realtimeOptions().onTranscript('user', '这款到手就能朗读吗？', true);
  ui.get('realtime-handoff').click();
  assert.match(ui.get('question').value, /之前的补充/); assert.match(ui.get('question').value, /这款到手就能朗读吗/);
  assert.equal(ui.get('photos').children.length, 1); assert.equal(ui.realtime.active, false);
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns.at(-1).images.length, 1); assert.match(ui.turns.at(-1).text, /依据/);
});
test('background and scene switches stop realtime while compare needs two known products', async () => {
  const ui = page({ mobile: true });
  ui.get('scene-aid').click();
  assert.equal(ui.get('aid-compare').hidden, true);
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.hide(); assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.get('scene-travel').click(); assert.equal(ui.realtime.active, false);
});
test('inline reading does not open handoff and ignores an old turn transcript', async () => {
  const ui = page({ mobile: true });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions();
  rt.onSpeechStart({ itemId: 'one' }); rt.onTranscript('user', '请把文字朗读给我听。', true, { itemId: 'one' });
  assert.equal(ui.get('realtime-handoff').hidden, true);
  rt.onSpeechStart({ itemId: 'two' });
  assert.equal(ui.get('realtime-handoff').hidden, true);
  rt.onTranscript('user', '旧朗读问题', true, { itemId: 'one' });
  assert.equal(ui.get('realtime-handoff').hidden, true);
  rt.onTranscript('user', '再朗读一下这段文字。', true, { itemId: 'two' });
  assert.equal(ui.get('question').value, '');
  assert.equal(ui.realtime.active, true);
  assert.doesNotMatch(descendants(ui.get('desktop-chat')).map(e => e.textContent).join(' '), /旧朗读问题/);
});
test('full photo collection keeps realtime question and queues its frame until a slot is freed', async () => {
  const ui = page({ mobile: true }); await uploadPhotos(ui, 4);
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.get('camera-video').videoWidth = 640; ui.get('camera-video').videoHeight = 480;
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'one' }); rt.onSpeechEnd({ itemId: 'one' });
  rt.onTranscript('user', '这款套餐包含朗读吗？', true, { itemId: 'one' });
  ui.get('realtime-handoff').click();
  assert.match(ui.get('question').value, /这款套餐/); assert.equal(ui.get('photos').children.length, 4);
  assert.equal(ui.get('pending-realtime-note').hidden, false);
  ui.get('task-form').dispatch('submit'); await tick(); assert.equal(ui.turns.length, 1, 'only the inline semantic check ran; the blocked manual draft is not submitted');
  ui.get('photos').children[0].children.at(-1).children[1].click();
  assert.equal(ui.get('photos').children.length, 4); assert.equal(ui.get('pending-realtime-note').hidden, true);
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns.at(-1).images.length, 4); assert.match(ui.turns.at(-1).text, /这款套餐/);
});
test('explicit specs and specialty questions enter semantic checking without rewriting the parked draft', async () => {
  for (const question of ['请读一下屏幕尺寸和机身重量。', '这款到手就能朗读吗？', '请对比两款商品的参数。']) {
    const ui = page({ mobile: true }); ui.get('question').value = '已有补充';
    ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    ui.get('camera-video').videoWidth = 1280; ui.get('camera-video').videoHeight = 720;
    const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'one' }); rt.onSpeechEnd({ itemId: 'one' });
    assert.equal(rt.onTranscript('user', question, true, { itemId: 'one' }), false); await tick();
    assert.equal(ui.realtime.active, true); assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].text, question);
    assert.equal(ui.turns[0].dialogue_version, 1); assert.equal(ui.turns[0].focus_image_id, ui.turns[0].images[0].id);
    assert.equal(ui.get('question').value, '已有补充'); assert.equal(ui.get('photos').children.length, 0); ui.hide();
  }
});

test('ordinary object, color and general reading questions stay in realtime', async () => {
  for (const question of ['这是什么物品？', '杯子是什么颜色？', '请读一下这张图上的文字。', '请把文字朗读给我听。']) {
    const ui = page({ mobile: true }); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'one' }); rt.onSpeechEnd({ itemId: 'one' });
    rt.onTranscript('user', question, true, { itemId: 'one' });
    assert.equal(ui.realtime.active, true, question); assert.equal(ui.get('question').value, '');
    await tick(); assert.ok(ui.get('realtime-answer').textContent);
    const checked = ui.get('realtime-answer').textContent; rt.onTranscript('assistant', '迟到的原生回答', false);
    assert.equal(ui.get('realtime-answer').textContent, checked);
    ui.hide();
  }
});

test('package shelf-life is verified in place without exiting realtime or opening a draft', async () => {
  for (const question of ['看一下这个产品的保质期', '这个什么时候生产的？', '看看有效期到哪天', '这瓶过期了吗？', '还能喝吗？']) {
    const checks = [];
    const ui = page({ mobile: true, api: { turn: async (body, options) => { checks.push({ body, options }); return { ...result(), answer: '没有读到保质期，请翻到包装背面。' }; } } });
    ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    ui.get('camera-video').videoWidth = 1280; ui.get('camera-video').videoHeight = 720;
    const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'expiry' }); rt.onSpeechEnd({ itemId: 'expiry' });
    assert.equal(rt.onTranscript('user', question, true, { itemId: 'expiry' }), false);
    await tick();
    assert.equal(ui.realtime.active, true, question);
    assert.equal(ui.turns.length, 0);
    assert.equal(ui.get('question').value, '');
    assert.equal(ui.get('photos').children.length, 0);
    assert.equal(checks[0].body.dialogue_version, 1); assert.equal(checks[0].body.text, question);
    assert.equal(checks[0].body.focus_image_id, checks[0].body.images[0].id);
    assert.match(ui.get('realtime-answer').textContent, /没有读到保质期/);
    ui.hide();
  }
});
test('a new realtime question invalidates an unfinished label check and next-frame follow-up stays inline', async () => {
  const old = deferred(); const calls = [];
  const ui = page({ mobile: true, api: { turn: (body, options) => { calls.push({ ...options, body }); return calls.length === 1 ? old.promise : Promise.resolve({ ...result(), answer: '保质期12个月。' }); } } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.get('camera-video').videoWidth = 1280; ui.get('camera-video').videoHeight = 720;
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'a' });
  rt.onTranscript('user', '面包保质期多久', true, { itemId: 'a' });
  rt.onSpeechStart({ itemId: 'b' });
  assert.equal(calls[0].signal.aborted, true);
  rt.onTranscript('user', '现在能看清了吗', true, { itemId: 'b' }); await tick();
  assert.equal(calls.length, 2); assert.equal(calls[1].body.text, '现在能看清了吗'); assert.equal(ui.realtime.active, true);
  old.resolve({ ...result(), answer: '旧日期' }); await tick();
  assert.equal(ui.get('realtime-answer').textContent, '保质期12个月。'); ui.hide();
});
test('speaking an inline verified label keeps realtime connected and interruption stops local audio', async () => {
  const ui = page({ mobile: true, autoSpeak: true, api: { turn: async () => ({ ...result(), answer: '保质期12个月。' }) } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.get('camera-video').videoWidth = 1280; ui.get('camera-video').videoHeight = 720;
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'expiry' });
  rt.onTranscript('user', '保质期多久', true, { itemId: 'expiry' }); await tick();
  assert.equal(ui.realtime.active, true); assert.equal(ui.audios.length, 1);
  rt.onSpeechStart({ itemId: 'next' });
  assert.ok(ui.audios[0].pauseCalls > 0); assert.equal(ui.realtime.active, true); ui.hide();
});
test('a topic change beginning with now or then does not repeat the previous label check', async () => {
  const checks=[];const ui=page({mobile:true,api:{turn:async body=>{checks.push(body);return {...result(),answer:'没有读到日期。'};}}});
  ui.get('realtime-toggle').click();ui.get('realtime-confirm').click();await tick();
  ui.get('camera-video').videoWidth=1280;ui.get('camera-video').videoHeight=720;
  const rt=ui.realtimeOptions();rt.onSpeechStart({itemId:'a'});rt.onTranscript('user','保质期多久',true,{itemId:'a'});await tick();
  rt.onSpeechStart({itemId:'b'});assert.equal(rt.onTranscript('user','那这个杯子是什么颜色',true,{itemId:'b'}),false);
  assert.equal(checks.length,2);assert.equal(checks[1].text,'那这个杯子是什么颜色');assert.equal(checks[1].dialogue_version,1);assert.equal(ui.realtime.active,true);ui.hide();
});
test('ending realtime also stops replay of an ordinary realtime answer', async () => {
  const ui = page({ mobile: true });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.realtimeOptions().onTranscript('assistant', '这是红色杯子。', true);
  ui.get('realtime-replay').click(); await tick();
  assert.equal(ui.audios.length, 1);
  ui.get('realtime-toggle').click();
  assert.ok(ui.audios[0].pauseCalls > 0); assert.equal(ui.realtime.active, false);
});
test('quick result does not inherit a failed task retry panel', async () => {
  const ui = page({ mobile: true, api: { turn: async () => { throw new Error('旧任务失败'); }, health: async () => ({ok:true,local_ocr:false}), visual: async () => ({text:'新图文字',has_content:true}) } });
  await uploadPhotos(ui); ui.get('question').value='看看';ui.get('task-form').dispatch('submit');await tick();
  assert.equal(ui.get('error-panel').hidden, false);
  ui.get('quick-read').click();await tick();
  assert.equal(ui.get('quick-result').hidden, false);assert.equal(ui.get('error-panel').hidden, true);
});
test('mobile look attachment preview opens a visible image dialog and preserves the editor', async () => {
  const ui=page({mobile:true});await uploadPhotos(ui);
  ui.get('type-question').click();ui.get('question').value='想问这张图';ui.get('attachment-summary').click();
  assert.equal(ui.get('chat-image-dialog').open, true);
  assert.equal(ui.get('question').value,'想问这张图');
  assert.notEqual(ui.active(),ui.get('materials-summary'));
});

test('mobile switching task, quick result and new image exposes one current result only', async () => {
  const ui = page({ mobile: true, api: { health: async () => ({ ok: true, local_ocr: false }), visual: async () => ({ text: '当前图片文字', has_content: true }) } });
  await uploadPhotos(ui);
  ui.get('question').value = '这是什么'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.get('answer').hidden, false);
  assert.equal(ui.get('task-panel').hidden, true); assert.equal(ui.get('result-save-actions').hidden, true);
  ui.get('quick-read').click(); await tick();
  assert.equal(ui.get('quick-result').hidden, false); assert.equal(ui.get('answer').hidden, true);
  await uploadPhotos(ui);
  assert.equal(ui.get('photos').children.length, 1);
  assert.equal(ui.get('quick-result').hidden, true); assert.equal(ui.get('answer').hidden, true);
  ui.get('question').value = '新图是什么'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns.at(-1).state.id, 'a'); assert.equal(ui.turns.at(-1).images.length, 1);
  assert.equal(ui.turns.at(-1).images[0].id, 'photo-2');
});
test('new look upload discards a queued old realtime image and its untouched generated draft', async () => {
  const ui=page({mobile:true});await uploadPhotos(ui,4);
  ui.get('realtime-toggle').click();ui.get('realtime-confirm').click();await tick();
  ui.get('camera-video').videoWidth=1280;ui.get('camera-video').videoHeight=720;
  const rt=ui.realtimeOptions();rt.onSpeechStart({itemId:'a'});rt.onTranscript('user','这款套餐包含朗读吗',true,{itemId:'a'});
  ui.get('realtime-handoff').click(); assert.equal(ui.get('pending-realtime-note').hidden,false);
  await uploadPhotos(ui);
  assert.equal(ui.get('photos').children.length,1);assert.equal(ui.get('question').value,'');
  ui.get('question').value='新图是什么';ui.get('task-form').dispatch('submit');await tick();
  assert.equal(ui.turns.at(-1).images.length,1);assert.equal(ui.turns.at(-1).state,null, 'the cancelled inline check never committed');
});
test('automatic evidence checking narrates only the committed answer and stays in realtime', async () => {
  const spoken = [];
  const ui = page({ mobile: true, autoSpeak: true, api: {
    turn: async () => ({ ...result(), message: { id: 'checked', text: '没有找到这款商品的重量依据，请补充型号。' }, speech: '隐藏的额外建议' }),
    synthesize: async text => { spoken.push(text); return new Blob(['checked answer']); },
  } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'one' }); rt.onSpeechEnd({ itemId: 'one' });
  rt.onTranscript('user', '请读机身重量。', true, { itemId: 'one' }); await tick();
  assert.equal(ui.realtime.active, true); assert.equal(spoken.join(''), ui.get('realtime-answer').textContent);
  assert.doesNotMatch(spoken.join(''), /隐藏|105|123|重量是/); ui.hide();
});

async function uploadPhotos(ui, count = 1) {
  const start = ui.images.length;
  ui.get('photo-files').files = Array.from({ length: count }, () => ({ type: 'image/png', size: 100 }));
  ui.get('photo-files').dispatch('change');
  for (let i = 0; i < count; i++) { ui.images[start + i].onload(); await tick(); }
}

test('aid scene submits ordinary needs without manual branch selection', async () => {
  const ui = page(); ui.get('scene-aid').click();
  assert.equal(ui.get('aid-entry-needs'), undefined);
  assert.equal(ui.get('aid-entry-product'), undefined);
  ui.get('question').value = '帮我解决阅读困难'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].scene, 'aid'); assert.equal(ui.turns[0].shopping_entry, undefined);
  assert.equal(ui.turns[0].images.length, 0);
  ui.get('question').value = '主要在家听书'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[1].state.id, 'a'); assert.equal(ui.turns[1].shopping_entry, undefined);
});

test('aid photo-only input uses the same composer without an invented model', async () => {
  const ui = page({ mobile: true }); ui.get('scene-aid').click();
  await uploadPhotos(ui);
  assert.equal(ui.get('send').hidden, false);
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].shopping_entry, undefined);
  assert.equal(ui.turns[0].scene, 'aid'); assert.equal(ui.turns[0].images.length, 1);
  assert.doesNotMatch(ui.turns[0].text, /Snow|盲杖|已选套餐/);
});

test('a new product message preserves conversation and a new task clears it', async () => {
  const ui = page(); ui.get('scene-aid').click();
  ui.get('question').value = '想买听书机'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('question').value = '这台听书机型号是Book-A'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[1].shopping_entry, undefined); assert.equal(ui.turns[1].state.id, 'a');
  ui.get('new-task').click();
  ui.get('question').value = '想买一个辅助读书的工具'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[2].state, null); assert.equal(ui.turns[2].shopping_entry, undefined);
});

test('ordinary aid send can include the current camera frame', async () => {
  const ui = page({ mobile: true }); ui.get('scene-aid').click();
  ui.get('aid-start-camera').click(); await tick();
  ui.get('camera-video').videoWidth = 1280; ui.get('camera-video').videoHeight = 720;
  ui.get('question').value = '帮我看一下'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].images.length, 1);
  assert.equal(ui.turns[0].shopping_entry, undefined);
});

test('a spoken buying request uses the shared service without ambient footage or a UI scene rewrite', async () => {
  const ui = page(); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const live = ui.realtimeOptions(); live.onSpeechStart({ itemId: 'purchase' });
  assert.equal(live.onTranscript('user', '我想买听书机，预算五百元', true, { itemId: 'purchase' }), false); await tick();
  assert.equal(ui.realtime.active, true); assert.equal(ui.turns.length, 1);
  assert.equal(ui.turns[0].text, '我想买听书机，预算五百元'); assert.equal(ui.turns[0].images.length, 0);
  assert.equal(ui.turns[0].scene, 'look'); assert.equal(ui.turns[0].dialogue_version, 1);
  assert.equal(ui.get('scene-look').attributes['aria-pressed'], 'true'); ui.hide();
});

test('an aid-to-air question keeps its canonical context without overwriting a separate travel snapshot', async () => {
  const requests = [];
  const ui = page({ api: { turn: async body => { requests.push(body); return { ...result(), state: { ...result().state,
    id: body.state?.id || body.scene, revision: (body.state?.revision || 0) + 1 }, meta: { dialogue_scene: 'travel' } }; } } });
  const put = async text => { ui.get('question').value = text; ui.get('task-form').dispatch('submit'); await tick(); };
  ui.get('scene-travel').click(); await put('铁路导盲犬');
  ui.get('scene-aid').click(); await put('预算两百，第一件是盲杖。');
  ui.get('question').value = '未发送的折叠要求'; ui.get('realtime-toggle').click(); await tick();
  ui.realtimeOptions().onTranscript('user', '那我带它坐飞机呢？', true); await tick();
  assert.equal(ui.realtime.active, true); assert.equal(requests.at(-1).text, '那我带它坐飞机呢？');
  assert.equal(requests.at(-1).state.id, 'aid'); assert.equal(requests.at(-1).scene, 'aid');
  assert.equal(ui.get('question').value, '未发送的折叠要求');
  ui.get('scene-travel').click(); await put('准备好了'); assert.equal(requests.at(-1).state.id, 'travel');
  ui.get('scene-aid').click(); assert.equal(ui.get('question').value, '未发送的折叠要求');
  await put('那这个呢？'); assert.equal(requests.at(-1).state.id, 'aid'); assert.equal(ui.realtime.active, false);
});

test('speech preserves ambiguous pronouns and corrections for semantic interpretation', async () => {
  const ui = page(); ui.get('scene-aid').click(); ui.get('question').value = '我想买盲杖';
  ui.get('task-form').dispatch('submit'); await tick(); ui.get('realtime-toggle').click(); await tick();
  const rt = ui.realtimeOptions();
  for (const text of ['那我带他坐飞机呢。', '我指的是盲杖。', '还不确定']) {
    rt.onTranscript('user', text, true); await tick();
    assert.equal(ui.turns.at(-1).text, text); assert.equal(ui.turns.at(-1).dialogue_version, 1);
    assert.equal(ui.turns.at(-1).action, 'turn'); assert.equal(ui.turns.at(-1).travel_info, undefined);
  }
  assert.equal(ui.turns.length, 4); assert.equal(ui.realtime.active, true); ui.hide();
});

test('a generic mainland rule card never replaces a specific itinerary, battery or carrier question', async () => {
  for (const text of ['我坐飞机去东京，实际承运是东航，怎么带盲杖？',
    '东航实际承运的飞机，助视器带两个 160Wh 备用电芯，能随身吗？',
    '我在国航买了飞机票，国航实际承运吗？能带盲杖吗？']) {
    const ui = page(); ui.get('scene-aid').click(); ui.get('question').value = text;
    ui.get('task-form').dispatch('submit'); await tick();
    assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].action, 'turn');
    assert.equal(ui.turns[0].scene, 'aid'); assert.equal(ui.turns[0].dialogue_version, 1); assert.equal(ui.turns[0].travel_info, undefined); assert.equal(ui.turns[0].text, text);
  }
});

test('purchase preferences and dated rail questions preserve original text without keyword scene routing', async () => {
  const ui = page();
  const put = async text => { ui.get('question').value = text; ui.get('task-form').dispatch('submit'); await tick(); };
  await put('我想买一根坐高铁也方便携带的盲杖');
  assert.equal(ui.turns.at(-1).scene, 'look'); assert.equal(ui.turns.at(-1).images.length, 0);
  await put('高铁还有四小时，怎么申请进站引导？');
  assert.equal(ui.turns.at(-1).scene, 'look'); assert.equal(ui.turns.at(-1).dialogue_version, 1); assert.equal(ui.turns.at(-1).action, 'turn');
  assert.equal(ui.turns.at(-1).text, '高铁还有四小时，怎么申请进站引导？');
});

test('a product request to read expiry labels is not mistaken for inspecting current food', async () => {
  const ui = page(); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const live = ui.realtimeOptions();
  live.onSpeechStart({ itemId: 'label-reader' });
  live.onTranscript('user', '我想买能读保质期的智能眼镜', true, { itemId: 'label-reader' }); await tick();
  assert.equal(ui.realtime.active, true);
  assert.equal(ui.get('scene-look').attributes['aria-pressed'], 'true');
  assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].text, '我想买能读保质期的智能眼镜');
  assert.equal(ui.turns[0].images.length, 0); assert.equal(ui.turns[0].dialogue_version, 1); ui.hide();
});

test('photo, quick reading and realtime fragments share one full-text conversation',async()=>{
  const long='第一行文字\n第二行日期与说明。'.repeat(35);
  const ui=page({mobile:true,api:{health:async()=>({ok:true,local_ocr:false}),visual:async()=>({text:long,has_content:true}),turn:async()=>({...result(),answer:'保质期12个月。'})}});
  await uploadPhotos(ui);ui.get('question').value='这是什么';ui.get('task-form').dispatch('submit');await tick();
  ui.get('quick-read').click();await tick();
  assert.ok(descendants(ui.get('desktop-chat')).some(e=>e.textContent===long),'full OCR text stays in the shared log');
  ui.get('realtime-toggle').click();ui.get('realtime-confirm').click();await tick();
  ui.get('camera-video').videoWidth=1280;ui.get('camera-video').videoHeight=720;
  const rt=ui.realtimeOptions();rt.onSpeechStart({itemId:'one'});rt.onTranscript('user','聊聊天',true,{itemId:'one'});
  rt.onTranscript('assistant','红色',false);rt.onTranscript('assistant','这是红色杯子。',true);
  let rows=descendants(ui.get('desktop-chat')).filter(e=>e.className==='chat-turn');
  assert.equal(rows.length,3);assert.ok(descendants(rows[2]).some(e=>e.textContent==='这是红色杯子。'));
  rt.onSpeechStart({itemId:'two'});rt.onTranscript('user','保质期多久',true,{itemId:'two'});await tick();
  rows=descendants(ui.get('desktop-chat')).filter(e=>e.className==='chat-turn');assert.equal(rows.length,4);
  assert.ok(descendants(rows[3]).some(e=>e.textContent==='保质期12个月。'));assert.equal(ui.realtime.active,true);
  ui.hide();
});

test('quick failure retries the same message',async()=>{
  let fail=true;
  const ui=page({mobile:true,api:{health:async()=>({ok:true,local_ocr:false}),visual:async()=>{if(fail)throw new Error('识别失败');return {text:'重试文字',has_content:true};}}});
  await uploadPhotos(ui);ui.get('quick-read').click();await tick();
  const row=ui.get('desktop-chat').children[0];
  const retry=descendants(row).find(e=>e.className==='chat-retry');assert.ok(retry&&!retry.hidden);
  fail=false;retry.click();await tick();
  assert.equal(ui.get('desktop-chat').children.length,1);assert.ok(descendants(row).some(e=>e.textContent==='重试文字'));
});

test('camera-ready copy is not persistent and replay last answer is available in More',async()=>{
  const ui=page({mobile:true});ui.get('open-camera').click();await tick();
  assert.equal(ui.get('status').textContent,'');assert.equal(ui.get('camera-help').textContent,'相机已开启');
  ui.get('question').value='看看';ui.get('task-form').dispatch('submit');await tick();
  ui.get('more').click();assert.equal(ui.get('more-replay').disabled,false);ui.get('more-replay').click();await tick();
  assert.equal(ui.audios.length,1);ui.get('stop-speech').click();
});

test('replaying a previous answer cancels a pending label check and prevents late speech',async()=>{
  const wait=deferred(),spoken=[];let signal;
  const ui=page({mobile:true,autoSpeak:true,api:{turn:(_body,opts)=>{signal=opts.signal;return wait.promise;},synthesize:async text=>{spoken.push(text);return new Blob(['voice']);}}});
  ui.get('realtime-toggle').click();ui.get('realtime-confirm').click();await tick();
  ui.get('camera-video').videoWidth=1280;ui.get('camera-video').videoHeight=720;
  const r=ui.realtimeOptions();r.onSpeechStart({itemId:'a'});r.onTranscript('user','聊聊天',true,{itemId:'a'});r.onTranscript('assistant','这是红色。',true);
  r.onSpeechStart({itemId:'b'});r.onTranscript('user','保质期多久',true,{itemId:'b'});
  ui.get('more').click();ui.get('more-replay').click();await tick();
  assert.equal(signal.aborted,true);wait.resolve({...result(),answer:'迟到的保质期12个月。'});await tick();
  assert.ok(!spoken.join('').includes('保质期'));assert.equal(ui.realtime.active,true);ui.hide();
});

test('realtime failure settles the pending conversation row and readiness has a live announcement',async()=>{
  const ui=page({mobile:true});ui.get('open-camera').click();await tick();
  assert.equal(ui.get('camera-ready-status').textContent,'相机已开启');
  ui.get('realtime-toggle').click();ui.get('realtime-confirm').click();await tick();
  const r=ui.realtimeOptions();r.onSpeechStart({itemId:'a'});r.onTranscript('user','聊聊天',true,{itemId:'a'});
  r.onState('speaking','正在回答');r.onState('listening','这次未能完成回答，请再说一次，或使用文字提问。');
  const row=ui.get('desktop-chat').children.at(-1),states=descendants(row).filter(e=>e.className==='chat-state');
  assert.equal(states[0].hidden,false);assert.doesNotMatch(states[0].textContent,/正在回答/);ui.hide();
});

test('inline composer swaps empty microphone for send and preserves its draft when closed', () => {
  const ui = page({ mobile: true });
  ui.get('type-question').click();
  assert.equal(ui.active(), ui.get('question'));
  assert.equal(ui.get('composer-mic').hidden, false);
  assert.equal(ui.get('send').hidden, true);
  const initialStatus = ui.get('status').textContent;
  ui.get('question').value = '这款助视器能朗读吗？'; ui.get('question').dispatch('input');
  assert.equal(ui.get('composer-mic').hidden, true);
  assert.equal(ui.get('send').hidden, false);
  assert.equal(ui.get('status').textContent, initialStatus, 'typing must not repeatedly announce input updates');
  ui.get('close-editor').click();
  assert.equal(ui.get('question').value, '这款助视器能朗读吗？');
  ui.get('type-question').click();
  ui.get('question').value = ' '; ui.get('question').dispatch('input');
  assert.equal(ui.get('composer-mic').hidden, false);
  assert.equal(ui.get('send').hidden, true);
});

test('inline composer does not submit a Chinese candidate while composition is active', async () => {
  const ui = page({ mobile: true }); ui.get('type-question').click();
  ui.get('question').dispatch('compositionstart');
  ui.get('question').value = '助视器'; ui.get('question').dispatch('input');
  ui.get('question').dispatch('keydown', { key: 'Enter', isComposing: true });
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns.length, 0);
  ui.get('question').dispatch('compositionend');
  ui.get('question').dispatch('keydown', { key: 'Enter', shiftKey: true }); await tick();
  assert.equal(ui.turns.length, 0);
  ui.get('question').dispatch('keydown', { key: 'Enter' }); await tick();
  assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].text, '助视器');
});

test('inline microphone transcribes into the editor and waits for explicit send', async () => {
  const ui = page({ mobile: true, api: { transcribe: async () => '我想了解这款助视器' } });
  ui.get('type-question').click(); ui.get('composer-mic').click(); await tick();
  assert.equal(ui.recorder().state, 'recording');
  assert.equal(ui.get('composer-mic').attributes['aria-label'], '结束录音');
  ui.get('composer-mic').click(); await tick();
  assert.equal(ui.turns.length, 0);
  assert.equal(ui.get('question').value, '我想了解这款助视器');
  assert.equal(ui.get('send').hidden, false); assert.equal(ui.get('composer-mic').hidden, true);
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].text, '我想了解这款助视器');
});

test('attachments are available on demand without losing the inline draft', async () => {
  const ui = page({ mobile: true }); ui.get('scene-aid').click(); await uploadPhotos(ui);
  ui.get('question').value = '这台的型号是什么？'; ui.get('type-question').click();
  assert.equal(ui.get('materials-panel').open, false);
  assert.equal(ui.get('attachment-summary').hidden, false);
  ui.get('attachment-summary').click();
  assert.equal(ui.get('materials-panel').open, true);
  assert.equal(ui.active(), ui.get('materials-summary'));
  ui.get('type-question').click();
  assert.equal(ui.get('materials-panel').open, false);
  assert.equal(ui.get('question').value, '这台的型号是什么？');
  assert.equal(ui.get('photos').children.length, 1);
});

test('closing the aid camera returns focus to a visible control', async () => {
  for (const mobile of [false, true]) {
    const ui = page({ mobile }); ui.get('scene-aid').click();
    await uploadPhotos(ui);
    ui.get('type-question').click();
    ui.get('open-camera').click(); await tick();
    ui.get('close-camera').click();
    assert.equal(ui.active(), ui.get(mobile ? 'question' : 'desktop-camera'));
    assert.equal(ui.get('photos').children.length, 1);
  }
});

test('mobile More opens secondary actions and returns focus when closed', () => {
  const ui = page({ mobile: true });
  const more = ui.get('more');
  assert.ok(more, 'the compact dock needs a More control');
  more.focus(); more.click();
  assert.equal(ui.get('more-dialog').open, true);
  ui.get('close-more').click();
  assert.equal(ui.get('more-dialog').open, false);
  assert.equal(ui.active(), more);
  ui.get('type-question').click();
  assert.equal(ui.active(), ui.get('question'));
});

test('screen-reader activation starts and finishes recording through the main control', async () => {
  const ui = page({ mobile: true });
  ui.get('mic').focus(); ui.get('mic').click(); await tick();
  assert.equal(ui.get('more-dialog').open, false);
  assert.equal(ui.get('mic-label').textContent, '结束录音');
  assert.equal(ui.active(), ui.get('mic'));
  ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0 });
  ui.get('mic').click(); await tick();
  assert.equal(ui.turns.length, 0); assert.equal(ui.get('question').value, '语音文本');
  assert.equal(ui.active(), ui.get('question'));
  ui.get('task-form').dispatch('submit'); await tick(); assert.equal(ui.turns.length, 1);
  assert.equal(ui.get('mic-label').textContent, '按住说话');
});

test('local OCR exposes literal text and keeps the same attachment and draft for an explicit cloud turn', async () => {
  let image;
  const original = '型号 A\n<img src=x>';
  const ui = page({ api: { localOCR: async data => { image = data; return { status: 'ok', text: original }; } } });
  ui.get('question').value = '看这个型号'; ui.get('question').dispatch('input');
  await uploadPhotos(ui);
  assert.match(ui.get('status').textContent, /照片.*本机读字/);
  assert.equal(ui.get('ocr-photo-field').hidden, true);
  assert.equal(ui.get('ocr-continue').hidden, true);
  ui.get('read-local').click(); await tick();
  assert.equal(ui.get('ocr-text').textContent, original);
  assert.equal(ui.get('ocr-continue').hidden, false);
  assert.equal(ui.get('answer').hidden, true);
  assert.equal(ui.turns.length, 0);
  ui.get('ocr-continue').click();
  assert.equal(ui.active(), ui.get('question'));
  assert.equal(ui.get('question').value, '看这个型号');
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].images[0].data_url, image);
  assert.equal(ui.turns[0].focus_image_id, ui.turns[0].images[0].id);
  assert.equal(ui.turns[0].text, '看这个型号');
});

test('capture announces that a photo is ready to read and makes it the current material', async () => {
  const ui = page({ api: { localOCR: async () => ({ status: 'ok', text: '拍照识别原文' }) } });
  ui.get('camera').click(); await tick();
  ui.get('camera-video').videoWidth = 100; ui.get('camera-video').videoHeight = 100;
  ui.get('capture').click();
  assert.match(ui.get('status').textContent, /照片已拍好.*本机读字/);
  assert.equal(ui.get('camera-dialog').open, false);
  assert.equal(ui.get('ocr-photo').value, 'photo-1');
  ui.get('read-local').click(); await tick();
  assert.equal(ui.get('ocr-text').textContent, '拍照识别原文');
});

test('local stop and replay use only an explicitly local voice', async () => {
  const spoken = []; let cloudSpeech = 0; let cancelled = 0;
  const voice = { localService: true, lang: 'zh-CN' };
  const ui = page({ autoSpeak: true, speechSynthesis: {
    getVoices: () => [{ localService: false, lang: 'zh-CN', default: true }, voice],
    speak: utterance => spoken.push(utterance), cancel: () => { cancelled++; },
  }, api: { localOCR: async () => ({ status: 'ok', text: '原始型号' }), synthesize: async () => { cloudSpeech++; } } });
  await uploadPhotos(ui);
  ui.get('read-local').click(); await tick();
  assert.equal(spoken[0].voice, voice);
  assert.equal(spoken[0].text, '原始型号');
  const beforeStop = cancelled;
  ui.get('ocr-stop').focus(); ui.get('ocr-stop').click(); await tick();
  assert.ok(cancelled > beforeStop);
  assert.match(ui.get('ocr-status').textContent, /已停止/);
  assert.equal(ui.get('ocr-text').textContent, '原始型号');
  assert.equal(ui.active(), ui.get('ocr-replay'));
  ui.get('ocr-replay').click(); await tick();
  assert.equal(spoken[1].voice, voice);
  ui.get('stop').click(); await tick();
  assert.match(ui.get('ocr-status').textContent, /已停止/);
  assert.equal(cloudSpeech, 0);
});

test('unavailable local speech retains the OCR text without invoking a remote voice', async () => {
  let speeches = 0;
  const ui = page({ autoSpeak: true, speechSynthesis: {
    getVoices: () => [{ localService: false, lang: 'zh-CN' }], speak: () => { speeches++; }, cancel() {},
  }, api: { localOCR: async () => ({ status: 'ok', text: '仍可阅读' }), synthesize: async () => { speeches++; } } });
  await uploadPhotos(ui);
  ui.get('read-local').click(); await tick();
  assert.match(ui.get('ocr-status').textContent, /本地语音.*原文/);
  assert.equal(ui.get('ocr-text').textContent, '仍可阅读');
  assert.equal(speeches, 0);
});

test('changing the selected image or resetting a task rejects late local OCR results', async () => {
  let pending = deferred(); let signal;
  const ui = page({ api: { localOCR: (_data, options) => { signal = options.signal; return pending.promise; } } });
  await uploadPhotos(ui, 2);
  assert.equal(ui.get('ocr-photo-field').hidden, false);
  ui.get('ocr-photo').value = 'photo-1'; ui.get('ocr-photo').dispatch('change');
  ui.get('read-local').click();
  assert.match(ui.get('ocr-status').textContent, /正在识别/);
  ui.get('ocr-photo').value = 'photo-2'; ui.get('ocr-photo').dispatch('change');
  assert.equal(signal.aborted, true);
  pending.resolve({ status: 'ok', text: '迟到的第一张照片' }); await tick();
  assert.equal(ui.get('ocr-text').hidden, true);
  pending = deferred(); ui.get('read-local').click(); ui.get('new-task').click();
  assert.equal(signal.aborted, true);
  pending.resolve({ status: 'ok', text: '旧任务第二张照片' }); await tick();
  assert.equal(ui.get('ocr-text').hidden, true);
  assert.equal(ui.get('read-local').disabled, true);
});

test('full stop blocks a pending OCR response and removing the current image clears its result', async () => {
  const pending = deferred(); let calls = 0;
  const ui = page({ api: { localOCR: () => calls++ ? Promise.resolve({ status: 'ok', text: '重新识别原文' }) : pending.promise } });
  await uploadPhotos(ui, 2);
  ui.get('read-local').click(); ui.get('stop').click();
  pending.resolve({ status: 'ok', text: '停止后迟到的原文' }); await tick();
  assert.match(ui.get('ocr-status').textContent, /已停止等待识别结果/);
  assert.equal(ui.get('ocr-text').hidden, true);
  ui.get('read-local').click(); await tick();
  assert.equal(ui.get('ocr-text').textContent, '重新识别原文');
  const [, remove] = ui.get('photos').children[1].children[3].children;
  remove.click();
  assert.equal(ui.get('ocr-photo').value, 'photo-1');
  assert.equal(ui.get('ocr-text').textContent, '');
  assert.equal(ui.get('ocr-continue').hidden, true);
  assert.equal(ui.active(), ui.get('question'));
});

test('a replacement clears the old OCR text, and no text and failure give separate recovery cues', async () => {
  let response = { status: 'ok', text: '旧照片原文' };
  const ui = page({ api: { localOCR: async () => {
    if (response instanceof Error) throw response;
    return response;
  } } });
  await uploadPhotos(ui);
  ui.get('read-local').click(); await tick();
  const [replace] = ui.get('photos').children[0].children[3].children;
  replace.click(); await uploadPhotos(ui);
  assert.equal(ui.get('ocr-photo').value, 'photo-1');
  assert.equal(ui.get('ocr-text').hidden, true);
  assert.equal(ui.get('ocr-text').textContent, '');
  response = { status: 'no_text', text: '' };
  ui.get('read-local').click(); await tick();
  assert.match(ui.get('ocr-status').textContent, /没有识别到文字.*重拍/);
  response = new Error('本机识别暂时不可用，请稍后重试。');
  ui.get('read-local').click(); await tick();
  assert.match(ui.get('ocr-status').textContent, /识别失败.*重试/);
  assert.equal(ui.get('ocr-replay').hidden, true);
});

test('photo preparation blocks sending and survives editing the accompanying question', async () => {
  const ui = page();
  ui.get('photo-files').files = [{ type: 'image/png', size: 100 }];
  ui.get('photo-files').dispatch('change');
  ui.get('question').value = '帮我读重量'; ui.get('question').dispatch('input');
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns.length, 0);
  assert.equal(ui.get('send').disabled, true);
  assert.match(ui.get('status').textContent, /照片.*(读取|准备)/);
  ui.images[0].onload(); await tick();
  assert.equal(ui.get('photos').children.length, 1);
  assert.equal(ui.get('send').disabled, false);
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns.length, 1);
  assert.equal(ui.turns[0].images.length, 1);
  assert.equal(ui.turns[0].text, '帮我读重量');
});

test('stopping photo preparation prevents late images from appearing and releases send', async () => {
  const ui = page();
  ui.get('photo-files').files = [{ type: 'image/png', size: 100 }];
  ui.get('photo-files').dispatch('change');
  ui.get('stop').click();
  ui.images[0].onload(); await tick();
  assert.equal(ui.get('photos').children.length, 0);
  assert.equal(ui.get('send').disabled, false);
  assert.match(ui.get('status').textContent, /已停止/);
});

test('new task cancels unfinished photo selection without restoring the old photo', async () => {
  const ui = page();
  ui.get('photo-files').files = [{ type: 'image/png', size: 100 }];
  ui.get('photo-files').dispatch('change'); ui.get('new-task').click();
  ui.images[0].onload(); await tick();
  assert.equal(ui.get('photos').children.length, 0);
  assert.equal(ui.get('send').disabled, false);
});

test('recognized speech remains editable and is only submitted after confirmation', async () => {
  const ui = page({ api: { transcribe: async () => '这台注释器能朗读吗' } });
  ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
  assert.equal(ui.turns.length, 0);
  assert.equal(ui.get('question').value, '这台注释器能朗读吗');
  assert.equal(ui.active(), ui.get('question'));
  assert.match(ui.get('status').textContent, /确认.*发送/);
  ui.get('question').value = '这台助视器能朗读吗'; ui.get('question').dispatch('input');
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].text, '这台助视器能朗读吗');
});

test('recording uses the browser default microphone constraints and MediaRecorder format', async () => {
  let requested;
  const ui = page({ getUserMedia: async options => { requested = options; return { getTracks: () => [{ stop() {} }] }; } });
  ui.get('mic').click(); await tick();
  const options = ui.recorder().options;
  ui.get('stop').click();
  assert.deepEqual(JSON.parse(JSON.stringify(requested)), { audio: true });
  assert.equal(options, undefined);
});

test('native offline audio rendering supplies the mono 16k PCM sent to ASR', async () => {
  let wav;
  const decoded = { length: 48000, duration: 1, sampleRate: 48000, numberOfChannels: 2, getChannelData: () => new Float32Array(48000).fill(0.8) };
  const ui = page({ decodedAudio: decoded, api: { transcribe: async input => { wav = input; return '原生转换后的文本'; } } });
  ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
  assert.equal(ui.offlineRenders.length, 1);
  const render = ui.offlineRenders[0];
  assert.equal(render.channels, 1); assert.equal(render.rate, 16000); assert.equal(render.length, 16000);
  assert.equal(render.source.buffer, decoded); assert.equal(render.connectedTo, render.destination); assert.equal(render.started, true);
  const view = new DataView(await wav.arrayBuffer());
  assert.equal(view.getUint32(24, true), 16000); assert.equal(view.getUint32(40, true), 32000);
  assert.equal(view.getInt16(44, true), 8191);
  assert.equal(ui.get('question').value, '原生转换后的文本'); assert.equal(ui.turns.length, 0);
});

test('cancelling while native audio renders prevents stale recognition and preserves the new draft', async () => {
  const rendered = deferred(); let transcripts = 0;
  const ui = page({ renderAudio: () => rendered.promise, api: { transcribe: async () => { transcripts++; return '旧录音'; } } });
  ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
  assert.equal(ui.offlineRenders.length, 1); assert.equal(transcripts, 0);
  ui.get('new-task').click(); ui.get('question').value = '新的问题'; ui.get('question').dispatch('input');
  rendered.resolve({ getChannelData: () => new Float32Array(1600).fill(0.25) }); await tick();
  assert.equal(transcripts, 0); assert.equal(ui.turns.length, 0); assert.equal(ui.get('question').value, '新的问题');
});

test('recording remains active without a time counter or automatic stop', async () => {
  const clock = fakeClock(); const gum = deferred(); let transcripts = 0;
  const ui = page({ clock, getUserMedia: () => gum.promise, api: { transcribe: async () => { transcripts++; return '完整问题'; } } });
  ui.get('mic').click(); clock.advance(30000);
  assert.equal(ui.recorder(), undefined);
  gum.resolve({ getTracks: () => [{ stop() {} }] }); await tick();
  assert.equal(ui.get('record-clock'), undefined);
  assert.match(ui.get('status').textContent, /麦克风已就绪/);
  clock.advance(300000); await tick();
  assert.equal(ui.recorder().state, 'recording'); assert.equal(transcripts, 0);
  ui.get('mic').click(); await tick();
  assert.equal(ui.recorder().state, 'inactive'); assert.equal(transcripts, 1);
  assert.equal(ui.get('question').value, '完整问题'); assert.equal(ui.turns.length, 0);
});

test('manual recording stop transcribes once', async () => {
  const clock = fakeClock(); let transcripts = 0;
  const ui = page({ clock, api: { transcribe: async () => { transcripts++; return '短问题'; } } });
  ui.get('mic').click(); await tick(); clock.advance(1000);
  ui.get('mic').click(); await tick();
  assert.equal(ui.recorder().state, 'inactive'); assert.equal(transcripts, 1);
  clock.advance(120000); await tick();
  assert.equal(transcripts, 1); assert.equal(ui.turns.length, 0);
});

test('mobile press and release keep the viewfinder open and send the release frame exactly once', async () => {
  let cameraStops = 0; let micStops = 0; let transcriptCalls = 0;
  const ui = page({ mobile: true, getUserMedia: async options => ({ getTracks: () => [{ stop() { if (options.audio) micStops++; else cameraStops++; } }] }),
    api: { transcribe: async () => { transcriptCalls++; return '请读这一行文字'; } } });
  ui.get('open-camera').click(); await tick();
  const video = ui.get('camera-video'); video.videoWidth = 100; video.videoHeight = 100;
  const stream = video.srcObject;
  const mic = ui.get('mic');
  mic.focus();
  mic.dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  assert.equal(ui.recorder().state, 'recording'); assert.equal(video.srcObject, stream);
  assert.equal(ui.turns.length, 0);
  mic.dispatch('pointerup', { pointerId: 1 }); mic.dispatch('click', { detail: 1 }); await tick();
  assert.equal(ui.recorder().state, 'inactive'); assert.equal(video.srcObject, stream);
  assert.equal(cameraStops, 0); assert.equal(micStops, 1); assert.equal(transcriptCalls, 1);
  assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].text, '请读这一行文字');
  assert.equal(ui.turns[0].images.length, 1); assert.equal(ui.turns[0].focus_image_id, ui.turns[0].images[0].id);
  assert.equal(ui.get('photos').children.length, 0);
  assert.equal(ui.active(), mic);
});

test('releasing a hold before permission resolves stops late microphone tracks without sending', async () => {
  const gum = deferred(); let stops = 0;
  const ui = page({ mobile: true, getUserMedia: () => gum.promise });
  ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true });
  ui.get('mic').dispatch('pointerup', { pointerId: 1 });
  ui.get('mic').dispatch('click', { detail: 1 });
  gum.resolve({ getTracks: () => [{ stop() { stops++; } }] }); await tick();
  assert.equal(stops, 1); assert.equal(ui.recorder(), undefined); assert.equal(ui.turns.length, 0);
  assert.match(ui.get('status').textContent, /读屏|键盘/);
});

test('mobile hold accepts small finger drift but a deliberate drag away still cancels', async () => {
  const ui = page({ mobile: true, micBounds: { left: 100, top: 200, right: 260, bottom: 260 } });
  const mic = ui.get('mic');
  mic.dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  mic.dispatch('pointerup', { pointerId: 1, clientX: 263, clientY: 263 }); await tick();
  assert.equal(ui.turns.length, 1);
  mic.dispatch('pointerdown', { pointerId: 2, button: 0, isPrimary: true }); await tick();
  mic.dispatch('pointerup', { pointerId: 2, clientX: 260, clientY: 155 }); await tick();
  assert.equal(ui.turns.length, 1);
  assert.match(ui.get('status').textContent, /取消/);
});

test('mobile tap recording keeps permission pending until granted and sends one question on the second tap', async () => {
  const gum = deferred(); let calls = 0;
  const ui = page({ mobile: true, getUserMedia: () => { calls++; return gum.promise; } });
  const tap = ui.get('tap-mic');
  assert.ok(tap, 'mobile voice must expose a real tap target');
  tap.click();
  assert.match(ui.get('status').textContent, /允许.*麦克风/);
  gum.resolve({ getTracks: () => [{ stop() {} }] }); await tick();
  assert.equal(tap.attributes['aria-pressed'], 'true');
  assert.equal(tap.textContent, '结束录音');
  tap.click(); await tick();
  assert.equal(calls, 1);
  assert.equal(tap.attributes['aria-pressed'], 'false');
  assert.equal(ui.turns.length, 1);
});

test('mobile decode failure leaves camera and draft ready for a retry', async () => {
  const ui = page({ mobile: true, decodeError: new DOMException('Unable to decode audio data', 'EncodingError') });
  ui.get('open-camera').click(); await tick();
  const stream = ui.get('camera-video').srcObject;
  ui.get('question').value = '已有问题';
  const mic = ui.get('mic');
  mic.dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  mic.dispatch('pointerup', { pointerId: 1 }); await tick();
  assert.equal(ui.get('question').value, '已有问题');
  assert.equal(ui.get('camera-video').srcObject, stream);
  assert.equal(ui.turns.length, 0);
  assert.match(ui.get('status').textContent, /录音无法读取.*(?:读屏|键盘)/);
});

test('a mobile hold with a possible model error opens confirmation instead of submitting', async () => {
  const ui = page({ mobile: true, api: { transcribe: async () => '这台注释器 Snow 21 能朗读吗' } });
  ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  ui.get('mic').dispatch('pointerup', { pointerId: 1 }); await tick();
  assert.equal(ui.turns.length, 0);
  assert.equal(ui.get('question').value, '这台注释器 Snow 21 能朗读吗');
  assert.match(ui.get('status').textContent, /型号需要核对/);
});

test('an open camera permission prompt can resolve during a microphone hold', async () => {
  const camera = deferred(); let stops = 0;
  const stream = { getTracks: () => [{ stop() { stops++; } }] };
  const ui = page({ mobile: true, getUserMedia: options => options.audio ? Promise.resolve({ getTracks: () => [{ stop() {} }] }) : camera.promise });
  ui.get('open-camera').click();
  ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  camera.resolve(stream); await tick();
  assert.equal(ui.get('camera-video').srcObject, stream); assert.equal(stops, 0);
  assert.match(ui.get('status').textContent, /麦克风已就绪/);
  ui.get('mic').dispatch('pointercancel', { pointerId: 1 }); await tick();
  assert.equal(ui.get('camera-video').srcObject, stream); assert.equal(ui.recorder().state, 'inactive'); assert.equal(ui.turns.length, 0);
});

test('a hold released before camera permission resolves waits for text confirmation', async () => {
  const camera = deferred();
  const stream = { getTracks: () => [{ stop() {} }] };
  const ui = page({ mobile: true, getUserMedia: options => options.audio ? Promise.resolve(stream) : camera.promise,
    api: { transcribe: async () => '帮我读这张图' } });
  ui.get('open-camera').click();
  ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  ui.get('mic').dispatch('pointerup', { pointerId: 1 }); await tick();
  assert.equal(ui.turns.length, 0);
  assert.equal(ui.get('question').value, '帮我读这张图');
  assert.match(ui.get('status').textContent, /未取到当前画面/);
  camera.resolve(stream); await tick();
  assert.equal(ui.get('camera-video').srcObject, stream);
});

test('backgrounding while decoding a released hold prevents later transcription and questions', async () => {
  const rendered = deferred(); let transcripts = 0;
  const ui = page({ mobile: true, renderAudio: () => rendered.promise, api: { transcribe: async () => { transcripts++; return '旧录音'; } } });
  ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  ui.get('mic').dispatch('pointerup', { pointerId: 1 }); await tick();
  assert.equal(ui.offlineRenders.length, 1);
  ui.hide(); rendered.resolve({ getChannelData: () => new Float32Array(1600).fill(0.25) }); await tick();
  assert.equal(transcripts, 0); assert.equal(ui.turns.length, 0);
});

test('camera voice keeps manually attached photos and an existing draft available', async () => {
  const ui = page({ mobile: true, api: { transcribe: async () => '请读当前画面' } });
  await uploadPhotos(ui, 4);
  ui.get('type-question').click(); ui.get('question').value = '这是一段草稿';
  ui.get('open-camera').click(); await tick();
  ui.get('camera-video').videoWidth = 100; ui.get('camera-video').videoHeight = 100;
  ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
  ui.get('mic').dispatch('pointerup', { pointerId: 1 }); await tick();
  assert.equal(ui.turns.length, 0);
  assert.equal(ui.get('question').value, '这是一段草稿\n请读当前画面');
  assert.equal(ui.get('type-question').attributes['aria-expanded'], 'true');
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].images.length, 1); assert.equal(ui.turns[0].focus_image_id, 'voice-frame');
  assert.equal(ui.get('photos').children.length, 4);
});

test('long transcriptions and ambiguous terms without supporting evidence remain editable', async () => {
  for (const [original, cue] of [['这台注释器可以朗读吗', /可能有词听错/], ['长'.repeat(4001), /较长.*缩短/]]) {
    const ui = page({ mobile: true, api: { transcribe: async () => original } });
    ui.get('mic').dispatch('pointerdown', { pointerId: 1, button: 0, isPrimary: true }); await tick();
    ui.get('mic').dispatch('pointerup', { pointerId: 1 }); await tick();
    assert.equal(ui.turns.length, 0); assert.equal(ui.get('question').value, original);
    assert.match(ui.get('status').textContent, cue);
  }
});

test('idle task does not claim microphone listening or show implementation changes', async () => {
  const ui = page({ api: { turn: async () => ({ ...result(), changes: ['任务领域从general切换为aid。'] }) } });
  ui.get('question').value = '读参数'; ui.get('task-form').dispatch('submit'); await tick();
  assert.doesNotMatch(ui.get('compose-title').textContent, /我在听/);
  assert.equal(ui.get('changes-section').hidden, true);
});

test('failed follow-up labels its retained answer and retry clears the old error while busy', async () => {
  let calls = 0; const retried = deferred();
  const ui = page({ api: { turn: async () => { calls++; if (calls === 1) return result(); if (calls === 2) throw new Error('服务响应超时，请点击重试。'); return retried.promise; } } });
  ui.get('question').value = '首轮'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('question').value = '补充说明'; ui.get('task-form').dispatch('submit'); await tick();
  assert.match(ui.get('answer-indicator').textContent, /上一次/);
  ui.get('retry').click(); await tick();
  assert.equal(ui.get('error-panel').hidden, true);
  assert.doesNotMatch(ui.get('status').textContent, /超时/);
  assert.match(ui.get('status').textContent, /核对|重试/);
  retried.resolve(result()); await tick();
  assert.equal(ui.get('answer-indicator').textContent, '最新回答');
});

test('camera permission resolving after close always stops its tracks', async () => {
  const gum = deferred(); let stops = 0;
  const ui = page({ getUserMedia: () => gum.promise });
  ui.get('camera').click(); assert.equal(ui.get('camera-dialog').open, false);
  assert.equal(ui.get('close-camera').hidden, false);
  ui.get('close-camera').click(); gum.resolve({ getTracks: () => [{ stop() { stops++; } }] });
  await tick(); assert.equal(stops, 1); assert.equal(ui.get('camera-dialog').open, false);
});

test('desktop tap recording exposes its active main button and keeps inline camera on stop', async () => {
  let cameraStops = 0; let micStops = 0;
  const videoStream = { getTracks: () => [{ stop() { cameraStops++; } }] };
  const ui = page({ getUserMedia: async constraints => constraints.video ? videoStream
    : { getTracks: () => [{ stop() { micStops++; } }] } });
  ui.get('open-camera').click(); await tick();
  assert.equal(ui.get('camera-video').srcObject, videoStream);
  ui.get('mic').focus(); ui.get('mic').click(); await tick();
  assert.equal(ui.get('mic-label').textContent, '结束录音');
  assert.equal(ui.get('mic').attributes['aria-pressed'], 'true');
  assert.equal(cameraStops, 0);
  ui.get('stop').click(); await tick();
  assert.equal(ui.get('mic-label').textContent, '点击说话');
  assert.equal(ui.get('camera-video').srcObject, videoStream);
  assert.ok(micStops > 0); assert.equal(cameraStops, 0);
  ui.get('close-camera').click();
  assert.equal(cameraStops, 1);
});

test('desktop aid camera rejection returns focus to the visible photo entry', async () => {
  const ui = page({ getUserMedia: async () => { throw new DOMException('Denied', 'NotAllowedError'); } });
  ui.get('scene-aid').click(); ui.get('aid-start-camera').click(); await tick();
  assert.equal(ui.active(), ui.get('desktop-camera'));
  assert.match(ui.get('status').textContent, /权限未开启/);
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

test('speech starts with a complete short sentence and prefetches only its next part', async () => {
  const calls = [], next = deferred();
  const first = '这是一瓶饮料。';
  const remaining = '标签没有显示保质期，请补拍日期标注。';
  const ui = page({ autoSpeak: true, api: {
    turn: async () => ({ ...result(), answer: first + remaining }),
    synthesize: (text, rate, options) => { calls.push({ text, signal: options.signal }); return calls.length === 1 ? Promise.resolve(new Blob(['first'])) : next.promise; },
  } });
  ui.get('question').value = '看看这个物品'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(calls[0].text, first);
  assert.equal(calls[1].text, remaining, 'prepare the next part before the first finishes');
  assert.equal(ui.audios.length, 1);
  ui.get('stop-speech').click();
  assert.equal(calls[1].signal.aborted, true);
  next.resolve(new Blob(['late second part'])); await tick();
  assert.equal(ui.audios.length, 1, 'cancelled prefetch must not play');
});

test('online answers do not wait for or use an available device voice', async () => {
  const clock = fakeClock(), utterances = []; let cancels = 0, syntheses = 0;
  const ui = page({ mobile: true, autoSpeak: true, clock,
    speechSynthesis: { getVoices: () => [{ localService: true, lang: 'zh-CN' }], speak: utterance => utterances.push(utterance), cancel: () => cancels++ },
    api: { turn: async () => ({ ...result(), answer: '需要核对型号。请补充这款商品的说明书。' }), synthesize: async () => { syntheses++; return new Blob(['fallback']); } },
  });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'one' }); rt.onSpeechEnd({ itemId: 'one' });
  rt.onTranscript('user', '请读机身重量。', true, { itemId: 'one' }); await tick();
  assert.equal(utterances.length, 0);
  clock.advance(2000); await tick();
  assert.equal(syntheses, 2, 'one playing part and one prefetched part'); assert.equal(ui.audios.length, 1);
  ui.get('stop-speech').click();
});

test('cloud voice failure is surfaced without changing to an unrelated device voice', async () => {
  const clock = fakeClock(); let syntheses = 0;
  const ui = page({ mobile: true, autoSpeak: true, clock,
    speechSynthesis: { getVoices: () => [{ localService: true, lang: 'zh-CN' }], speak: utterance => utterance.onstart?.(), cancel() {} },
    api: { synthesize: async () => { syntheses++; throw new Error('unavailable'); } },
  });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'one' }); rt.onSpeechEnd({ itemId: 'one' });
  rt.onTranscript('user', '请读机身重量。', true, { itemId: 'one' }); await tick();
  clock.advance(2500); await tick();
  assert.equal(syntheses, 1); assert.equal(ui.audios.length, 0);
  assert.match(ui.get('status').textContent, /云端语音暂不可用/);
  ui.get('stop-speech').click();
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
  ui.get('question').value = '暂存的另一个问题'; ui.get('question').dispatch('input');
  ui.get('query-evidence').click(); await tick();
  assert.equal(ui.get('question').value, '暂存的另一个问题');
  ui.get('query-next').click(); await tick();
  assert.equal(ui.get('question').value, '暂存的另一个问题');
  assert.equal(ui.turns[1].action, 'evidence'); assert.equal(ui.turns[1].text, '');
  assert.deepEqual(Array.from(ui.turns[1].images), []);
  assert.equal(ui.turns[2].action, 'next'); assert.equal(ui.turns[2].text, '');
});

test('explicitly selecting a different photo stops narration about the previous photo', async () => {
  const ui = page({ autoSpeak: true });
  await uploadPhotos(ui, 2);
  ui.get('question').value = '读这张照片'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.audios.length, 1);
  const audio = ui.audios[0];
  ui.get('ocr-photo').value = 'photo-1'; ui.get('ocr-photo').dispatch('change');
  assert.ok(audio.pauseCalls > 0);
});

test('server-ended task disables compose until the user starts a new task', async () => {
  const ui = page({ api: { turn: async body => { const data = result(); if (body.action === 'end') data.state.status = 'ended'; return data; } } });
  ui.get('question').value = '比较助视器'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('end-task').click(); await tick();
  assert.equal(ui.get('task-status').textContent, '已结束');
  assert.equal(ui.get('send').disabled, true); assert.equal(ui.get('mic').disabled, true);
  ui.get('new-task').click(); assert.equal(ui.get('send').disabled, false); assert.equal(ui.get('mic').disabled, false);
});

test('desktop reply preserves input focus and successful retry returns to input', async () => {
  const ui = page();
  ui.get('question').focus(); ui.get('question').value = '比较助视器'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.active(), ui.get('question'));
  let calls = 0;
  const retry = page({ api: { turn: async () => { if (!calls++) throw new Error('网络失败'); return result(); } } });
  retry.get('task-form').dispatch('submit'); await tick();
  retry.get('question').value = '比较助视器'; retry.get('task-form').dispatch('submit'); await tick();
  retry.get('retry').focus(); retry.get('retry').click(); await tick();
  assert.equal(retry.active(), retry.get('question'));
});

test('desktop next-step shortcut is absent when the answer has no next steps', async () => {
  const ui = page();
  ui.get('question').value = '遥控器在哪里'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.get('desktop-query-next').hidden, true);
  assert.equal(ui.get('desktop-query-actions').hidden, true);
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

test('mobile camera waits for permission, opens inline and releases when backgrounded', async () => {
  let opens = 0; let stops = 0;
  const ui = page({ mobile: true, getUserMedia: async options => {
    opens++; assert.equal(options.video.facingMode.ideal, 'environment');
    return { getTracks: () => [{ stop() { stops++; } }] };
  } });
  assert.equal(opens, 0);
  assert.equal(ui.get('scene-look').attributes['aria-pressed'], 'true');
  ui.get('open-camera').click(); await tick();
  assert.equal(opens, 1); assert.equal(ui.get('camera-dialog').open, false);
  assert.equal(ui.get('status').textContent, '');
  assert.equal(ui.get('camera-help').textContent, '相机已开启');
  ui.hide(); assert.equal(stops, 1); assert.equal(ui.get('camera-video').srcObject, null);
});

test('mobile live look and reading use the same central region as the cover preview', async () => {
  const ui = page({ mobile: true, api: { health: async () => ({ ok: true, local_ocr: false }), visual: async () => ({ text: '测试', has_content: true }) } });
  await tick(); ui.get('open-camera').click(); await tick();
  const video = ui.get('camera-video');
  video.videoWidth = 640; video.videoHeight = 480; video.clientWidth = 390; video.clientHeight = 844;
  ui.get('quick-describe').click(); await tick();
  ui.get('quick-read').click(); await tick();
  assert.ok(ui.frameDraws.length >= 2);
  const width = 480 * 390 / 844;
  for (const draw of ui.frameDraws) {
    assert.ok(Math.abs(draw[1] - (640 - width) / 2) < 1);
    assert.equal(draw[2], 0);
    assert.ok(Math.abs(draw[3] - width) < 1);
    assert.equal(draw[4], 480);
  }
  ui.hide();
});

test('streamed hold finishes once with release frame and ignores a late cancelled transcript', async () => {
  const final = deferred(); let finishes = 0, cancelled = 0;
  const speech = { supported: true, preparePlayback() {}, startRecording: () => ({ ready: Promise.resolve(), finish() { finishes++; return final.promise; }, cancel() { cancelled++; } }) };
  const ui = page({ mobile: true, speech });
  ui.get('open-camera').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480 });
  ui.get('mic').dispatch('pointerdown', { pointerId: 8, button: 0 }); await tick();
  assert.equal(ui.get('mic-label').textContent, '松开结束');
  ui.get('mic').dispatch('pointerup', { pointerId: 8 });
  ui.get('mic').dispatch('click', { detail: 1 });
  assert.equal(finishes, 1);
  ui.get('new-task').click(); final.resolve('这是什么'); await tick();
  assert.equal(ui.turns.length, 0); assert.ok(cancelled > 0);
});

test('streamed speech sends a complete current question without using buffered ASR', async () => {
  let oldASR = 0;
  const ui = page({ mobile: true, speech: { supported: true, preparePlayback() {}, startRecording: () => ({ ready: Promise.resolve(), finish: async () => '眼前是什么', cancel() {} }) },
    api: { transcribe: async () => { oldASR++; return '旧转写'; } } });
  ui.get('mic').dispatch('pointerdown', { pointerId: 9, button: 0 }); await tick();
  ui.get('mic').dispatch('pointerup', { pointerId: 9 }); await tick();
  assert.equal(oldASR, 0); assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].text, '眼前是什么');
});

test('streaming editor recording can be stopped and a later provider failure resets the mic', async () => {
  let reject; const done = new Promise((_, fail) => { reject = fail; }); done.catch(() => {});
  const ui = page({ mobile: true, speech: { supported: true, preparePlayback() {}, startRecording: () => ({ ready: Promise.resolve(), done, finish: () => done, cancel() {} }) } });
  ui.get('type-question').click(); ui.get('composer-mic').click(); await tick();
  assert.equal(ui.get('composer-mic').disabled, false);
  assert.equal(ui.get('composer-mic').attributes['aria-pressed'], 'true');
  assert.equal(ui.get('composer-mic').attributes['aria-label'], '结束录音');
  reject(new Error('录音连接中断')); await tick();
  assert.equal(ui.get('mic-label').textContent, '按住说话');
  assert.equal(ui.get('composer-mic').disabled, false);
  assert.match(ui.get('status').textContent, /连接中断/);
});

test('tap-started streaming recording ends on a normal central touch without starting again', async () => {
  let starts = 0, finishes = 0;
  const ui = page({ mobile: true, speech: { supported: true, preparePlayback() {}, startRecording() { starts++; return { ready: Promise.resolve(), finish: async () => { finishes++; return '读一下'; }, cancel() {} }; } } });
  ui.get('tap-mic').click(); await tick();
  ui.get('mic').dispatch('pointerdown', { pointerId: 10, button: 0 });
  ui.get('mic').dispatch('pointerup', { pointerId: 10 });
  ui.get('mic').dispatch('click', { detail: 1 }); await tick();
  assert.equal(starts, 1); assert.equal(finishes, 1);
});

test('realtime accepts an acknowledgement when the assistant explicitly asked for confirmation', async () => {
  const ui = page({ mobile: true });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions();
  rt.onSpeechStart({ itemId: 'a' }); rt.onTranscript('user', '你好', true, { itemId: 'a' });
  rt.onTranscript('assistant', '需要我接着介绍吗？', true);
  rt.onSpeechStart({ itemId: 'b' });
  assert.notEqual(rt.onTranscript('user', '嗯。', true, { itemId: 'b' }), false);
  assert.equal(ui.get('desktop-chat').children.length, 2);
});

test('incidental realtime acknowledgement does not add a visual answer or stop the connection', async () => {
  const ui = page({ mobile: true });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions();
  rt.onSpeechStart({ itemId: 'ack' });
  assert.equal(rt.onTranscript('user', '嗯。', true, { itemId: 'ack' }), false);
  assert.equal(ui.get('desktop-chat').children.length, 0);
  assert.equal(ui.realtime.active, true);
});

test('checked visual questions and canonical pending questions keep acknowledgement replies in the dialogue', async () => {
  for (const pending of [null, { id: 'pending-one', text: '请确认是否继续核对左边这个', kind: 'clarification' }]) {
    const sent = [], answer = pending ? pending.text : '需要我继续核对左边这个吗？';
    const ui = page({ api: { turn: async body => {
      sent.push(body); return { ...result(), answer, state: { ...result().state, domain: 'general', dialogue: { pending } } };
    } } });
    ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
    const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'visual' }); rt.onSpeechEnd({ itemId: 'visual' });
    rt.onTranscript('user', '这是什么颜色', true, { itemId: 'visual' }); await tick();
    assert.equal(ui.get('realtime-answer').textContent, answer);
    rt.onSpeechStart({ itemId: 'confirm' }); rt.onSpeechEnd({ itemId: 'confirm' });
    rt.onTranscript('user', '好的', true, { itemId: 'confirm' }); await tick();
    assert.equal(sent.length, 2); assert.equal(sent[1].text, '好的');
    assert.deepEqual(sent[1].state.dialogue.pending, pending); assert.equal(ui.realtime.active, true); ui.hide();
  }
});

test('a realtime visual question is answered from this turn frame in the same conversation', async () => {
  const calls = [], response = deferred();
  const ui = page({ mobile: true, api: { turn: async (...args) => { calls.push(args); return response.promise; } } });
  ui.get('open-camera').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480 });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'object' }); rt.onSpeechEnd({ itemId: 'object' });
  assert.equal(rt.onTranscript('user', '眼前是什么东西？', true, { itemId: 'object' }), false);
  assert.equal(calls.length, 1); assert.equal(calls[0][0].dialogue_version, 1);
  assert.equal(calls[0][0].text, '眼前是什么东西？'); assert.equal(calls[0][0].focus_image_id, calls[0][0].images[0].id);
  response.resolve({ ...result(), answer: '桌上有一个杯子。' }); await tick();
  assert.equal(ui.realtime.active, true); assert.equal(ui.get('desktop-chat').children.length, 1);
  assert.match(descendants(ui.get('desktop-chat')).map(e => e.textContent).join(' '), /桌上有一个杯子/);
  assert.equal(ui.get('question').value, '');
});

test('object recognition never reuses the start frame when the preview is unavailable at speech end', async () => {
  const calls = [];
  const ui = page({ mobile: true, api: { turn: async (...args) => { calls.push(args); return { has_content: true, text: '旧画面里的物品' }; } } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  const rt = ui.realtimeOptions(), video = ui.get('camera-video');
  for (const atEnd of [{ videoWidth: 0 }, { readyState: 1 }, { paused: true }, { ended: true },
    { srcObject: { getVideoTracks: () => [{ readyState: 'ended' }] } }]) {
    Object.assign(video, { videoWidth: 640, videoHeight: 480, readyState: 4, paused: false, ended: false, srcObject: null });
    rt.onSpeechStart({ itemId: 'turn' });
    Object.assign(video, atEnd);
    rt.onSpeechEnd({ itemId: 'turn' });
    assert.equal(rt.onTranscript('user', '眼前这是什么东西？', true, { itemId: 'turn' }), false);
    await tick();
    assert.equal(calls.length, 0, JSON.stringify(atEnd));
    assert.doesNotMatch(ui.get('realtime-answer').textContent, /包装|日期|旧画面/);
    assert.match(ui.get('realtime-answer').textContent, /画面|镜头/);
  }
  ui.hide();
});

test('object follow-ups check the new image, without inheriting a guessed object or releasing native speech', async () => {
  const calls = [];
  let pixels = '';
  const ui = page({ mobile: true, frameData: () => 'data:image/jpeg;base64,' + Buffer.from(pixels).toString('base64'),
    api: { turn: async ({ images: [image], text: question, dialogue_version }) => {
      calls.push({ dialogue_version, pixels: Buffer.from(image.data_url.split(',')[1], 'base64').toString(), question });
      return { ...result(), answer: '模拟的上一条回答' };
    } } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
  const rt = ui.realtimeOptions();
  async function say(text, lastFrame) {
    pixels = '句首旧画面'; rt.onSpeechStart({ itemId: text });
    pixels = lastFrame; rt.onSpeechEnd({ itemId: text });
    pixels = '等待转写时镜头已经移开';
    const answer = rt.onTranscript('user', text, true, { itemId: text });
    await tick(); return answer;
  }
  const sequence = ['眼前这是什么东西', '草莓呢？', '有吗？', '什么颜色？', '我觉得是草莓', '你刚才说有草莓',
    '哦，我喜欢吃草莓', '有吗？', '昨天我买了草莓', '接着描述一下', '我换了一个，这是什么？'];
  for (const [i, text] of sequence.entries()) {
    const frame = '水瓶或新的目标' + i;
    assert.equal(await say(text, frame), false, text);
    assert.equal(calls.length, i + 1, 'once per visual question');
    assert.equal(calls[i].dialogue_version, 1); assert.equal(calls[i].pixels, frame);
    assert.doesNotMatch(calls[i].question, /模拟的上一条回答/);
  }
  assert.equal(calls[2].question, '有吗？');
  assert.equal(calls[7].question, '有吗？');
  assert.doesNotMatch(calls.at(-1).question, /草莓/);
  assert.equal(await say('你能听到我吗？', 'irrelevant'), false);
  assert.equal(await say('你好', 'irrelevant'), false);
  assert.equal(calls.length, sequence.length + 2); assert.equal(ui.realtime.active, true);
  ui.get('realtime-end').click(); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  assert.notEqual(await say('你能听到我吗？', 'irrelevant'), false);
  assert.equal(await say('有吗？', 'unrelated frame'), false);
  assert.match(ui.get('realtime-answer').textContent, /想.*(?:找|看|确认).*什么/);
  assert.equal(calls.length, sequence.length + 2, 'a fresh interaction asks for the missing target before image inference');
  assert.equal(await say('有没有草莓？', '桌上'), false);
  assert.equal(calls.at(-1).question, '有没有草莓？');
  assert.equal(await say('给我讲个笑话', 'irrelevant'), false);
  ui.get('realtime-end').click(); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  assert.notEqual(await say('给我讲个笑话', 'irrelevant'), false);
  assert.equal(await say('有没有草莓？', '另一张图'), false, 'explicit presence query needs no preceding visual turns');
  ui.hide();
});

test('a named object can be the first realtime presence or location question', async () => {
  for (const text of ['钥匙呢？', '是钥匙吗？', '钥匙在哪里？', '你好', '你呢？', '那你呢？']) {
    const calls = [];
    const ui = page({ mobile: true, api: { turn: async body => {
      calls.push(body.text); return { ...result(), answer: '模拟观察' };
    } } });
    ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
    const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'first' }); rt.onSpeechEnd({ itemId: 'first' });
    const claimed = rt.onTranscript('user', text, true, { itemId: 'first' }) === false;
    const visual = text.includes('钥匙');
    assert.equal(claimed, visual, text); assert.deepEqual(calls, visual ? [text] : []);
    ui.hide();
  }
});

test('online speech uses one streaming voice for quick answer and replay without device fallback', async () => {
  const spoken = []; let local = 0;
  const ui = page({ mobile: true, autoSpeak: true,
    speech: { supported: true, preparePlayback() {}, speak: async (text, options) => { spoken.push(text); options.onStart?.(); } },
    speechSynthesis: { getVoices: () => [{ localService: true, lang: 'zh-CN' }], cancel() {}, speak() { local++; } },
    api: { visual: async () => ({ text: '一个杯子。', has_content: true }) } });
  ui.get('open-camera').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480 });
  ui.get('quick-describe').click(); await tick();
  ui.get('more-replay').click(); await tick();
  assert.deepEqual(spoken, ['一个杯子。', '一个杯子。']); assert.equal(local, 0);
});

test('camera startup retains default rear capture and resets supported digital zoom without enumerating devices', async () => {
  const calls = [], constraints = []; let enumerations = 0;
  const ui = page({ mobile: true,
    enumerateDevices: async () => { enumerations++; return []; },
    getUserMedia: async options => {
      calls.push(options);
      const track = { getSettings: () => ({ zoom: 2 }), getCapabilities: () => ({ zoom: { min: 1, max: 4 } }),
        applyConstraints: async value => constraints.push(value), addEventListener() {}, stop() {} };
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    },
  });
  ui.get('open-camera').click(); await tick();
  assert.equal(constraints[0]?.advanced?.[0]?.zoom, 1);
  assert.equal(calls[0].video.facingMode.ideal, 'environment'); assert.equal(calls[0].audio, false);
  assert.equal(enumerations, 0); assert.equal(ui.get('more-camera-switch'), undefined);
  ui.hide();
});

test('second camera frame becomes the current question focus and marks the previous answer', async () => {
  const ui = page({ mobile: true });
  for (const label of ['正面', '背面']) {
    ui.get('open-camera').click(); await tick();
    if (label === '背面') assert.match(ui.get('answer-indicator').textContent, /上一次回答.*当前取景/);
    ui.get('camera-video').videoWidth = 100; ui.get('camera-video').videoHeight = 100;
    ui.get('capture').click();
    if (label === '背面') assert.match(ui.get('answer-indicator').textContent, /上一次/);
    ui.get('question').value = `请读${label}`;
    ui.get('task-form').dispatch('submit'); await tick();
  }
  assert.equal(ui.turns[0].focus_image_id, 'photo-1');
  assert.equal(ui.turns[1].focus_image_id, 'photo-2');
  assert.equal(ui.get('history-panel').hidden, true, 'mobile look history stays out of the current viewfinder');
});

test('scene switching parks the draft and photo, releases the camera and restores the travel selection', async () => {
  let stops = 0;
  const ui = page({ mobile: true, confirm: () => { throw new Error('Switching pages should not require discarding materials'); },
    getUserMedia: async () => ({ getTracks: () => [{ stop() { stops++; } }] }) });
  ui.get('scene-aid').click();
  await uploadPhotos(ui);
  ui.get('open-camera').click(); await tick();
  ui.get('question').value = '辅具草稿';
  const stopsBeforeSwitch = stops;
  ui.get('scene-travel').click();
  assert.equal(stops, stopsBeforeSwitch + 1);
  assert.equal(ui.get('scene-travel').attributes['aria-pressed'], 'true');
  assert.equal(ui.get('photos').children.length, 0);
  assert.equal(ui.get('question').value, '');
  child(ui, 'travel-guide', 'travel-mode-air').click();
  child(ui, 'travel-guide', 'travel-carrier-MU').click();
  ui.get('scene-aid').click();
  assert.equal(ui.get('question').value, '辅具草稿');
  assert.equal(ui.get('photos').children.length, 1);
  assert.equal(ui.get('camera-video').srcObject, null);
  ui.get('new-task').click();
  assert.equal(ui.get('photos').children.length, 0);
  ui.get('scene-travel').click();
  assert.ok(child(ui, 'travel-guide', 'travel-topic-cabin_aids'));
});

test('returning to a scene resumes its signed state and history; a late reply cannot cross tabs', async () => {
  const late = deferred(); const requests = [];
  const ui = page({ api: { turn: async body => {
    requests.push(body);
    if (body.text === '等待中的请求') return late.promise;
    return { ...result(), answer: '回答：' + body.text, state: { ...result().state,
      id: body.scene + '-id', revision: (body.state?.revision || 0) + 1, signature: 'signed-' + body.scene } };
  } } });
  const ask = async text => { ui.get('question').value = text; ui.get('task-form').dispatch('submit'); await tick(); };
  const messages = () => descendants(ui.get('desktop-chat')).map(n => n.textContent).filter(Boolean).join(' ');
  ui.get('scene-aid').click(); await ask('预算两百');
  await ask('等待中的请求');
  ui.get('scene-travel').click(); await ask('可以吗？');
  assert.equal(requests.at(-1).state, null);
  late.resolve({ ...result(), answer: '迟到的旧回答' }); await tick();
  assert.doesNotMatch(messages(), /预算两百|迟到的旧回答/);
  ui.get('scene-aid').click();
  assert.match(messages(), /回答：预算两百/); assert.doesNotMatch(messages(), /迟到的旧回答|回答：可以吗/);
  await ask('那折叠的呢？');
  assert.equal(requests.at(-1).state.signature, 'signed-aid');
  ui.get('new-task').click(); assert.equal(messages(), '');
  ui.get('scene-travel').click(); assert.match(messages(), /回答：可以吗/);
  await ask('还有呢？'); assert.equal(requests.at(-1).state.signature, 'signed-travel');
});

test('rail guide answers without inventing a ticket, date or confirmed itinerary', async () => {
  const calls = [];
  const ui = page({ mobile: true, api: { turn: async body => { calls.push(body); return { ...travelResponse(body), travel_info: body.travel_info }; } } });
  ui.get('scene-travel').click();
  child(ui, 'travel-guide', 'travel-mode-rail').click();
  assert.equal(calls.length, 0);
  child(ui, 'travel-guide', 'travel-topic-visual_assistance').click(); await tick();
  assert.equal(calls[0].action, 'travel_info');
  assert.deepEqual(calls[0].travel_info, { mode: 'rail', service: 'visual_assistance', operator: 'CR' });
  assert.equal(calls[0].travel_update, undefined);
  assert.equal(ui.get('journey-draft'), undefined);
  assert.equal(ui.get('answer').hidden, false);
  assert.equal(ui.get('answer-expand').attributes['aria-expanded'], 'true', 'preparation steps must not be visually truncated on phones');
});

test('unknown airline stays unknown when requesting general dog guidance', async () => {
  const calls = [];
  const ui = page({ api: { turn: async body => { calls.push(body); return travelResponse(body); } } });
  ui.get('scene-travel').click();
  child(ui, 'travel-guide', 'travel-mode-air').click();
  child(ui, 'travel-guide', 'travel-carrier-unknown').click();
  assert.equal(calls.length, 0);
  child(ui, 'travel-guide', 'travel-topic-guide_dog').click(); await tick();
  assert.deepEqual(calls[0].travel_info, { mode: 'air', service: 'guide_dog', operator: null });
  assert.equal(ui.get('journey-draft'), undefined);
});

test('ordinary travel question keeps the normal answer route without a confirmation form', async () => {
  const ui = page();
  ui.get('scene-travel').click();
  ui.get('question').value = '高铁进站引导怎么申请？';
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].action, 'turn');
  assert.equal(ui.turns[0].text, '高铁进站引导怎么申请？');
  assert.equal(ui.get('journey-draft'), undefined);
});

test('changing transport cancels a pending knowledge reply without bringing back old content', async () => {
  const pending = deferred(); let signal;
  const ui = page({ api: { turn: async (_, options) => { signal = options.signal; return pending.promise; } } });
  ui.get('scene-travel').click();
  child(ui, 'travel-guide', 'travel-mode-rail').click();
  child(ui, 'travel-guide', 'travel-topic-transfer').click(); await tick();
  child(ui, 'travel-guide', 'travel-back').click();
  child(ui, 'travel-guide', 'travel-mode-air').click();
  assert.equal(signal.aborted, true);
  pending.resolve(result()); await tick();
  assert.equal(ui.get('answer').hidden, true);
  assert.ok(child(ui, 'travel-guide', 'travel-carrier-CA'));
});

test('saved general airline advice rechecks the same topic in a new task without an itinerary', async () => {
  const calls = [];
  const ui = page({ api: { turn: async body => {
    calls.push(body);
    const response = travelResponse(body);
    response.travel_info = body.travel_info;
    response.state.goal = '国航：携带导盲犬';
    return response;
  } } });
  ui.get('scene-travel').click();
  child(ui, 'travel-guide', 'travel-mode-air').click();
  child(ui, 'travel-guide', 'travel-carrier-CA').click();
  child(ui, 'travel-guide', 'travel-topic-guide_dog').click(); await tick();
  ui.get('save-result').click(); ui.get('open-saved').click();
  descendants(ui.get('saved-list')).find(e => e.textContent === '查看结果').click();
  ui.get('saved-recheck').click(); await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].state, null);
  assert.equal(calls[1].action, 'travel_info');
  assert.deepEqual(calls[1].travel_info, { mode: 'air', operator: 'CA', service: 'guide_dog' });
  assert.equal(child(ui, 'travel-guide', 'travel-topic-guide_dog').attributes['aria-pressed'], 'true');
  assert.equal(ui.get('journey-draft'), undefined);
});

test('aid configuration shortcut uses selected materials and preserves an unsent draft', async () => {
  const ui = page({ mobile: true });
  ui.get('scene-aid').click();
  ui.get('aid-check-config').click();
  assert.equal(ui.turns.length, 0);
  await uploadPhotos(ui, 2);
  ui.get('question').value = '我还想问续航';
  ui.get('aid-check-config').click(); await tick();
  assert.equal(ui.turns.length, 1);
  assert.equal(ui.turns[0].images.length, 2);
  assert.equal(ui.turns[0].focus_image_id, 'photo-2');
  assert.match(ui.turns[0].text, /已选套餐/);
  assert.equal(ui.get('question').value, '我还想问续航');
});

test('cloud-only read uses the selected image and preserves an unsent question', async () => {
  const ui = page({ mobile: true, api: { health: async () => ({ ok: true, local_ocr: false }) } }); await tick();
  await uploadPhotos(ui);
  ui.get('question').value = '我下一轮想问重量'; ui.get('question').dispatch('input');
  assert.equal(ui.get('read-local').textContent, '联网读图');
  assert.equal(ui.get('camera-cloud-help').hidden, false);
  assert.equal(ui.get('read-current').attributes['aria-describedby'], 'camera-cloud-help');
  ui.get('read-local').click(); await tick();
  assert.match(ui.turns[0].text, /文字.*原文/);
  assert.equal(ui.turns[0].focus_image_id, 'photo-1');
  assert.equal(ui.get('question').value, '我下一轮想问重量');
});

test('one-tap reading submits a live frame only, keeps the camera and uses that frame on explicit follow-up', async () => {
  const calls = [];
  const ui = page({ mobile: true, api: { health: async () => ({ ok: true, local_ocr: false }),
    visual: async (kind, image) => { calls.push({ kind, image }); return { text: '包装正面\n型号 A', has_content: true }; },
  } });
  await tick(); await uploadPhotos(ui, 2);
  ui.get('open-camera').click(); await tick();
  const video = ui.get('camera-video'); video.videoWidth = 100; video.videoHeight = 100;
  const stream = video.srcObject;
  ui.get('question').value = '这是什么型号？';
  ui.get('quick-read').focus(); ui.get('quick-read').click(); await tick();
  assert.equal(calls.length, 1); assert.equal(calls[0].kind, 'read');
  assert.equal(video.srcObject, stream);
  assert.equal(ui.active(), ui.get('quick-read'));
  assert.equal(ui.get('quick-result-full').textContent, '包装正面\n型号 A');
  assert.equal(ui.turns.length, 0);
  ui.get('stop-speech').click(); assert.equal(video.srcObject, stream);
  ui.get('quick-follow-up').click(); ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].text, '这是什么型号？');
  assert.equal(ui.turns[0].images.length, 1);
  assert.equal(ui.turns[0].focus_image_id, calls[0].image.id);
});

test('late one-tap results are dropped after a scene switch', async () => {
  let signal;
  const waiting = deferred();
  const ui = page({ mobile: true, api: { visual: (_kind, _image, options) => { signal = options.signal; return waiting.promise; } } });
  await uploadPhotos(ui);
  ui.get('quick-describe').click();
  ui.get('scene-travel').click();
  assert.equal(signal.aborted, true);
  waiting.resolve({ text: '旧场景', has_content: true }); await tick();
  assert.equal(ui.get('quick-result').hidden, true);
});

test('OCR from the explicitly selected quick-read frame flags a conflicting spoken model before send', async () => {
  const ui = page({ mobile: true, api: { localOCR: async () => ({ status: 'ok', text: 'Luna 6 电子助视器' }),
    transcribe: async () => '这款 Snow 12 有多重？',
  } });
  await uploadPhotos(ui);
  ui.get('quick-read').click(); await tick();
  ui.get('quick-follow-up').click();
  ui.get('tap-mic').click(); await tick();
  ui.get('tap-mic').click(); await tick();
  assert.equal(ui.turns.length, 0);
  assert.match(ui.get('voice-suggestion-text').textContent, /型号.*核对/);
});

test('voice suggestions use known models and require an explicit choice while retaining the original', async () => {
  const original = '我想了解这款注释器，型号是Snow12，另一款是Luna六。';
  const ui = page({ api: { transcribe: async () => original } });
  ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
  assert.equal(ui.get('question').value, original);
  assert.equal(ui.get('voice-suggestion').hidden, false);
  ui.get('apply-suggestion').click();
  assert.equal(ui.get('question').value, '我想了解这款助视器，型号是Snow 12，另一款是Luna 6。');
  assert.equal(ui.get('voice-original').textContent, original);
  assert.equal(ui.turns.length, 0);
  ui.get('restore-transcript').click();
  assert.equal(ui.get('question').value, original);
});

test('a conflicting model number is flagged without inventing a correction', async () => {
  const ui = page({ api: { localOCR: async () => ({ status: 'ok', text: '助视器 Snow 12' }), transcribe: async () => '这款Snow 21怎么样' } });
  await uploadPhotos(ui); ui.get('read-local').click(); await tick();
  ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
  assert.equal(ui.get('question').value, '这款Snow 21怎么样');
  assert.equal(ui.get('apply-suggestion').hidden, true);
  assert.match(ui.get('voice-suggestion-text').textContent, /型号.*核对/);
});

test('mobile answer keeps the current focus and manual replay uses already fetched audio after autoplay fails', async () => {
  let syntheses = 0;
  const ui = page({ mobile: true, autoSpeak: true,
    playAudio: count => count === 1 ? Promise.reject(new DOMException('gesture required', 'NotAllowedError')) : Promise.resolve(),
    api: { synthesize: async () => { syntheses++; return new Blob(['speech']); } },
  });
  ui.get('send').focus(); ui.get('question').value = '读这个型号'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.active(), ui.get('send'));
  assert.equal(ui.get('relisten').textContent, '播放回答');
  assert.equal(ui.audios.length, 1);
  ui.get('relisten').click(); await tick();
  assert.equal(ui.audios.length, 2);
  assert.equal(syntheses, 1);
  ui.get('stop').click(); await tick();
});

test('streamed speech quota failure preserves the answer and explains why replay is unavailable', async () => {
  const ui = page({ mobile: true, autoSpeak: true, speech: {
    preparePlayback() {},
    async speak() { throw new Error('语音体验次数已达本小时上限，请稍后重听。'); },
  } });
  ui.get('question').value = '请告诉我乘车规定';
  ui.get('task-form').dispatch('submit'); await tick();
  assert.match(ui.get('status').textContent, /语音体验次数.*本小时上限/);
  assert.equal(ui.get('more-replay').disabled, false);
  assert.ok(ui.turns.length);
});

test('streamed answers prepare only the next part while the current part plays', async () => {
  const calls = [], pending = [], prepared = deferred();
  const text = '请核对航班和实际承运人。'.repeat(30);
  const ui = page({ autoSpeak: true, speech: {
    preparePlayback() {},
    prepare(part, options) { calls.push({ type: 'prepare', part, signal: options.signal }); return prepared.promise; },
    speak(part, options) {
      calls.push({ type: 'speak', part, prepared: options.preparedResponse });
      const playing = deferred(); pending.push(playing); options.onStart(); return playing.promise;
    },
  }, api: { turn: async () => ({ ...result(), answer: text }) } });
  ui.get('question').value = '核对乘机规定'; ui.get('task-form').dispatch('submit'); await tick();
  assert.deepEqual(calls.map(call => call.type), ['speak', 'prepare']);
  assert.ok(calls[0].part.length <= 200 && calls[1].part.length <= 200);
  pending[0].resolve(); await tick();
  assert.equal(calls[2].type, 'speak'); assert.equal(calls[2].prepared, prepared.promise);
  assert.equal(calls[2].part, calls[1].part);
  ui.get('stop-speech').click();
  assert.equal(calls[1].signal.aborted, true);
  pending[1].resolve(); prepared.resolve({}); await tick();
  assert.equal(calls.filter(call => call.type === 'speak').length, 2);
});

test('a failed streamed part cancels its queued request and does not play later parts', async () => {
  const queued = [];
  const ui = page({ autoSpeak: true, speech: {
    preparePlayback() {},
    prepare(part, options) { queued.push(options.signal); return Promise.resolve({}); },
    async speak(part, options) { options.onStart(); throw new Error('语音连接中断，请重听。'); },
  }, api: { turn: async () => ({ ...result(), answer: '请先核对航班。'.repeat(40) }) } });
  ui.get('question').value = '查询规定'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(queued.length, 1); assert.equal(queued[0].aborted, true);
  assert.match(ui.get('status').textContent, /语音连接中断/);
});

test('long speech begins with a short chunk and prepares only the next chunk while playing', async () => {
  const spoken = []; const text = '先联系车站确认接应地点。' + '请准备好购票证件。'.repeat(65);
  const ui = page({ autoSpeak: true, api: {
    turn: async () => ({ ...result(), answer: text }),
    synthesize: async (part, _rate, options) => { spoken.push({ part, signal: options.signal }); return new Blob([part]); },
  } });
  ui.get('question').value = '出行准备'; ui.get('task-form').dispatch('submit'); await tick();
  assert.ok(spoken[0].part.length <= 70);
  assert.equal(ui.audios.length, 1);
  assert.equal(spoken.length, 2, 'only one next chunk is prepared during first playback');
  ui.audios[0].onended(); await tick();
  assert.equal(ui.audios.length, 2); assert.equal(spoken.length, 3);
  ui.get('stop').click(); await tick();
  assert.ok(spoken.every(item => item.signal.aborted));
});

test('failed speech retains the same in-memory WAV for repeated retries on phone and desktop', async () => {
  for (const mobile of [true, false]) {
    const blobs = [];
    const ui = page({ mobile, api: { transcribe: async wav => { blobs.push(wav); if (blobs.length < 3) throw Object.assign(new Error('语音识别服务连接失败，请点击重新识别或输入文字。'), { retryable: true }); return '请帮我查询地铁协助'; } } });
    ui.get('question').value = '已输入的文字';
    ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
    const panel = child(ui, 'message-editor', 'asr-recovery'), retry = child(ui, 'message-editor', 'asr-retry');
    assert.equal(panel.hidden, false); assert.equal(ui.active(), retry);
    assert.match(ui.get('status').textContent, /语音识别服务连接失败/);
    assert.equal(ui.get('question').value, '已输入的文字'); assert.equal(ui.turns.length, 0);
    retry.click(); await tick(); assert.equal(panel.hidden, false);
    retry.click(); await tick();
    assert.equal(blobs.length, 3); assert.equal(blobs[0], blobs[1]); assert.equal(blobs[1], blobs[2]);
    assert.equal(ui.offlineRenders.length, 1); assert.equal(panel.hidden, true);
    assert.equal(ui.get('question').value, '已输入的文字\n请帮我查询地铁协助'); assert.equal(ui.turns.length, 0);
    assert.equal(ui.active(), ui.get('question'));
    assert.deepEqual([...ui.saved.keys()], [TaskClient.PREFERENCES_KEY, 'ss_cfg']);
    assert.doesNotMatch([...ui.saved.values()].join(''), /wav|audio|已输入|请帮我/);
  }
});

test('pending ASR retry cannot duplicate upload or restore text after a new task', async () => {
  const late = deferred(); let signal; let calls = 0;
  const ui = page({ api: { transcribe: async (_wav, options) => { calls++; if (calls === 1) throw new Error('语音识别服务连接失败，请点击重新识别或输入文字。'); signal = options.signal; return late.promise; } } });
  ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
  const retry = child(ui, 'message-editor', 'asr-retry'); retry.click(); retry.click(); await tick();
  assert.equal(calls, 2); assert.equal(retry.disabled, true);
  ui.get('new-task').click(); assert.equal(signal.aborted, true);
  late.resolve('迟到的语音'); await tick(); retry.click(); await tick();
  assert.equal(calls, 2); assert.equal(ui.get('question').value, ''); assert.equal(ui.turns.length, 0);
  assert.equal(child(ui, 'message-editor', 'asr-recovery').hidden, true);
});

test('new recording replaces failed audio and typing explicitly discards its retry', async () => {
  const blobs = [];
  const ui = page({ api: { transcribe: async wav => { blobs.push(wav); throw new Error('语音识别服务连接失败，请点击重新识别或输入文字。'); } } });
  for (let i = 0; i < 2; i++) { ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick(); }
  assert.notEqual(blobs[0], blobs[1]); assert.equal(ui.offlineRenders.length, 2);
  child(ui, 'message-editor', 'asr-retry').click(); await tick(); assert.equal(blobs[2], blobs[1]);
  child(ui, 'message-editor', 'asr-use-text').click();
  assert.equal(child(ui, 'message-editor', 'asr-recovery').hidden, true); assert.equal(ui.active(), ui.get('question'));
  child(ui, 'message-editor', 'asr-retry').click(); await tick(); assert.equal(blobs.length, 3);
});

test('unusable audio asks for a new recording without offering the same upload again', async () => {
  const ui = page({ api: { transcribe: async () => { throw Object.assign(new Error('录音没有有效声音，请重新录音或输入文字。'), { retryable: false }); } } });
  ui.get('mic').click(); await tick(); ui.get('mic').click(); await tick();
  assert.equal(child(ui, 'message-editor', 'asr-recovery').hidden, true);
  assert.equal(ui.active(), ui.get('question')); assert.match(ui.get('status').textContent, /重新录音/);
});

test('travel catalogue opens before any query and current mode selects scoped sources', async () => {
  let catalogCalls = 0;
  const evidence = { title: '应用主题', document_title: '正式铁路文件', issuer: '铁路发布机关', region: '中国大陆铁路，具体车站需确认', source_level: 'operator', verified_on: '2026-11-05', quote: '依据摘要', preparation_steps: ['询问接应位置'], url: 'https://example.com/rail' };
  for (const mobile of [true, false]) {
    const ui = page({ mobile, api: { travelSources: async () => { catalogCalls++; return { modes: [{ mode: 'rail', scope_note: '不同车站接应安排仍须确认。', sources: [evidence] }] }; } } });
    ui.get('scene-travel').click(); child(ui, 'travel-guide', 'travel-mode-rail').click();
    child(ui, 'travel-guide', 'travel-open-sources').click(); await tick();
    assert.equal(ui.get('travel-sources-dialog').open, true); assert.equal(ui.turns.length, 0);
    assert.equal(child(ui, 'travel-sources-content', 'travel-source-mode-rail').attributes['aria-pressed'], 'true');
    assert.match(descendants(ui.get('travel-sources-content')).map(el => el.textContent || '').join(' '), /正式铁路文件.*铁路发布机关.*中国大陆铁路/s);
    ui.get('close-travel-sources').click(); assert.equal(ui.get('travel-sources-dialog').open, false);
  }
  assert.equal(catalogCalls, 2);
});

test('travel answers expose the same scoped source cards on phone and desktop without expanding long summaries', async () => {
  const evidence = { title: '申请协助', document_title: '某运营方服务规定', issuer: '真实发布机构', region: '仅适用该运营方', source_level: 'operator', verified_on: '2026-11-05', quote: '中文摘要', preparation_steps: ['提前询问协助安排'], preparation_label: '出发前询问建议（非原文条款）', url: 'https://example.com/operator' };
  const ui = page({ api: { turn: async body => ({ ...result(), state: { ...result().state, domain: 'travel' }, travel_info: body.travel_info, evidence: [evidence] }) } });
  ui.get('scene-travel').click(); child(ui, 'travel-guide', 'travel-mode-rail').click(); child(ui, 'travel-guide', 'travel-topic-visual_assistance').click(); await tick();
  assert.equal(ui.get('evidence-details').open, true);
  const cards = [ui.get('evidence-list'), ui.get('desktop-chat')].map(root => descendants(root));
  for (const nodes of cards) {
    assert.ok(nodes.some(el => el.textContent === evidence.document_title));
    assert.ok(nodes.some(el => el.textContent === evidence.issuer));
    assert.ok(nodes.some(el => el.textContent === evidence.region));
    assert.ok(nodes.some(el => el.textContent === evidence.preparation_label));
    assert.equal(nodes.find(el => el.className === 'source-excerpt').open, false);
  }
});


test('each specialty uses the preferred streaming recorder once and never starts buffered ASR', async () => {
  for (const scene of ['look', 'aid', 'travel']) {
    let starts = 0, finishes = 0, bufferedCalls = 0;
    const text = { look: '眼前是什么', aid: '这个辅具的功能是什么', travel: '地铁出行需要什么协助' }[scene];
    const ui = page({ mobile: true,
      speech: { supported: true, preparePlayback() {}, startRecording() { starts++; return { ready: Promise.resolve(), finish: async () => { finishes++; return text; }, cancel() {} }; } },
      api: { transcribe: async () => { bufferedCalls++; return '不应使用的旧录音'; } },
    });
    ui.get(`scene-${scene}`).click();
    ui.get('mic').dispatch('pointerdown', { pointerId: 20, button: 0 }); await tick();
    ui.get('mic').dispatch('pointerup', { pointerId: 20 });
    ui.get('mic').dispatch('click', { detail: 1 }); await tick();
    assert.equal(starts, 1); assert.equal(finishes, 1); assert.equal(bufferedCalls, 0);
    assert.equal(ui.recorder(), undefined); assert.equal(ui.turns.length, 1);
    assert.equal(ui.turns[0].text, text); assert.equal(ui.turns[0].action, 'turn');
    assert.equal(ui.get('journey-draft'), undefined);
    assert.equal(ui.get('result-options').hidden, scene === 'look');
  }
});

test('changing specialty cancels a pending streamed transcript before it can restore the old scene', async () => {
  for (const scene of ['look', 'aid', 'travel']) {
    const final = deferred(); let cancelled = 0;
    const ui = page({ mobile: true, speech: { supported: true, preparePlayback() {}, startRecording: () => ({ ready: Promise.resolve(), finish: () => final.promise, cancel() { cancelled++; } }) } });
    ui.get(`scene-${scene}`).click();
    ui.get('tap-mic').click(); await tick(); ui.get('tap-mic').click();
    const next = scene === 'travel' ? 'look' : 'travel'; ui.get(`scene-${next}`).click();
    final.resolve('迟到的旧场景问题'); await tick();
    assert.ok(cancelled > 0); assert.equal(ui.turns.length, 0); assert.equal(ui.get('question').value, '');
    assert.equal(ui.get('answer').hidden, true); assert.equal(ui.get('scene-travel').attributes['aria-pressed'], String(next === 'travel'));
    assert.equal(ui.get('result-options').hidden, true); assert.equal(ui.get('journey-draft'), undefined);
  }
});

test('buffered recording and streaming recording ignore the same incidental acknowledgement', async () => {
  for (const streaming of [false, true]) {
    const speech = streaming ? { supported: true, preparePlayback() {}, startRecording: () => ({ ready: Promise.resolve(), finish: async () => '嗯。', cancel() {} }) } : undefined;
    const ui = page({ mobile: true, speech, api: { transcribe: async () => '嗯。' } });
    ui.get('tap-mic').click(); await tick(); ui.get('tap-mic').click(); await tick();
    assert.equal(ui.turns.length, 0); assert.equal(ui.get('question').value, '');
    assert.equal(child(ui, 'message-editor', 'asr-recovery').hidden, true);
  }
});

test('buffered and streaming recordings submit acknowledgement replies to a canonical pending question', async () => {
  for (const streaming of [false, true]) {
    const sent = [], pending = { id: 'pending-one', text: '请确认是否继续核对', kind: 'clarification' };
    const speech = streaming ? { supported: true, preparePlayback() {}, startRecording: () => ({ ready: Promise.resolve(), finish: async () => '好的', cancel() {} }) } : undefined;
    const ui = page({ mobile: true, speech, api: {
      transcribe: async () => '好的',
      turn: async body => { sent.push(body); return { ...result(), answer: pending.text, state: { ...result().state, domain: 'general', dialogue: { pending } } }; },
    } });
    ui.get('question').value = '请看看'; ui.get('task-form').dispatch('submit'); await tick();
    ui.get('tap-mic').click(); await tick(); ui.get('tap-mic').click(); await tick();
    assert.equal(sent.length, 2); assert.equal(sent[1].text, '好的');
    assert.deepEqual(sent[1].state.dialogue.pending, pending);
  }
});


test('saved recheck synchronizes transport guide visibility when returning from another specialty', async () => {
  for (const domain of ['travel', 'aid']) {
    const saved = SecondSightSaved.project({ ...result(), state: { ...result().state, domain },
      ...(domain === 'travel' ? { travel_info: { mode: 'rail', service: 'visual_assistance', operator: null } } : {}),
    });
    const ui = page({ storage: { getItem: key => key === SecondSightSaved.STORAGE_KEY ? JSON.stringify([saved]) : key === TaskClient.PREFERENCES_KEY ? '{"autoSpeak":false}' : null, setItem() {} } });
    ui.get(domain === 'travel' ? 'scene-aid' : 'scene-travel').click();
    assert.equal(ui.get('travel-guide').hidden, domain === 'travel');
    ui.get('open-saved').click(); descendants(ui.get('saved-list')).find(e => e.textContent === '查看结果').click();
    ui.get('saved-recheck').click(); await tick();
    assert.equal(ui.get(`scene-${domain}`).attributes['aria-pressed'], 'true');
    assert.equal(ui.get('travel-guide').hidden, domain !== 'travel');
    assert.equal(ui.get('journey-draft'), undefined);
  }
});


test('a granted camera without a usable first frame releases the stream and permits a manual retry', async () => {
  for (const stallsAtPlay of [true, false]) {
    const clock = fakeClock(); let stops = 0;
    const ui = page({ mobile: true, clock, getUserMedia: async () => ({getTracks: () => [{stop() { stops++; }}]}) });
    const video = ui.get('camera-video');
    Object.assign(video, { videoWidth: 0, videoHeight: 0, readyState: 0, play: () => stallsAtPlay ? new Promise(() => {}) : Promise.resolve() });
    ui.get('open-camera').click(); await tick();
    clock.advance(12000); await tick();
    assert.equal(stops, 1);
    assert.equal(video.srcObject, null);
    assert.equal(ui.get('open-camera').disabled, false);
    assert.match(ui.get('camera-help').textContent, /没有收到.*画面/);
    ui.hide();
  }
});

test('automatic mobile look starts rear preview alone and preserves initial focus', async () => {
  const media = [], calls = [];
  const stream = { getTracks: () => [{ stop() {} }] };
  const ui = page({ mobile: true, autoCamera: true, initialFocus: 'scene-look',
    getUserMedia: async options => { media.push(options); return stream; },
    api: { visual: async () => calls.push('visual'), transcribe: async () => calls.push('asr'), synthesize: async () => calls.push('tts'), turn: async () => calls.push('turn') },
  });
  await tick();
  assert.equal(media.length, 1); assert.equal(media[0].audio, false);
  assert.equal(media[0].video.facingMode.ideal, 'environment');
  assert.equal(ui.get('camera-video').srcObject, stream); assert.equal(ui.get('close-camera').hidden, true);
  assert.equal(ui.active(), ui.get('scene-look')); assert.equal(ui.recorder(), undefined);
  assert.equal(ui.get('status').textContent || '', '');
  assert.deepEqual(calls, []); assert.deepEqual(ui.realtimeCalls, []);
  ui.show(); await tick(); assert.equal(media.length, 1);
});

test('automatic mobile look leaves desktop camera manual with its existing focus behavior', async () => {
  let opens = 0;
  const ui = page({ autoCamera: true, getUserMedia: async () => { opens++; return { getTracks: () => [{ stop() {} }] }; } });
  await tick(); assert.equal(opens, 0);
  ui.get('open-camera').click(); await tick();
  assert.equal(opens, 1); assert.equal(ui.get('close-camera').hidden, false);
  assert.equal(ui.active(), ui.get('quick-describe'));
});

test('automatic mobile look blocks permission retries until explicit retry succeeds', async () => {
  let opens = 0;
  const ui = page({ mobile: true, autoCamera: true, initialFocus: 'scene-look', getUserMedia: async () => {
    opens++; if (opens === 1) throw new DOMException('denied', 'NotAllowedError');
    return { getTracks: () => [{ stop() {} }] };
  } });
  await tick(); assert.equal(opens, 1); assert.match(ui.get('camera-help').textContent, /权限/);
  assert.equal(ui.active(), ui.get('scene-look')); assert.equal(ui.get('open-camera').disabled, false);
  ui.hide(); ui.show(); ui.get('scene-aid').click(); ui.get('scene-look').click(); await tick();
  assert.equal(opens, 1);
  ui.get('open-camera').click(); await tick(); assert.equal(opens, 2);
  ui.hide(); ui.show(); await tick(); assert.equal(opens, 3);
});

test('slow camera permission leaves one request alive and offers manual retry', async () => {
  const clock = fakeClock(), waiting = deferred(); let opens = 0;
  const stream = { getTracks: () => [{ stop() {} }] };
  const ui = page({ mobile: true, autoCamera: true, clock, getUserMedia: () => { opens++; return waiting.promise; } });
  const button = ui.get('open-camera'); assert.equal(button.disabled, true);
  clock.advance(15000);
  assert.equal(button.disabled, false); assert.match(button.textContent, /重新|重试/);
  assert.match(ui.get('status').textContent, /相机/); assert.equal(opens, 1);
  ui.show(); assert.equal(opens, 1, 'a delayed response must not automatically open a second request');
  waiting.resolve(stream); await tick();
  assert.equal(ui.get('camera-video').srcObject, stream, 'the original permission prompt can still succeed');
  assert.equal(button.hidden, true); assert.equal(ui.get('status').textContent, '');
  ui.hide();
});

test('manual camera retry ignores a stale success or denial and keeps the new preview', async () => {
  for (const denied of [false, true]) {
    const clock = fakeClock(); let resolveOld, rejectOld, opens = 0, oldStops = 0, newStops = 0;
    const oldRequest = new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    const newStream = { getTracks: () => [{ stop() { newStops++; } }] };
    const ui = page({ mobile: true, autoCamera: true, clock, getUserMedia: async () => ++opens === 1 ? oldRequest : newStream });
    clock.advance(15000); const button = ui.get('open-camera');
    assert.equal(button.disabled, false); button.click(); await tick(); assert.equal(opens, 2);
    if (denied) rejectOld(new DOMException('denied', 'NotAllowedError'));
    else resolveOld({ getTracks: () => [{ stop() { oldStops++; } }] });
    await tick(); clock.advance(15000);
    assert.equal(ui.get('camera-video').srcObject, newStream); assert.equal(oldStops, denied ? 0 : 1);
    assert.equal(newStops, 0); assert.equal(ui.get('status').textContent, '');
    ui.hide(); ui.show(); await tick(); assert.equal(opens, 3, 'an old denial cannot block future auto-preview');
    ui.hide();
  }
});

test('automatic mobile look starts on visible entry and releases each hidden preview', async () => {
  let opens = 0, stops = 0;
  const ui = page({ mobile: true, autoCamera: true, hidden: true, getUserMedia: async () => {
    opens++; return { getTracks: () => [{ stop() { stops++; } }] };
  } });
  assert.equal(opens, 0); ui.show(); await tick(); assert.equal(opens, 1);
  ui.hide(); assert.equal(stops, 1); assert.equal(ui.get('camera-video').srcObject, null);
  ui.show(); await tick(); assert.equal(opens, 2);
  ui.get('scene-aid').click(); await tick(); assert.equal(stops, 2); assert.equal(opens, 2); assert.equal(ui.get('close-camera').hidden, true);
  ui.get('scene-look').click(); await tick(); assert.equal(opens, 3);
});

test('automatic mobile look stops late permission streams after hidden or specialty departure', async () => {
  for (const leave of [ui => ui.hide(), ui => ui.get('scene-travel').click()]) {
    const permission = deferred(); let stops = 0;
    const ui = page({ mobile: true, autoCamera: true, getUserMedia: () => permission.promise });
    leave(ui); permission.resolve({ getTracks: () => [{ stop() { stops++; } }] }); await tick();
    assert.equal(stops, 1); assert.equal(ui.get('camera-video').srcObject, null);
    assert.equal(ui.get('capture').disabled, true);
  }
});

test('automatic mobile look rejects a pending stream when editing starts without cancelling the draft', async () => {
  const permission = deferred(); let stops = 0;
  const ui = page({ mobile: true, autoCamera: true, getUserMedia: () => permission.promise });
  ui.get('type-question').click(); ui.get('question').value = '保留这句未发送的问题'; ui.get('question').dispatch('input');
  const status = ui.get('status').textContent;
  permission.resolve({ getTracks: () => [{ stop() { stops++; } }] }); await tick();
  assert.equal(stops, 1); assert.equal(ui.get('camera-video').srcObject, null);
  assert.equal(ui.get('question').value, '保留这句未发送的问题'); assert.equal(ui.active(), ui.get('question'));
  assert.equal(ui.get('status').textContent, status); assert.equal(ui.turns.length, 0);
});

test('automatic mobile look keeps uploaded still authoritative until explicit return to preview', async () => {
  let opens = 0;
  const ui = page({ mobile: true, autoCamera: true, getUserMedia: async () => { opens++; return { getTracks: () => [{ stop() {} }] }; } });
  await tick(); await uploadPhotos(ui);
  const still = ui.get('camera-still').src;
  ui.hide(); ui.show(); await tick();
  assert.equal(opens, 1); assert.equal(ui.get('camera-video').srcObject, null);
  assert.equal(ui.get('camera-still').src, still); assert.equal(ui.get('open-camera').textContent, '返回取景');
  ui.get('open-camera').click(); await tick(); assert.equal(opens, 2);
  assert.equal(ui.get('photos').children.length, 1); assert.equal(ui.get('camera-still').hidden, true);
});

test('automatic mobile look waits for file picker cancel before resuming and never loops after denial', async () => {
  let opens = 0;
  const ui = page({ mobile: true, autoCamera: true, getUserMedia: async () => { opens++; return { getTracks: () => [{ stop() {} }] }; } });
  await tick(); ui.get('upload').click(); ui.hide(); ui.show(); await tick(); assert.equal(opens, 1);
  ui.get('photo-files').dispatch('cancel'); await tick(); assert.equal(opens, 2);
  ui.get('photo-files').dispatch('cancel'); await tick(); assert.equal(opens, 2);
  const denied = page({ mobile: true, autoCamera: true, getUserMedia: async () => { throw new DOMException('denied', 'NotAllowedError'); } });
  await tick(); denied.get('upload').click(); denied.show(); denied.get('photo-files').dispatch('cancel'); await tick();
  assert.match(denied.get('camera-help').textContent, /权限/); assert.equal(denied.get('camera-video').srcObject, null);
});

test('automatic mobile look cannot interrupt editor, drafts, recording or realtime during visible recovery', async () => {
  for (const active of ['editor', 'draft', 'recording', 'realtime']) {
    const calls = [];
    const ui = page({ mobile: true, getUserMedia: async options => { calls.push(options); return { getTracks: () => [{ stop() {} }] }; } });
    if (active === 'editor') ui.get('type-question').click();
    if (active === 'draft') ui.get('question').value = '未发送的草稿';
    if (active === 'recording') { ui.get('tap-mic').click(); await tick(); }
    if (active === 'realtime') { ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick(); }
    const before = calls.length, focus = ui.active(), status = ui.get('status').textContent;
    ui.show(); await tick();
    assert.equal(calls.length, before); assert.equal(ui.active(), focus); assert.equal(ui.get('status').textContent, status);
    if (active === 'recording') assert.equal(ui.recorder().state, 'recording');
    if (active === 'realtime') assert.equal(ui.realtime.active, true);
  }
});


test('automatic mobile look leaves active request, narration and photo preparation intact', async () => {
  for (const activity of ['request', 'speech', 'preparing']) {
    let media = 0, signal;
    const pending = deferred();
    const ui = page({ mobile: true, autoSpeak: activity === 'speech',
      getUserMedia: async () => { media++; return { getTracks: () => [{ stop() {} }] }; },
      api: activity === 'request' ? { turn: async (_body, options) => { signal = options.signal; return pending.promise; } }
        : activity === 'speech' ? { synthesize: async (_text, _rate, options) => { signal = options.signal; return pending.promise; } } : {},
    });
    if (activity === 'preparing') {
      ui.get('photo-files').files = [{ type: 'image/png', size: 100 }]; ui.get('photo-files').dispatch('change');
    } else { ui.get('question').value = '请帮我看看'; ui.get('task-form').dispatch('submit'); await tick(); }
    const status = ui.get('status').textContent;
    ui.show(); await tick(); assert.equal(media, 0); assert.equal(ui.get('status').textContent, status);
    if (signal) assert.equal(signal.aborted, false);
    if (activity === 'preparing') { ui.images[0].onload(); await tick(); assert.equal(ui.get('photos').children.length, 1); }
    else if (activity === 'request') { pending.resolve(result()); await tick(); assert.equal(ui.get('answer-text').textContent, '先确认使用距离'); }
    else { ui.get('stop').click(); pending.resolve(new Blob(['audio'])); await tick(); }
  }
});

test('automatic mobile look rejects pending camera permission when a microphone turn takes over', async () => {
  const camera = deferred(); let cameraStops = 0;
  const ui = page({ mobile: true, autoCamera: true, getUserMedia: options => options.audio
    ? Promise.resolve({ getTracks: () => [{ stop() {} }] }) : camera.promise });
  ui.get('tap-mic').click(); await tick();
  camera.resolve({ getTracks: () => [{ stop() { cameraStops++; } }] }); await tick();
  assert.equal(cameraStops, 1); assert.equal(ui.get('camera-video').srcObject, null);
  assert.equal(ui.recorder().state, 'recording'); assert.equal(ui.get('mic-label').textContent, '结束录音');
});


test('automatic mobile look remembers a permission denial even after its view was invalidated', async () => {
  for (const hidden of [true, false]) {
    let reject, opens = 0;
    const pending = new Promise((_resolve, fail) => { reject = fail; });
    const ui = page({ mobile: true, autoCamera: true, getUserMedia: async () => {
      opens++; if (opens === 1) return pending;
      return { getTracks: () => [{ stop() {} }] };
    } });
    if (hidden) ui.hide(); else ui.get('scene-travel').click();
    reject(new DOMException('denied', 'NotAllowedError')); await tick();
    if (hidden) ui.show(); else ui.get('scene-look').click();
    await tick(); assert.equal(opens, 1);
    ui.get('open-camera').click(); await tick(); assert.equal(opens, 2);
  }
});


test('automatic mobile look does not relatch an old denial after a newer explicit camera succeeds', async () => {
  let reject, opens = 0;
  const pending = new Promise((_resolve, fail) => { reject = fail; });
  const ui = page({ mobile: true, autoCamera: true, getUserMedia: async () => {
    opens++; if (opens === 1) return pending;
    return { getTracks: () => [{ stop() {} }] };
  } });
  ui.get('scene-aid').click(); ui.get('aid-start-camera').click(); await tick();
  assert.equal(opens, 2); assert.ok(ui.get('camera-video').srcObject);
  reject(new DOMException('old denied', 'NotAllowedError')); await tick();
  ui.get('scene-look').click(); await tick();
  assert.equal(opens, 3); assert.ok(ui.get('camera-video').srcObject);
});


function visibleMoreItems(ui) {
  const html = fs.readFileSync(path.join(__dirname, '../web/index.html'), 'utf8');
  const menu = /class="more-options">([\s\S]*?)<\/div>/.exec(html)[1];
  return [...menu.matchAll(/id="([^"]+)"/g)].map(([, id]) => id).filter(id => !ui.get(id).hidden);
}

test('look offers lens recovery only in the appropriate place and opens one replacement on demand', async () => {
  for (const lens of ['main', 'tele', 'unconfirmed']) {
    const streams = [], stopped = [];
    const capture = {
      async acquireCamera() {
        const stream = { getTracks: () => [{ stop: () => stopped.push(stream) }] }; streams.push(stream); return stream;
      },
      async configurePreview() {},
      lensStatus: stream => stream === streams[0] ? lens : 'main',
    };
    const ui = page({ mobile: true, autoCamera: true, cameraCapture: capture }); await tick();
    assert.equal(ui.get('recheck-tele').hidden, lens !== 'tele');
    ui.get('more').click();
    assert.equal(visibleMoreItems(ui).includes('more-recheck-lens'), lens === 'unconfirmed');
    if (lens === 'unconfirmed') ui.get('more-recheck-lens').click();
    else {
      ui.get('close-more').click();
      if (lens === 'tele') ui.get('recheck-tele').click();
    }
    await tick();
    assert.equal(streams.length, lens === 'main' ? 1 : 2);
    assert.equal(stopped.length, lens === 'main' ? 0 : 1);
    assert.equal(ui.get('camera-video').srcObject, streams.at(-1));
    assert.equal(ui.get('recheck-tele').hidden, true);
    ui.get('more').click(); assert.ok(!visibleMoreItems(ui).includes('more-recheck-lens'));
    ui.hide();
  }
});

test('stale recheck actions cannot interrupt active realtime or visual recognition', async () => {
  const pending = deferred(), streams = []; let stops = 0;
  const capture = {
    async acquireCamera() {
      const stream = { getTracks: () => [{ stop() { stops++; } }] }; streams.push(stream); return stream;
    },
    async configurePreview() {}, lensStatus: () => 'tele',
  };
  const ui = page({ mobile: true, autoCamera: true, autoSpeak: false, cameraCapture: capture,
    api: { visual: async () => pending.promise } }); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
  ui.get('quick-describe').click(); await tick();
  assert.equal(ui.get('recheck-tele').hidden, true);
  ui.get('recheck-tele').click(); await tick();
  assert.equal(stops, 0);
  pending.resolve({ has_content: true, text: '桌面' }); await tick();
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  assert.ok(ui.realtime.active); assert.equal(ui.get('recheck-tele').hidden, true);
  ui.get('more-recheck-lens').click(); await tick();
  assert.equal(streams.length, 1); assert.equal(stops, 0); assert.ok(ui.realtime.active);
  ui.hide();
});

test('simplified More contains only settings for a fresh look scene and removes duplicate aliases globally', () => {
  for (const mobile of [false, true]) {
    const ui = page({ mobile }); ui.get('more').click();
    assert.deepEqual(visibleMoreItems(ui), ['more-settings']);
    for (const id of ['more-camera-switch', 'more-tap', 'more-upload', 'more-text', 'more-capture', 'more-observe']) assert.equal(ui.get(id), undefined);
    for (const id of ['mic', 'type-question', 'upload', 'observe-toggle', 'capture']) assert.ok(ui.get(id));
    assert.doesNotMatch(ui.get('voice-help').textContent, /更多/);
  }
});

test('simplified More shows replay and reset only with a reply or current content', async () => {
  const ui = page({ mobile: true });
  ui.get('question').value = '保留草稿'; ui.get('more').click();
  assert.deepEqual(visibleMoreItems(ui), ['more-settings', 'more-reset']); ui.get('close-more').click();
  ui.get('task-form').dispatch('submit'); await tick(); ui.get('more').click();
  assert.deepEqual(visibleMoreItems(ui), ['more-replay', 'more-settings', 'more-reset']);
  ui.get('more-reset').click(); ui.get('more').click();
  assert.deepEqual(visibleMoreItems(ui), ['more-settings']);
});

test('simplified More keeps saved results in specialties and materials only for relevant aid content', async () => {
  for (const scene of ['aid', 'travel']) {
    const ui = page({ mobile: true }); ui.get(`scene-${scene}`).click(); ui.get('more').click();
    assert.deepEqual(visibleMoreItems(ui), ['open-saved', 'more-settings']); ui.get('close-more').click();
    await uploadPhotos(ui); ui.get('more').click();
    assert.deepEqual(visibleMoreItems(ui), scene === 'aid'
      ? ['open-saved', 'more-materials', 'more-settings', 'more-reset']
      : ['open-saved', 'more-settings', 'more-reset']);
    ui.get('close-more').click(); ui.get('question').value = '核对条件'; ui.get('task-form').dispatch('submit'); await tick(); ui.get('more').click();
    assert.deepEqual(visibleMoreItems(ui), scene === 'aid'
      ? ['open-saved', 'more-save-result', 'more-export-result', 'more-replay', 'more-materials', 'more-settings', 'more-reset']
      : ['open-saved', 'more-replay', 'more-settings', 'more-reset']);
  }
});

test('simplified More opening and closing preserves narration, draft and conversation', async () => {
  const audio = deferred(); let signal;
  const ui = page({ mobile: true, autoSpeak: true, api: { synthesize: async (_text, _rate, options) => { signal = options.signal; return audio.promise; } } });
  ui.get('question').value = '帮我看看'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('question').value = '另一句尚未发送的文字';
  const rows = ui.get('desktop-chat').children.slice(), status = ui.get('status').textContent;
  ui.get('more').focus(); ui.get('more').click(); ui.get('close-more').click();
  assert.equal(signal.aborted, false); assert.equal(ui.get('question').value, '另一句尚未发送的文字');
  assert.deepEqual(ui.get('desktop-chat').children, rows); assert.equal(ui.get('status').textContent, status);
  assert.equal(ui.active(), ui.get('more'));
  ui.get('stop').click(); audio.resolve(new Blob(['audio'])); await tick();
});

test('simplified More settings and saved dialogs return focus while materials moves focus into its content', async () => {
  const ui = page({ mobile: true });
  ui.get('more').focus(); ui.get('more').click(); ui.get('more-settings').click();
  assert.equal(ui.get('more-dialog').open, false); assert.equal(ui.get('settings-dialog').open, true);
  ui.get('close-settings').click(); assert.equal(ui.active(), ui.get('more'));
  ui.get('scene-aid').click(); ui.get('more').focus(); ui.get('more').click(); ui.get('open-saved').click();
  assert.equal(ui.get('more-dialog').open, false); assert.equal(ui.get('saved-dialog').open, true);
  ui.get('close-saved').click(); assert.equal(ui.active(), ui.get('more'));
  await uploadPhotos(ui); ui.get('more').click(); ui.get('more-materials').click();
  assert.equal(ui.get('more-dialog').open, false); assert.equal(ui.get('materials-panel').open, true);
  assert.equal(ui.active(), ui.get('materials-summary'));
});


test('simplified More asynchronous close cannot pull focus out of the saved dialog or materials', async () => {
  const ui = page({ mobile: true, asyncDialogClose: true }); ui.get('scene-aid').click();
  ui.get('more').focus(); ui.get('more').click(); ui.get('open-saved').click(); ui.get('close-saved').focus();
  await tick(); assert.equal(ui.active(), ui.get('close-saved'));
  ui.get('close-saved').click(); await tick(); assert.equal(ui.active(), ui.get('more'));
  await uploadPhotos(ui); ui.get('more').click(); ui.get('more-materials').click();
  await tick(); assert.equal(ui.active(), ui.get('materials-summary'));
  ui.get('more').click(); ui.get('more-settings').click(); ui.get('close-settings').focus();
  await tick(); assert.equal(ui.active(), ui.get('close-settings'));
  ui.get('close-settings').click(); await tick(); assert.equal(ui.active(), ui.get('more'));
});


test('ordinary preview uses shared camera selection and zoom ownership guards', async () => {
  const calls = [], zooms = []; let native = 0, stopped = 0;
  const media = { getTracks: () => [{ stop() { stopped++; } }], getVideoTracks: () => [] };
  const ui = page({ mobile: true, getUserMedia: async () => { native++; return media; },
    cameraCapture: { acquireCamera: async options => { calls.push(options); return media; }, resetZoom: async (...args) => zooms.push(args) } });
  ui.get('open-camera').click(); await tick();
  assert.equal(calls.length, 1); assert.equal(native, 0);
  assert.equal(ui.get('camera-video').srcObject, media); assert.equal(zooms[0][0], media);
  assert.equal(calls[0].isCurrent(), true); assert.equal(zooms[0][1](), true);
  ui.hide(); assert.equal(calls[0].isCurrent(), false); assert.equal(stopped, 1);
});

test('realtime fallback and ordinary preview expose the same camera selector', async () => {
  const calls = []; const media = { getTracks: () => [], getVideoTracks: () => [] }; let current = true;
  const ui = page({ cameraCapture: { acquireCamera: async options => { calls.push(options); return media; }, resetZoom: async () => {} } });
  assert.equal(await ui.realtimeOptions().acquireCamera(() => current), media);
  assert.equal(calls.length, 1); assert.equal(calls[0].isCurrent(), true);
  current = false; assert.equal(calls[0].isCurrent(), false);
});


test('selected preview delegates optional quality configuration to the shared camera policy', async () => {
  const configured = []; const media = { getTracks: () => [{ stop() {} }], getVideoTracks: () => [] };
  const ui = page({ cameraCapture: { acquireCamera: async () => media,
    configurePreview: async (...args) => configured.push(args), resetZoom: () => assert.fail('quality policy must own zoom and resolution') } });
  ui.get('open-camera').click(); await tick();
  assert.equal(configured.length, 1); assert.equal(configured[0][0], media); assert.equal(configured[0][1](), true);
});


test('all scene realtime instructions fit a small UTF8 control message and retain evidence boundaries', async () => {
  for (const scene of ['look', 'aid', 'travel']) {
    const ui = page(); if (scene !== 'look') ui.get('scene-' + scene).click();
    ui.get('realtime-toggle').click(); if (scene !== 'aid') ui.get('realtime-confirm').click(); await tick();
    const instructions = ui.realtimeCalls.find(([type]) => type === 'start')[1].instructions;
    assert.ok(Buffer.byteLength(instructions, 'utf8') <= 375, scene + ': instructions exceed measured network budget');
    for (const rule of [/平稳温和.*语气一致/, /回答当前问题/, /问候不描述画面/, /只述所见/, /日期保质期.*清晰标注.*不猜/, /规格配置.*出行规则.*核对/, /不确认激活.*预约成功.*不保证获批/, /不判断过街安全/]) assert.match(instructions, rule);
  }
});

test('entering aid and returning to the foreground leave camera and microphone off until requested', async () => {
  const media = [];
  const ui = page({ mobile: true, getUserMedia: async options => {
    media.push(options); return { getTracks: () => [{ stop() {} }] };
  } });
  ui.get('scene-aid').click(); await tick();
  ui.hide(); ui.show(); await tick();
  assert.equal(media.length, 0); assert.equal(ui.get('camera-video').srcObject, null);
  assert.equal(ui.get('open-camera').textContent, '拍商品');
  assert.equal(ui.get('aid-voice-status').hidden, true);
  assert.equal(ui.active(), ui.get('realtime-toggle'));
  assert.match(ui.get('camera-welcome-title').textContent, /辅具/);
  assert.match(ui.get('camera-welcome-description').textContent, /需要/);
  assert.match(ui.get('camera-help').textContent, /辅具/);
  assert.equal(ui.turns.length, 0); assert.deepEqual(ui.realtimeCalls, []);
  ui.get('open-camera').click(); await tick();
  assert.equal(media.length, 1); assert.equal(media[0].audio, false);
  assert.equal(ui.get('close-camera').hidden, false); assert.ok(ui.get('camera-video').srcObject);
  ui.get('close-camera').click(); assert.equal(ui.get('camera-video').srcObject, null);
  ui.get('scene-look').click(); await tick();
  assert.equal(ui.get('camera-welcome-title').textContent, '想看什么，开口问我');
});

test('an explicit aid voice session can use a late preview without reopening camera or microphone', async () => {
  const permission = deferred();
  const track = { readyState: 'live', enabled: true, stop() { this.readyState = 'ended'; } };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  let acquisitions = 0;
  const ui = page({ mobile: true, getUserMedia: () => { acquisitions++; return permission.promise; } });
  ui.get('scene-aid').dispatch('click', { isTrusted: true }); await tick();
  assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick();
  assert.equal(ui.realtime.active, true);
  assert.equal(ui.realtimeCalls[0][1].withVideo, false);
  assert.equal(acquisitions, 0);
  ui.get('open-camera').click(); await tick();
  permission.resolve(stream); await tick();
  assert.equal(acquisitions, 1); assert.equal(ui.get('camera-video').srcObject, stream);
  const rt = ui.realtimeOptions();
  rt.onSpeechStart({ itemId: 'photo' }); rt.onSpeechEnd({ itemId: 'photo' });
  rt.onTranscript('user', '这件商品是什么', true, { itemId: 'photo' }); await tick();
  assert.equal(ui.turns.length, 1); assert.equal(ui.turns[0].images.length, 1);
  ui.get('close-camera').click(); assert.equal(ui.realtime.active, true);
  assert.equal(track.readyState, 'ended');
  ui.get('realtime-toggle').click(); assert.equal(ui.realtime.active, false);
});

test('a denied explicit aid camera request preserves text entry and does not retry on visibility', async () => {
  let calls = 0;
  const ui = page({ mobile: true, getUserMedia: async () => { calls++; throw new DOMException('denied', 'NotAllowedError'); } });
  ui.get('scene-aid').click(); await tick();
  assert.equal(calls, 0); ui.get('open-camera').click(); await tick();
  ui.hide(); ui.show(); await tick(); assert.equal(calls, 1);
  assert.equal(ui.get('open-camera').hidden, false);
  assert.match(ui.get('camera-welcome-title').textContent, /辅具/);
  ui.get('type-question').click(); ui.get('question').value = '我想买盲杖';
  ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].scene, 'aid'); assert.equal(ui.turns[0].images.length, 0);
});

test('only the aid continuous-chat button starts transcription-only conversation and submits every turn without a draft', async () => {
  let revision = 0; const requests = [];
  const ui = page({ mobile: true, api: { turn: async body => { requests.push(body); return { ...result(), state: { ...result().state, revision: ++revision }, answer: body.text, speech: body.text }; } } });
  ui.get('scene-aid').dispatch('click', { isTrusted: true }); await tick();
  assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick();
  assert.equal(ui.realtime.active, true);
  assert.equal(ui.realtimeCalls[0][1].transcriptionOnly, true);
  assert.equal(ui.realtimeCalls[0][1].withVideo, false);
  const rt = ui.realtimeOptions();
  rt.onSpeechStart({ itemId: 'u1' });
  assert.equal(rt.onTranscript('user', '我想买盲杖，预算20元', true, { itemId: 'u1' }), false);
  await tick(); assert.equal(requests.length, 1); assert.equal(requests[0].scene, 'aid');
  assert.equal(ui.get('question').value, ''); assert.equal(ui.realtime.active, true);
  rt.onSpeechStart({ itemId: 'u2' }); rt.onTranscript('user', '我不知道型号', true, { itemId: 'u2' }); await tick();
  assert.equal(requests.length, 2); assert.equal(requests[1].state.revision, 1);
  assert.equal(requests[1].text, '我不知道型号');
  assert.equal(ui.get('question').value, ''); assert.equal(ui.realtime.active, true);
  ui.hide(); assert.equal(ui.realtime.active, false);
});

test('aid interruption discards a late task result and does not overwrite the next answer', async () => {
  const old = deferred(); let calls = 0;
  const ui = page({ api: { turn: async () => ++calls === 1 ? old.promise : { ...result(), answer: '新问题的回答', speech: '新问题的回答' } } });
  ui.get('scene-aid').dispatch('click', { isTrusted: true }); await tick();
  assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick();
  const rt = ui.realtimeOptions();
  rt.onSpeechStart({ itemId: 'a' }); rt.onTranscript('user', '旧问题', true, { itemId: 'a' }); await tick();
  rt.onSpeechStart({ itemId: 'b' }); rt.onTranscript('user', '先回答这个新问题', true, { itemId: 'b' }); await tick();
  old.resolve({ ...result(), answer: '迟到的旧回答' }); await tick();
  const text = descendants(ui.get('desktop-chat')).map(e => e.textContent || '').join(' ');
  assert.match(text, /新问题的回答/); assert.doesNotMatch(text, /迟到的旧回答/);
  assert.equal(ui.realtime.active, true);
});

test('aid voice request failure preserves retry and keeps the microphone session available', async () => {
  let failed = false;
  const ui = page({ api: { turn: async () => { if (!failed) { failed = true; throw new Error('暂时连接失败'); } return result(); } } });
  ui.get('scene-aid').dispatch('click', { isTrusted: true }); await tick();
  assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick();
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'a' }); rt.onTranscript('user', '帮我核对价格', true, { itemId: 'a' }); await tick();
  assert.match(ui.get('aid-voice-status').textContent, /连接失败/);
  assert.ok(descendants(ui.get('desktop-chat')).some(e => e.className === 'chat-retry' && !e.hidden));
  assert.equal(ui.realtime.active, true);
  descendants(ui.get('desktop-chat')).find(e => e.className === 'chat-retry').click(); await tick();
  assert.equal(ui.realtime.active, true);
  ui.get('realtime-toggle').click(); assert.equal(ui.realtime.active, false);
});

test('aid greeting plays once per task and never creates a business request', async () => {
  const pending = deferred(), synth = [];
  const ui = page({ autoSpeak: true, api: { synthesize: async text => { synth.push(text); return pending.promise; } } });
  ui.get('scene-aid').dispatch('click', { isTrusted: true }); await tick();
  assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick();
  assert.match(synth.join(''), /我在听/); assert.equal(ui.turns.length, 0);
  ui.realtimeOptions().onState('listening', '继续听'); await tick(); assert.equal(synth.length, 1);
  ui.get('stop').click(); pending.resolve(new Blob(['audio'])); await tick();
  assert.equal(ui.realtime.active, false);
});

test('new aid task waits for a new explicit opt-in and scene departure cancels pending voice work', async () => {
  const pending = deferred();
  const ui = page({ api: { turn: async () => pending.promise } });
  ui.get('scene-aid').dispatch('click', { isTrusted: true }); await tick();
  assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick();
  ui.get('new-task').dispatch('click', { isTrusted: true }); await tick(); assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick(); assert.equal(ui.realtime.active, true);
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'a' }); rt.onTranscript('user', '核对这件辅具', true, { itemId: 'a' }); await tick();
  ui.get('scene-travel').click(); pending.resolve({ ...result(), answer: '离开后的旧回答' }); await tick();
  assert.equal(ui.realtime.active, false); assert.equal(ui.get('realtime-toggle').textContent, '实时互动');
  const text = descendants(ui.get('desktop-chat')).map(e => e.textContent || '').join(' ');
  assert.doesNotMatch(text, /离开后的旧回答/);
});

test('spoken pause closes aid microphone without ending or submitting the shopping task', async () => {
  const ui = page(); ui.get('scene-aid').dispatch('click', { isTrusted: true }); await tick();
  assert.equal(ui.realtime.active, false);
  ui.get('realtime-toggle').click(); await tick();
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'pause' });
  rt.onTranscript('user', '停止录音', true, { itemId: 'pause' }); await tick();
  assert.equal(ui.realtime.active, false); assert.equal(ui.turns.length, 0);
  assert.match(ui.get('aid-voice-status').textContent, /暂停倾听/);
});

test('quick visual follow-up retains the complete pair and explicitly selected old frame across new uploads', async () => {
  const ui = page({ mobile: true, api: { visual: async () => ({ has_content: true, text: '左边是红盒，右边是蓝盒。' }) } });
  await uploadPhotos(ui); ui.get('quick-describe').click(); await tick();
  const firstRow = ui.get('desktop-chat').children[0];
  await uploadPhotos(ui);
  descendants(firstRow).find(e => e.textContent === '问这张图').click();
  ui.get('question').value = '左边那个呢？'; ui.get('task-form').dispatch('submit'); await tick();
  const request = ui.turns[0];
  assert.equal(request.images[0].id, 'photo-1'); assert.equal(request.focus_image_id, 'photo-1');
  assert.equal(request.conversation_context.length, 2);
  assert.match(request.conversation_context[0].text, /历史画面 photo-1/);
  assert.equal(request.conversation_context[1].text, '左边是红盒，右边是蓝盒。');
  assert.equal(request.text, '左边那个呢？'); assert.equal(request.dialogue_version, 1);
});

test('quick dialogue stays in its scene and a newly selected image cannot make the old observation current', async () => {
  const ui = page({ mobile: true, api: { visual: async () => ({ has_content: true, text: '旧画面有红盒。' }) } });
  await uploadPhotos(ui); ui.get('quick-describe').click(); await tick();
  ui.get('scene-aid').click(); ui.get('question').value = '哪种材质更轻'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[0].conversation_context.length, 0);
  ui.get('scene-look').click(); await uploadPhotos(ui);
  ui.get('question').value = '换成这个了'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(ui.turns[1].images[0].id, 'photo-2');
  assert.match(ui.turns[1].conversation_context[0].text, /历史画面 photo-1.*不代表新画面/);
  assert.equal(ui.turns[1].conversation_context[1].text, '旧画面有红盒。');
});

test('completed native exchanges reach the checked dialogue without changing native audio or the new frame', async () => {
  const ui = page(); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'native' }); rt.onSpeechEnd({ itemId: 'native' });
  assert.notEqual(rt.onTranscript('user', '聊聊天', true, { itemId: 'native' }), false);
  rt.onTranscript('assistant', '可以，你想聊什么？', true);
  rt.onTranscript('assistant', '迟到且不完整的修改', false);
  assert.equal(ui.get('realtime-answer').textContent, '可以，你想聊什么？');
  assert.equal(ui.turns.length, 0); assert.equal(ui.audios.length, 0);
  rt.onSpeechStart({ itemId: 'checked' }); rt.onSpeechEnd({ itemId: 'checked' });
  assert.equal(rt.onTranscript('user', '这是什么颜色', true, { itemId: 'checked' }), false); await tick();
  assert.equal(ui.turns[0].conversation_context[1].text, '可以，你想聊什么？');
  assert.doesNotMatch(ui.turns[0].conversation_context[0].text, new RegExp(ui.turns[0].images[0].id));
  const visible = ui.get('realtime-answer').textContent;
  rt.onTranscript('assistant', '迟到的原生音频转写', true);
  assert.equal(ui.get('realtime-answer').textContent, visible); ui.hide();
});

test('all ordinary replay controls use the frozen visible message despite a differing speech field', async () => {
  const spoken = []; const message = { id: 'message-one', text: '完整正文和必要提醒。' };
  const ui = page({ mobile: true, autoSpeak: true,
    speech: { preparePlayback() {}, speak: async (text, options) => { spoken.push(text); options.onStart(); } },
    api: { turn: async () => ({ ...result(), answer: '旧字段', speech: '隐藏建议', message }) } });
  ui.get('question').value = '问问题'; ui.get('task-form').dispatch('submit'); await tick();
  message.text = '服务对象已变化';
  descendants(ui.get('desktop-chat')).find(e => e.textContent === '重听').click(); await tick();
  ui.get('more-replay').click(); await tick(); ui.get('answer-expand').click();
  ui.get('answer-dialog-replay').click(); await tick(); ui.get('relisten').click(); await tick();
  assert.deepEqual(spoken, Array(5).fill('完整正文和必要提醒。'));
  assert.equal(ui.get('answer-dialog-text').textContent, '完整正文和必要提醒。');
});

test('quick local OCR keeps every replay local including its full-answer dialog', async () => {
  const spoken = []; let cloud = 0;
  const ui = page({ mobile: true, autoSpeak: true,
    speechSynthesis: { getVoices: () => [{ localService: true, lang: 'zh-CN' }], speak: utterance => spoken.push(utterance.text), cancel() {} },
    api: { localOCR: async () => ({ status: 'ok', text: '本机识别的原文。' }), synthesize: async () => { cloud++; return new Blob(['unexpected']); } } });
  await uploadPhotos(ui); ui.get('quick-read').click(); await tick();
  ui.get('quick-replay').click(); await tick();
  descendants(ui.get('desktop-chat')).find(e => e.textContent === '重听').click(); await tick();
  ui.get('more-replay').click(); await tick(); ui.get('quick-expand').click(); ui.get('answer-dialog-replay').click(); await tick();
  assert.equal(cloud, 0); assert.deepEqual(spoken, Array(5).fill('本机识别的原文。')); ui.hide();
});

test('a late checked look response cannot overwrite a new scene or return as remembered context', async () => {
  const pending = deferred(); let signal;
  const ui = page({ api: { turn: (_body, options) => { signal = options.signal; return pending.promise; } } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'old' }); rt.onSpeechEnd({ itemId: 'old' });
  rt.onTranscript('user', '这是什么颜色', true, { itemId: 'old' });
  ui.get('scene-travel').click(); assert.equal(signal.aborted, true);
  pending.resolve({ ...result(), answer: '迟到的旧画面答案', state: { ...result().state, dialogue: { history: [] } } }); await tick();
  ui.get('scene-look').click();
  assert.doesNotMatch(descendants(ui.get('desktop-chat')).map(e => e.textContent).join(' '), /迟到的旧画面答案/);
  assert.equal(ui.get('scene-look').attributes['aria-pressed'], 'true');
});

test('checked visual failure retries the same turn and frame without replacing a parked keyboard draft', async () => {
  const sent = [];
  const ui = page({ api: { turn: async body => { sent.push(body); if (sent.length === 1) throw new Error('网络暂时中断'); return result(); } } });
  ui.get('question').value = '尚未发送的文字';
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'check' }); rt.onSpeechEnd({ itemId: 'check' });
  rt.onTranscript('user', '这是什么颜色', true, { itemId: 'check' }); await tick();
  const retry = descendants(ui.get('desktop-chat')).find(e => e.className === 'chat-retry');
  assert.ok(retry && !retry.hidden); retry.click(); await tick();
  assert.equal(sent.length, 2); assert.deepEqual(sent[1], sent[0]);
  assert.equal(ui.get('question').value, '尚未发送的文字');
});

test('a semantic end in a checked look exchange stops realtime while preserving the final answer and speech', async () => {
  for (const autoSpeak of [false, true]) {
    const sent = [], spoken = []; const final = '这次对话已结束，需要时可以开始新对话。';
    const ui = page({ autoSpeak, speech: { preparePlayback() {}, speak: async (text, options) => { spoken.push(text); options.onStart(); } },
      api: { turn: async body => {
        sent.push(body); return { ...result(), answer: sent.length === 2 ? final : '左边是一个蓝色盒子。',
          state: { ...result().state, status: sent.length === 2 ? 'ended' : 'active' } };
      } } });
    ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
    const rt = ui.realtimeOptions();
    for (const [itemId, text] of [['look', '这是什么颜色'], ['end', '好了，这次对话结束']]) {
      rt.onSpeechStart({ itemId }); rt.onSpeechEnd({ itemId });
      assert.equal(rt.onTranscript('user', text, true, { itemId }), false); await tick();
    }
    assert.equal(sent.length, 2); assert.equal(sent[1].action, 'turn'); assert.equal(sent[1].text, '好了，这次对话结束');
    assert.equal(ui.realtime.active, false);
    assert.equal(ui.realtimeCalls.findLast(([type]) => type === 'stop')[1].keepCamera, true);
    assert.ok(descendants(ui.get('desktop-chat')).some(e => e.textContent === final));
    assert.equal(ui.get('answer').hidden, false); assert.equal(ui.get('send').disabled, true);
    assert.match(ui.get('status').textContent, /已结束/);
    assert.equal(spoken.includes(final), autoSpeak);
  }
});

test('an ordinary look turn inferred as end closes the current interaction and displays its final reply', async () => {
  const sent = [], final = '已结束当前对话。';
  const ui = page({ api: { turn: async body => { sent.push(body); return { ...result(), answer: final, state: { ...result().state, status: 'ended' } }; } } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  ui.get('question').value = '结束这次对话'; ui.get('task-form').dispatch('submit'); await tick();
  assert.equal(sent[0].action, 'turn'); assert.equal(sent[0].scene, 'look');
  assert.equal(ui.realtime.active, false); assert.equal(ui.get('send').disabled, true);
  assert.ok(descendants(ui.get('desktop-chat')).some(e => e.textContent === final));
  assert.match(ui.get('status').textContent, /已结束/);
});

test('an interrupted aid input stays in its scene until the next request accepts it', async () => {
  const pending = deferred(), sent = [];
  const ui = page({ api: { turn: async body => { sent.push(body); return sent.length === 1 ? pending.promise : result(); } } });
  ui.get('scene-aid').click(); ui.get('question').value = '我想要轻便的盲杖'; ui.get('task-form').dispatch('submit'); await tick();
  ui.get('scene-travel').click(); ui.get('question').value = '铁路进站协助'; ui.get('task-form').dispatch('submit'); await tick();
  assert.deepEqual(sent[1].unanswered_user_turns, []); assert.equal(sent[1].state, null);
  pending.resolve({ ...result(), answer: '不应提交的迟到答复' }); await tick();
  ui.get('scene-aid').click(); ui.get('question').value = '预算二百元'; ui.get('task-form').dispatch('submit'); await tick();
  assert.deepEqual(sent[2].unanswered_user_turns, [{ turn_id: sent[0].turn_id, text: '我想要轻便的盲杖' }]);
  assert.equal(sent[2].state, null); assert.deepEqual(sent[2].conversation_context, []);
  assert.doesNotMatch(descendants(ui.get('desktop-chat')).map(e => e.textContent).join(' '), /不应提交的迟到答复/);
  ui.get('question').value = '需要折叠'; ui.get('task-form').dispatch('submit'); await tick();
  assert.deepEqual(sent[3].unanswered_user_turns, []);
});

test('an interrupted continuous aid request contributes its user input to the next turn once', async () => {
  const pending = deferred(), sent = [];
  const ui = page({ api: { turn: async body => { sent.push(body); return sent.length === 1 ? pending.promise : result(); } } });
  ui.get('scene-aid').click(); ui.get('realtime-toggle').click(); await tick();
  const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'old' });
  rt.onTranscript('user', '我想买轻便盲杖', true, { itemId: 'old' }); await tick();
  rt.onSpeechStart({ itemId: 'new' }); rt.onTranscript('user', '平时走路用', true, { itemId: 'new' }); await tick();
  assert.deepEqual(sent[1].unanswered_user_turns, [{ turn_id: sent[0].turn_id, text: '我想买轻便盲杖' }]);
  pending.resolve({ ...result(), answer: '迟到内容' }); await tick();
  rt.onSpeechStart({ itemId: 'third' }); rt.onTranscript('user', '预算二百元', true, { itemId: 'third' }); await tick();
  assert.deepEqual(sent[2].unanswered_user_turns, []); ui.hide();
});

test('unfinished native replies retain only the user text while completed native replies become paired context', async () => {
  const ui = page(); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
  const rt = ui.realtimeOptions();
  rt.onSpeechStart({ itemId: 'unfinished' }); rt.onSpeechEnd({ itemId: 'unfinished' });
  rt.onTranscript('user', '先聊聊今天的计划', true, { itemId: 'unfinished' });
  rt.onTranscript('assistant', '这段回答还未完成', false);
  rt.onSpeechStart({ itemId: 'finished' }); rt.onSpeechEnd({ itemId: 'finished' });
  rt.onTranscript('user', '你好', true, { itemId: 'finished' });
  rt.onTranscript('assistant', '你好，有什么需要帮忙的？', true);
  rt.onSpeechStart({ itemId: 'checked' }); rt.onSpeechEnd({ itemId: 'checked' });
  rt.onTranscript('user', '这是什么颜色', true, { itemId: 'checked' }); await tick();
  const request = ui.turns[0];
  assert.equal(request.unanswered_user_turns.length, 1); assert.equal(request.unanswered_user_turns[0].text, '先聊聊今天的计划');
  assert.notEqual(request.unanswered_user_turns[0].turn_id, request.turn_id);
  assert.deepEqual(Object.keys(request.unanswered_user_turns[0]).sort(), ['text', 'turn_id']);
  assert.equal(request.conversation_context.length, 2); assert.equal(request.conversation_context[1].text, '你好，有什么需要帮忙的？');
  assert.doesNotMatch(JSON.stringify(request.conversation_context), /这段回答还未完成/); ui.hide();
});

test('a checked specification exchange keeps keyword-free follow-ups in the shared dialogue', async () => {
  const sent = [];
  const ui = page({ api: { turn: async body => {
    sent.push(body); const answer = sent.length === 1 ? '现有资料未确认这款型号的重量。' : '依据仍然不足，需要该型号对应的说明书。';
    return { ...result(), answer, state: { ...result().state, revision: sent.length,
      dialogue: { pending: null, history: [{ role: 'user', text: body.text }, { role: 'assistant', text: answer }] } } };
  } } });
  ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
  Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
  const rt = ui.realtimeOptions();
  const say = async (text, itemId) => {
    rt.onSpeechStart({ itemId }); rt.onSpeechEnd({ itemId });
    const claimed = rt.onTranscript('user', text, true, { itemId }); await tick(); return claimed;
  };
  assert.notEqual(await say('你好', 'native'), false); rt.onTranscript('assistant', '你好。', true);
  assert.equal(sent.length, 0); assert.equal(ui.audios.length, 0);
  assert.equal(await say('这款型号的机身重量是多少', 'checked'), false);
  assert.equal(await say('依据是什么', 'follow-up'), false);
  assert.equal(sent[1].text, '依据是什么'); assert.equal(sent[1].state.dialogue.history[1].text, '现有资料未确认这款型号的重量。');
  assert.equal(await say('为什么', 'why'), false); assert.equal(sent.length, 3);
  rt.onTranscript('assistant', '不应接回的原生答复', true);
  assert.equal(ui.get('realtime-answer').textContent, '依据仍然不足，需要该型号对应的说明书。'); ui.hide();
});

test('ending, resetting or changing scenes releases realtime dialogue ownership for the next interaction', async () => {
  for (const reset of ['end', 'new-task', 'scene']) {
    const ui = page(); ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    Object.assign(ui.get('camera-video'), { videoWidth: 640, videoHeight: 480, readyState: 4 });
    const rt = ui.realtimeOptions(); rt.onSpeechStart({ itemId: 'checked' }); rt.onSpeechEnd({ itemId: 'checked' });
    rt.onTranscript('user', '这款型号的机身重量是多少', true, { itemId: 'checked' }); await tick();
    assert.equal(ui.turns.length, 1);
    if (reset === 'end') ui.get('realtime-end').click();
    else if (reset === 'new-task') ui.get('new-task').click();
    else { ui.get('scene-travel').click(); ui.get('scene-look').click(); }
    ui.get('realtime-toggle').click(); ui.get('realtime-confirm').click(); await tick();
    rt.onSpeechStart({ itemId: 'native' }); rt.onSpeechEnd({ itemId: 'native' });
    assert.notEqual(rt.onTranscript('user', '为什么', true, { itemId: 'native' }), false, reset); await tick();
    assert.equal(ui.turns.length, 1); rt.onTranscript('assistant', '你指的是哪件事？', true);
    assert.equal(ui.get('realtime-answer').textContent, '你指的是哪件事？'); ui.hide();
  }
});
