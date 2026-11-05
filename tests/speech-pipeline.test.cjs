const { test } = require('node:test');
const assert = require('node:assert/strict');
const { splitSpeechForPlayback, createSpeechQueue } = require('../web/task-client.js');

test('playback starts with a short natural chunk and preserves the full answer and emoji', () => {
  for (const text of ['先联系车站确认接应地点。' + '请准备好购票证件。'.repeat(65), '字'.repeat(69) + '😀' + '字'.repeat(650), '', '短回答。']) {
    const parts = splitSpeechForPlayback(text);
    assert.equal(parts.join(''), text);
    assert.ok(parts.length === 0 || parts[0].length <= 70);
    assert.ok(parts.every(part => part.length > 0 && part.length <= 300));
    assert.ok(parts.every(part => !/[\uD800-\uDBFF]$/.test(part) && !/^[\uDC00-\uDFFF]/.test(part)));
  }
  assert.deepEqual(splitSpeechForPlayback('第一句。' + '后'.repeat(80)), ['第一句。', '后'.repeat(80)]);
});

test('next audio can be prepared during playback, reused once, and replayed from cache', async () => {
  const controller = new AbortController(); const cache = new Map(); const requested = [];
  let resolveNext;
  const next = new Promise(resolve => { resolveNext = resolve; });
  const queue = createSpeechQueue({ parts: ['第一段。', '第二段。', '第三段。'], signal: controller.signal, cache,
    synthesize: async text => { requested.push(text); return text === '第二段。' ? next : new Blob([text]); } });
  const first = await queue.get(0); queue.prefetch(1);
  await Promise.resolve();
  assert.deepEqual(requested, ['第一段。', '第二段。']);
  const pending = queue.get(1); assert.equal(requested.length, 2);
  resolveNext(new Blob(['second'])); assert.equal((await pending).size, 6);
  assert.equal(await queue.get(0), first);
  const replay = createSpeechQueue({ parts: ['第一段。'], signal: controller.signal, cache,
    synthesize: () => { throw new Error('Replay should use cached audio'); } });
  assert.equal(await replay.get(0), first);
});

test('cancelled prefetch cannot save late audio or begin another request', async () => {
  const controller = new AbortController(); const cache = new Map(); let calls = 0; let resolve;
  const queue = createSpeechQueue({ parts: ['first', 'next'], signal: controller.signal, cache,
    synthesize: () => { calls++; return new Promise(done => { resolve = done; }); } });
  const pending = queue.get(0); await Promise.resolve(); controller.abort(); resolve(new Blob(['late']));
  await assert.rejects(pending, { name: 'AbortError' });
  queue.prefetch(1); await Promise.resolve();
  assert.equal(calls, 1); assert.equal(cache.size, 0);
});

test('a failed prefetched chunk remains observable without silently skipping its words', async () => {
  const queue = createSpeechQueue({ parts: ['failed'], signal: new AbortController().signal,
    synthesize: async () => { throw new Error('unavailable'); } });
  queue.prefetch(0); await Promise.resolve();
  await assert.rejects(queue.get(0), /unavailable/);
});
