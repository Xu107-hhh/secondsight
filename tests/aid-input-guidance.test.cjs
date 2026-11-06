const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTaskClient } = require('../web/task-client.js');

test('input guidance is a successful spoken reply and keeps the shopping state for continuation', async () => {
  const state = { id: 'shopping', revision: 2, status: 'active', domain: 'aid' };
  const answer = '这句话似乎和选购无关。你想继续了解这根盲杖的哪一点？';
  const bodies = [];
  const client = createTaskClient({ turn: async body => {
    bodies.push(structuredClone(body));
    return { state, answer, speech: answer, evidence: [], missing: [], next_steps: [], changes: [], warnings: [],
      meta: { input_kind: 'off_topic', llm_calls: 1 } };
  } });
  await client.submit({ scene: 'aid', text: '中午吃什么' });
  const snapshot = client.snapshot();
  assert.equal(snapshot.error, '');
  assert.equal(snapshot.result.speech, answer);
  assert.deepEqual(snapshot.state, state);
  const calls = bodies.length;
  await client.retry();
  assert.equal(bodies.length, calls);
  await client.submit({ scene: 'aid', text: '刚才那根能折叠吗' });
  assert.deepEqual(bodies[1].state, state);
});
