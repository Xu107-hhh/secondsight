const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createObserver } = require('../web/observe.js');

const settled = () => new Promise(resolve => setImmediate(resolve));

function session(describe) {
  let timer, expire, color = 30;
  const sent = [], results = [], states = [];
  const observer = createObserver({
    signature: () => new Uint8Array(12).fill(color),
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

test('mute keeps text, and five attempts end the session', async () => {
  const s = session(); s.observer.start(); await settled();
  s.observer.mute();
  for (const color of [110, 200, 40, 220, 70]) await s.sample(color, 2);
  assert.equal(s.sent.length, 5);
  assert.equal(s.results.at(-1).muted, true);
  assert.deepEqual(s.states.at(-1), ['idle', 'limit']);
});

test('time limit also expires while paused, and a server limit stops sampling', async () => {
  const paused = session(); paused.observer.start(); paused.observer.pause(); paused.expire();
  assert.deepEqual(paused.states.at(-1), ['idle', 'timeout']);
  const limited = session(() => Promise.reject(Object.assign(new Error('limited'), { status: 429 })));
  limited.observer.start(); await limited.sample(180, 3);
  assert.equal(limited.sent.length, 1);
  assert.deepEqual(limited.states.at(-1), ['idle', 'rate']);
});
