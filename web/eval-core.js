(function (root) {
  'use strict';
  function record(scene, variant, turns, status = 'finished') {
    return {case_id: scene.id, title: scene.title, group: scene.group, variant,
      run_at: new Date().toISOString(), status, turns,
      elapsed_ms: turns.reduce((n, t) => n + (t.elapsed_ms || 0), 0),
      model_calls: turns.reduce((n, t) => n + (t.llm_calls || 0), 0),
      verdict: 'pending', critical_error: null, notes: '',
      user_operations: null, repeated_inputs: null, evidence_supported: null,
      source_ids: [...new Set(turns.flatMap(t => (t.evidence || []).map(e => e.source_id)))],
      criteria: [...scene.criteria], limitation: '团队代理测试；未代表真实视障用户验证'};
  }
  function summary(rows) {
    return {runs: rows.length, judged: rows.filter(r => r.status === 'finished' && r.verdict !== 'pending').length,
      passed: rows.filter(r => r.status === 'finished' && r.verdict === 'pass' && r.critical_error === false).length,
      critical_errors: rows.filter(r => r.critical_error === true).length};
  }
  function markdown(rows) {
    const safe = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
    let result = '# 看见 v2 对照记录\n\n团队代理测试；人工判定与真机读屏验收分别记录，不能推导真实用户成功率。\n';
    result += '\n|案例|版本|运行|人工判定|严重错误|耗时ms|模型调用|\n|---|---|---|---|---|---|---|\n';
    for (const r of rows) result += `|${safe(r.case_id)}|${safe(r.variant)}|${r.status}|${r.verdict}|${r.critical_error ?? '待核实'}|${r.elapsed_ms}|${r.model_calls}|\n`;
    for (const r of rows) {
      result += `\n## ${r.case_id} ${safe(r.title)} / ${r.variant}\n\n时间：${r.run_at}\n\n`;
      result += r.turns.map((t, i) => `第${i + 1}轮（${t.model || '未知模型'}）：\n\n${t.answer || t.error || ''}\n\n依据：${JSON.stringify(t.evidence || [])}`).join('\n\n');
      result += `\n\n判定说明：${r.notes || '待人工核实'}\n`;
    }
    return result;
  }
  const api = {record, summary, markdown};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Evaluation = api;
})(typeof globalThis === 'undefined' ? this : globalThis);
