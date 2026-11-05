const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Evaluation = require('../web/eval-core.js');
const cases = JSON.parse(fs.readFileSync(require.resolve('../web/evaluation-cases.json'), 'utf8'));

test('evaluation cases preserve the approved 8/8/4 distribution', () => {
  assert.equal(cases.length, 20);
  assert.equal(new Set(cases.map(c => c.id)).size, 20);
  for (const [group, count] of [['aid', 8], ['travel', 8], ['cross', 4]]) {
    assert.equal(cases.filter(c => c.group === group).length, count);
  }
  for (const c of cases) {
    assert.ok(c.turns.length && c.criteria.length);
    assert.equal(c.judgement, undefined);
  }
});

test('live results start unjudged and cannot imply AI accuracy', () => {
  const row = Evaluation.record(cases[0], 'v2', [{answer: '结果', elapsed_ms: 100, model: 'test', llm_calls: 1}]);
  assert.equal(row.verdict, 'pending');
  assert.equal(row.critical_error, null);
  assert.equal(row.model_calls, 1);
  assert.equal(Evaluation.summary([row]).judged, 0);
});

test('failed or skipped runs are not scored as completed tasks', () => {
  const skipped = Evaluation.record(cases[0], 'v2', [], 'needs_assets');
  const failed = Evaluation.record(cases[1], 'v2', [], 'error');
  assert.equal(Evaluation.summary([skipped, failed]).judged, 0);
  assert.equal(Evaluation.summary([skipped, failed]).passed, 0);
});

test('critical errors prevent a release-pass summary despite manual pass', () => {
  const row = Evaluation.record(cases[0], 'v2', []);
  row.verdict = 'pass'; row.critical_error = true;
  assert.equal(Evaluation.summary([row]).critical_errors, 1);
  assert.equal(Evaluation.summary([row]).passed, 0);
});

test('markdown export retains pending human verification and complete raw answer', () => {
  const row = Evaluation.record(cases[0], 'general', [{answer: '未确认|待补充\n依据', elapsed_ms: 70}]);
  const md = Evaluation.markdown([row]);
  assert.match(md, /pending/);
  assert.match(md, /代理测试/);
  assert.match(md, /未确认/);
});
