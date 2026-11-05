const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const saved = fs.existsSync(require.resolve('../web/task-client.js').replace('task-client.js', 'saved-results.js')) ? require('../web/saved-results.js') : {};
const sample = () => ({ state: { id: 'signed-task', signature: 'SECRET', domain: 'travel', goal: '北京到上海', history: ['private chat'], images: ['data:image/jpeg;base64,PRIVATE'], journey: { legs: [{ id: 'l1', mode: 'rail', operator: 'CR', services: ['visual_assistance'], scope: 'mainland_domestic', departure_at: '2026-11-06T09:30:00+08:00', hidden: { signature: 'SECRET' } }] } }, answer: '请确认办理渠道', speech: 'voice', audio: 'data:audio/wav;base64,PRIVATE', evidence: [{ title: '铁路来源', location: '服务须知', url: 'https://example.com/rule', verified_on: '2026-11-05', state: { secret: 'SECRET' } }], missing: ['到站信息'], warnings: ['时效提醒'], next_steps: ['联系车站'], journey_view: { legs: [{ id: 'l1', mode: 'rail', operator: 'CR', services: ['visual_assistance'], scope: 'mainland_domestic', departure_at: '2026-11-06T09:30:00+08:00', result: { answer: '请确认办理渠道', evidence: [], missing: [], warnings: [], next_steps: [], evaluated_at: '2026-11-05T10:00:00+08:00', status: 'has_guidance', hidden: { audio: 'PRIVATE' } } }] } });
const memory = () => { const data = new Map(); return { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), data }; };

test('saved projection excludes state signatures, chat and media recursively', () => {
  assert.equal(typeof saved.project, 'function');
  const snapshot = saved.project(sample(), { id: 's1', now: '2026-11-05T02:00:00Z' });
  const json = JSON.stringify(snapshot);
  assert.doesNotMatch(json, /SECRET|PRIVATE|signature|history|audio|images|signed-task|speech/);
  assert.equal(snapshot.schema, 1); assert.equal(snapshot.id, 's1');
  assert.equal(snapshot.confirmed_inputs.legs[0].mode, 'rail');
  assert.equal(snapshot.legs[0].result.evaluated_at, '2026-11-05T10:00:00+08:00');
  assert.equal(snapshot.sources[0].verified_on, '2026-11-05');
});

test('explicit save survives refresh, supports reading and removes one result only', () => {
  const storage = memory(); const store = saved.createStore(storage);
  assert.equal(storage.data.size, 0);
  store.save(saved.project(sample(), { id: 'first' })); store.save(saved.project(sample(), { id: 'second' }));
  const refreshed = saved.createStore(storage);
  assert.deepEqual(refreshed.list().map(x => x.id), ['second', 'first']);
  assert.equal(refreshed.get('first').title, '北京到上海');
  refreshed.remove('first');
  assert.deepEqual(saved.createStore(storage).list().map(x => x.id), ['second']);
});

test('storage errors are visible and leave current projection exportable as readable UTF-8 text', () => {
  const store = saved.createStore({ getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } });
  assert.match(store.error(), /读取/);
  const snapshot = saved.project(sample());
  assert.equal(store.save(snapshot), false); assert.match(store.error(), /保存/);
  const text = saved.toText(snapshot);
  assert.match(text, /北京到上海/); assert.match(text, /北京时间|UTC\+08/); assert.match(text, /2026-11-05/);
  assert.match(text, /历史快照/); assert.match(text, /https:\/\/example.com\/rule/);
  assert.doesNotMatch(text, /SECRET|PRIVATE/);
});

test('loading local data sanitizes unknown nested fields and rejects a different schema', () => {
  const storage = memory(); const safe = saved.project(sample(), { id: 'one' });
  safe.state = { signature: 'SECRET' }; safe.confirmed_inputs.legs[0].audio = 'PRIVATE';
  storage.setItem(saved.STORAGE_KEY, JSON.stringify([safe, { schema: 2, id: 'future' }]));
  const results = saved.createStore(storage).list();
  assert.equal(results.length, 1); assert.doesNotMatch(JSON.stringify(results), /SECRET|PRIVATE/);
});

test('recheck copies confirmed conditions, never the old task or policy results', () => {
  const conditions = saved.recheckInputs(saved.project(sample()));
  assert.equal(conditions.legs.length, 1);
  assert.doesNotMatch(JSON.stringify(conditions), /signature|answer|evidence|signed-task|has_guidance/);
});

test('saved confirmed facts retain measurement units for a later recheck', () => {
  const response = sample(); response.state.facts = [{ key: 'weight', value: 12, unit: 'kg', subject: 'user', origin: 'user' }, { key: 'capacity', value: 100, unit: 'kg', origin: 'image' }];
  const snapshot = saved.project(response);
  assert.equal(snapshot.confirmed_inputs.facts.length, 1);
  assert.equal(saved.recheckInputs(snapshot).facts[0].unit, 'kg');
  assert.match(saved.toText(snapshot), /12 kg/);
});

test('saved result times are readable in Beijing time, including UTC date rollover', () => {
  assert.equal(typeof saved.formatTime, 'function');
  assert.equal(saved.formatTime('2026-11-05T18:30:00Z'), '2026-11-06 02:30（北京时间）');
  assert.equal(saved.formatTime('2026-11-05T18:30:00+08:00'), '2026-11-05 18:30（北京时间）');
  assert.equal(saved.formatTime(''), '未提供');
});
