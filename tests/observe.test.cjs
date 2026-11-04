const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createObserver } = require('../web/observe.js');

const settled = () => new Promise(resolve => setImmediate(resolve));

function session(describe, first = 30) {
  let timer, expire, color = first;
  const sent = [], results = [], states = [];
  const observer = createObserver({
    signature: () => typeof color === 'number' ? new Uint8Array(12).fill(color) : color,
    capture: () => ({ color }),
    describe: (image, signal) => {
      sent.push(image.color);
      return describe?.(image, signal) ?? Promise.resolve({ text: '一个盒子。', has_content: true });
    },
    onResult: result => results.push(result), onState: (...args) => states.push(args),
    clock: {
      setInterval(fn, ms) { assert.equal(ms, 500); timer = fn; }, clearInterval() { timer = null; },
      setTimeout(fn, ms) { assert.equal(ms, 60000); expire = fn; }, clearTimeout() { expire = null; },
    },
  });
  return { observer, sent, results, states, expire: () => expire?.(), async sample(value, times = 1) {
    color = value;
    for (let i = 0; i < times; i++) { timer?.(); await settled(); }
  } };
}

test('static video and unstable movement do not upload; two stable samples upload one new frame', async () => {
  const s = session(); s.observer.start(); await settled();
  await s.sample(32, 30);
  await s.sample(200); await s.sample(99); await s.sample(200);
  assert.deepEqual(s.sent, [30]);
  await s.sample(203);
  assert.deepEqual(s.sent, [30, 203]);
  assert.equal(s.results[1].duplicate, true);
});

test('only one request is in flight, pause aborts it, and a late answer cannot speak', async () => {
  let first, firstSignal;
  const s = session((image, signal) => image.color === 30 ? new Promise(resolve => { first = resolve; firstSignal = signal; }) : Promise.resolve({ text: '一支笔', has_content: true }));
  s.observer.start(); await s.sample(170, 4);
  assert.deepEqual(s.sent, [30]);
  s.observer.pause(); assert.equal(firstSignal.aborted, true);
  first({ text: '迟到的描述', has_content: true }); await settled();
  assert.equal(s.results.length, 0);
  s.observer.resume(); await settled();
  assert.deepEqual(s.sent, [30, 170]);
  assert.equal(s.results[0].result.text, '一支笔');
});

test('a description of a scene that has already changed is discarded', async () => {
  let resolveFirst;
  const s = session(image => image.color === 30 ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve({ text: '一本书', has_content: true }));
  s.observer.start();
  await s.sample(190);
  resolveFirst({ text: '旧画面的杯子', has_content: true }); await settled();
  assert.deepEqual(s.results, []);
  await s.sample(80);
  assert.deepEqual(s.sent, [30]);
  await s.sample(81);
  assert.deepEqual(s.sent, [30, 81]);
  assert.equal(s.results[0].result.text, '一本书');
});

test('a returned description expires for queued speech when the scene changes or observation stops', async () => {
  const s = session();
  s.observer.start(); await settled();
  const result = s.results[0];
  assert.equal(typeof result.stillCurrent, 'function');
  assert.equal(result.stillCurrent(), true);
  await s.sample(190);
  assert.equal(result.stillCurrent(), false);
  await s.sample(30);
  assert.equal(result.stillCurrent(), true);
  s.observer.stop();
  assert.equal(result.stillCurrent(), false);
});

test('a modest camera shift and exposure change do not report a new subject', async () => {
  const stripes = (axis, offset = 0, light = 0) => Uint8Array.from({ length: 24 * 24 * 3 }, (_, channel) => {
    const pixel = Math.floor(channel / 3);
    const position = axis === 'x' ? pixel % 24 : Math.floor(pixel / 24);
    return ((position + offset) % 2 ? 70 : 190) + light;
  });
  const first = stripes('x');
  const s = session(undefined, first);
  s.observer.start(); await settled();
  await s.sample(stripes('x', 1, 18), 30);
  assert.equal(s.sent.length, 1);
  await s.sample(stripes('y'), 2);
  assert.equal(s.sent.length, 2);
});

test('returning to an earlier subject can describe it again after a different scene', async () => {
  const s = session(image => Promise.resolve({ text: image.color < 100 ? '一个杯子。' : '一本书。', has_content: true }));
  s.observer.start(); await settled();
  await s.sample(190, 2);
  await s.sample(30, 2);
  assert.deepEqual(s.results.map(result => result.duplicate), [false, false, false]);
});

test('explicit stop discards an outstanding result and prevents another upload', async () => {
  let complete;
  let signal;
  const s = session((_image, requestSignal) => new Promise(resolve => { complete = resolve; signal = requestSignal; }));
  s.observer.start();
  s.observer.stop();
  assert.equal(signal.aborted, true);
  complete({ text: '停止后迟到', has_content: true }); await settled();
  await s.sample(190, 5);
  assert.deepEqual(s.sent, [30]);
  assert.deepEqual(s.results, []);
});

test('mute keeps text, and five attempts end the session', async () => {
  const s = session(image => Promise.resolve({ text: `物品 ${image.color}`, has_content: true }));
  s.observer.start(); await settled();
  s.observer.mute();
  for (const color of [110, 200, 40, 220]) await s.sample(color, 2);
  assert.equal(s.sent.length, 5);
  assert.equal(s.results.at(-1).muted, true);
  assert.equal(s.results.at(-1).stillCurrent(), true);
  assert.deepEqual(s.states.at(-1), ['idle', 'limit']);
  await s.sample(70, 3);
  assert.equal(s.sent.length, 5);
});

test('time limit also expires while paused, and a server limit stops sampling', async () => {
  const paused = session(); paused.observer.start(); paused.observer.pause(); paused.expire();
  assert.deepEqual(paused.states.at(-1), ['idle', 'timeout']);
  const limited = session(() => Promise.reject(Object.assign(new Error('limited'), { status: 429 })));
  limited.observer.start(); await limited.sample(180, 3);
  assert.equal(limited.sent.length, 1);
  assert.deepEqual(limited.states.at(-1), ['idle', 'rate']);
});
