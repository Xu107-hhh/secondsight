/* An explicit display-only projection. Signed state and media are never persisted. */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./journey.js') : root.SecondSightJourney);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightSaved = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (journey) {
  'use strict';
  const STORAGE_KEY = 'secondsight_saved_results_v1';
  const text = value => typeof value === 'string' ? value : '';
  const strings = value => Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  const source = value => ({ title: text(value.title), location: text(value.location), url: /^https?:\/\//i.test(value.url || '') ? value.url : '', verified_on: text(value.verified_on), quote: text(value.quote), document_title: text(value.document_title), preparation_label: text(value.preparation_label) || text(value.prep_label), issuer: text(value.issuer), provider: text(value.provider), region: text(value.region), source_level: ['national', 'operator', 'local'].includes(value.source_level) ? value.source_level : '', legal_level: text(value.legal_level), preparation_steps: strings(value.preparation_steps) });
  const sources = values => Array.isArray(values) ? values.filter(x => x && typeof x === 'object').map(source) : [];
  const result = value => ({ answer: text(value?.answer), evidence: sources(value?.evidence), missing: strings(value?.missing), warnings: strings(value?.warnings), next_steps: strings(value?.next_steps), evaluated_at: text(value?.evaluated_at), status: text(value?.status) });
  function travelInfo(value) {
    if (!value || !['rail', 'air', 'metro', 'bus', 'taxi', 'coach', 'ferry', 'walk'].includes(value.mode) || !['visual_assistance', 'guide_dog', 'transfer', 'cabin_aids'].includes(value.service)
      || ![null, 'CR', 'MU', 'FM', 'CA', 'OTHER'].includes(value.operator)) return null;
    return { mode: value.mode, service: value.service, operator: value.operator };
  }
  function conditions(value = {}) {
    return { domain: ['travel', 'aid', 'general'].includes(value.domain) ? value.domain : 'general', goal: text(value.goal),
      travel_info: travelInfo(value.travel_info),
      legs: (Array.isArray(value.legs) ? value.legs : []).slice(0, 2).map(journey.legInput),
      facts: (Array.isArray(value.facts) ? value.facts : []).filter(item => item && item.origin === 'user' && ['string', 'number', 'boolean'].includes(typeof item.value)).map(item => ({ key: text(item.key), value: String(item.value), unit: text(item.unit), subject: text(item.subject), origin: 'user' })) };
  }
  function clean(value) {
    if (!value || value.schema !== 1 || !text(value.id) || !text(value.saved_at)) return null;
    return { schema: 1, id: value.id, saved_at: value.saved_at, title: text(value.title), confirmed_inputs: conditions(value.confirmed_inputs),
      legs: (Array.isArray(value.legs) ? value.legs : []).slice(0, 2).map(leg => ({ ...journey.legInput(leg), result: result(leg.result) })), result: result(value.result),
      sources: sources(value.sources), missing: strings(value.missing), warnings: strings(value.warnings) };
  }
  function project(response, { id, now = new Date().toISOString() } = {}) {
    const state = response.state || {};
    const generalTravel = Boolean(response.travel_info) || (state.domain === 'travel' && !response.journey_view?.legs?.length);
    const legs = generalTravel ? [] : response.journey_view?.legs || [];
    return clean({ schema: 1, id: id || `saved-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, saved_at: now,
      title: state.goal || (legs.length ? `${legs.length} 段出行准备` : '核对结果'),
      confirmed_inputs: { domain: state.domain, goal: state.goal, legs, facts: generalTravel ? [] : state.facts, travel_info: response.travel_info },
      legs, result: response, sources: [...(response.evidence || []), ...legs.flatMap(leg => leg.result?.evidence || [])],
      missing: response.missing, warnings: response.warnings });
  }
  function createStore(storage) {
    let items = []; let message = '';
    try { if (!storage) throw new Error('Storage unavailable'); const data = JSON.parse(storage.getItem(STORAGE_KEY) || '[]'); if (!Array.isArray(data)) throw new Error('Invalid saved results'); items = data.map(clean).filter(Boolean); }
    catch (_) { message = '无法读取本地保存的结果。当前结果仍可导出文本。'; }
    function write(next, action) {
      try { if (!storage) throw new Error('Storage unavailable'); storage.setItem(STORAGE_KEY, JSON.stringify(next)); items = next; message = ''; return true; }
      catch (_) { message = `无法${action}本地结果，请检查浏览器存储空间或权限。当前结果仍可导出文本。`; return false; }
    }
    return { list: () => items.map(clean), get: id => clean(items.find(item => item.id === id)), error: () => message,
      save(value) { const item = clean(value); return item ? write([item, ...items.filter(old => old.id !== item.id)], '保存') : false; },
      remove: id => write(items.filter(item => item.id !== id), '删除') };
  }
  function recheckInputs(value) { return conditions(value.confirmed_inputs); }
  function formatTime(value) {
    const local = journey.toLocalTime(value);
    return local ? `${local.replace('T', ' ')}（北京时间）` : '未提供';
  }
  function toText(value) {
    const item = clean(value); if (!item) return '';
    const lines = [item.title, `保存时间：${item.saved_at}`, '这是历史快照，不代表当前规定；出发前请重新核对。', '', '已确认条件'];
    for (const fact of item.confirmed_inputs.facts) lines.push(`${fact.subject} · ${fact.key}：${fact.value} ${fact.unit}`.trim());
    for (const [index, leg] of item.legs.entries()) {
      lines.push('', journey.describeLeg(leg, index), leg.result.answer, `规则核对时间：${leg.result.evaluated_at || '未提供'}`);
      for (const [key, label] of [['missing', '待确认'], ['next_steps', '下一步'], ['warnings', '提醒']]) for (const entry of leg.result[key]) lines.push(`${label}：${entry}`);
    }
    if (!item.legs.length) lines.push(item.result.answer, ...item.result.next_steps.map(x => `下一步：${x}`));
    lines.push('', ...item.missing.map(x => `待确认：${x}`), ...item.warnings.map(x => `提醒：${x}`), '', '来源');
    for (const entry of item.sources) lines.push(entry.document_title || entry.title, `应用主题：${entry.title}`, `发布／制定机构：${entry.issuer || entry.provider || '未提供'}`, `适用范围：${entry.region || '未标明，请查看原文'}`, ...entry.preparation_steps.map(step => `${entry.preparation_label || '准备建议（非原文条款）'}：${step}`), `位置：${entry.location || '未提供'}`, `来源核验日期：${entry.verified_on || '未提供'}`, entry.quote, entry.url, '');
    return lines.join('\n');
  }
  return { STORAGE_KEY, project, createStore, recheckInputs, toText, formatTime };
});
