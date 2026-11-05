const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const journey = fs.existsSync(require.resolve('../web/task-client.js').replace('task-client.js', 'journey.js')) ? require('../web/journey.js') : {};

test('journey draft merges only its target leg, preserves unknowns and caps two legs', () => {
  assert.equal(typeof journey.draftLegs, 'function');
  const legs = [{ id: 'l1', mode: 'rail', services: ['visual_assistance'], departure_at: '2026-11-06T08:00:00+08:00' }, { id: 'l2', mode: 'air', operator: 'MU', services: ['guide_dog'] }];
  const updated = journey.draftLegs(legs, { upserts: [{ id: 'l2', operator: null }], remove_ids: [] });
  assert.equal(updated[0].departure_at, legs[0].departure_at);
  assert.equal(updated[1].operator, null);
  assert.deepEqual(updated[1].services, ['guide_dog']);
  assert.throws(() => journey.draftLegs(legs, { upserts: [{ id: 'l3', mode: 'air' }] }), /两段/);
  assert.deepEqual(journey.draftLegs(legs, { upserts: [], remove_ids: ['l1'] }).map(x => x.id), ['l2']);
});

test('ambiguous draft displays missing target without inventing a change', () => {
  const legs = [{ id: 'l1', mode: 'rail' }, { id: 'l2', mode: 'air' }];
  const after = journey.draftLegs(legs, { upserts: [], missing: ['请说明修改第几段'] });
  assert.deepEqual(after.map(({ id, mode }) => ({ id, mode })), legs);
});

test('travel datetime uses explicit Beijing offset independent of browser timezone', () => {
  assert.equal(journey.toLocalTime('2026-11-06T01:30:00Z'), '2026-11-06T09:30');
  assert.equal(journey.toDeparture('2026-11-06T09:30'), '2026-11-06T09:30:00+08:00');
  assert.equal(journey.toDeparture(''), null);
  assert.throws(() => journey.toDeparture('2026-02-30T09:30'), /日期/);
});
