/* Shared, literal source rendering for current answers, saved results and the travel catalogue. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightSources = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const levels = { national: '全国性依据', operator: '运营方规则', local: '地方规定' };
  const text = value => typeof value === 'string' ? value : '';
  function createCard(doc, source, { heading = 3, className = '' } = {}) {
    const node = (tag, value, className) => { const el = doc.createElement(tag); if (value) el.textContent = value; if (className) el.className = className; return el; };
    const card = node('article', '', `source-card ${className}`.trim());
    if (source.source_id) card.setAttribute('data-source-id', source.source_id);
    const title = text(source.document_title) || text(source.title) || '来源名称未提供';
    card.append(node(`h${heading}`, title, 'source-title'));
    if (source.document_title && source.title && source.document_title !== source.title) card.append(node('p', `本条用于：${source.title}`, 'source-topic'));
    const level = levels[source.source_level];
    if (level) card.append(node('p', [level, text(source.legal_level)].filter(Boolean).join(' · '), 'source-level'));
    const meta = node('dl', '', 'source-meta');
    for (const [label, value] of [
      ['发布／制定机构', text(source.issuer) || text(source.provider) || '未提供，请查看原文'],
      ['适用范围', text(source.region) || '未标明，请查看原文适用范围'],
      ['来源核验日期', text(source.verified_on) || '未提供'],
    ]) { meta.append(node('dt', label), node('dd', value)); }
    card.append(meta);
    try {
      const url = new URL(source.url);
      if (['https:', 'http:'].includes(url.protocol)) {
        const link = node('a', level ? '打开官方原文（新窗口）' : '打开来源原文（新窗口）', 'source-link');
        link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', `${link.textContent}：${title}`); card.append(link);
      }
    } catch (_) { /* Never turn an absent or unsafe URL into a link. */ }
    const steps = Array.isArray(source.preparation_steps) ? source.preparation_steps.filter(step => typeof step === 'string' && step.trim()) : [];
    if (source.quote || source.location || steps.length) {
      const details = node('details', '', 'source-excerpt');
      details.append(node('summary', '查看对应事项与依据摘要'));
      if (source.location) details.append(node('p', `对应条款：${source.location}`, 'source-location'));
      if (steps.length) {
        details.append(node('p', text(source.preparation_label) || text(source.prep_label) || '根据该来源整理的准备建议（非原文条款）', 'source-steps-label'));
        const list = node('ul', '', 'source-steps');
        for (const step of steps) list.append(node('li', step));
        details.append(list);
      }
      if (source.quote) details.append(node('p', text(source.quote), 'source-excerpt-body'));
      card.append(details);
    }
    return card;
  }
  function createCatalog({ container, status, modes, load }) {
    const doc = container.ownerDocument;
    const node = (tag, value, className) => { const el = doc.createElement(tag); if (value) el.textContent = value; if (className) el.className = className; return el; };
    let selection = null, data = null, controller = null, generation = 0;
    const filters = node('div', '', 'source-mode-filters'); filters.setAttribute('role', 'group'); filters.setAttribute('aria-label', '选择来源的出行方式');
    const controls = {};
    const heading = node('h3', '请选择出行方式', 'source-mode-title'); heading.id = 'travel-source-mode-title'; heading.tabIndex = -1;
    const scope = node('p', '', 'source-scope-note');
    const list = node('div', '', 'source-grid'); list.id = 'travel-source-list';
    const retry = node('button', '重新加载来源', 'outline-button'); retry.type = 'button'; retry.id = 'travel-sources-retry'; retry.hidden = true;
    function draw() {
      for (const [mode, button] of Object.entries(controls)) button.setAttribute('aria-pressed', String(mode === selection));
      heading.textContent = selection ? `${modes[selection]}：依据与来源` : '请选择出行方式';
      const entry = data?.modes.find(item => item.mode === selection);
      scope.textContent = entry?.scope_note || (selection ? '各来源有不同适用范围，请逐条查看；具体办理安排仍需向当地或实际运营方确认。' : '不需要先提问或买票，即可查看收录的官方依据。');
      list.replaceChildren();
      if (!entry) return;
      for (const source of entry.sources || []) list.append(createCard(doc, source, { heading: 4 }));
      if (!entry.sources?.length) list.append(node('p', '当前没有收录这一方式的具体规则，请向当地主管部门或实际运营方确认。', 'help-text'));
    }
    for (const [mode, label] of Object.entries(modes)) {
      const button = node('button', label, 'outline-button'); button.id = `travel-source-mode-${mode}`; button.type = 'button';
      button.addEventListener('click', () => { selection = mode; draw(); heading.focus(); });
      controls[mode] = button; filters.append(button);
    }
    container.append(filters, heading, scope, retry, list);
    async function refresh() {
      controller?.abort(); const current = ++generation; controller = new AbortController();
      retry.hidden = true; container.setAttribute('aria-busy', 'true'); status.textContent = '正在加载官方来源目录。';
      try {
        const response = await load({ signal: controller.signal });
        if (current !== generation) return;
        data = response; draw(); status.textContent = '来源目录已加载。可选择出行方式查看，核验日期不代表生效日期。';
      } catch (error) {
        if (current !== generation || error.name === 'AbortError') return;
        retry.hidden = false; status.textContent = '来源目录暂时无法加载，请重新加载；已有回答和来源仍保留。';
      } finally {
        if (current === generation) { controller = null; container.setAttribute('aria-busy', 'false'); }
      }
    }
    retry.addEventListener('click', refresh);
    return {
      open(mode) { selection = Object.hasOwn(modes, mode) ? mode : null; draw(); if (!data) refresh(); else status.textContent = '来源目录已加载。核验日期不代表生效日期。'; },
      close() { generation++; controller?.abort(); controller = null; container.setAttribute('aria-busy', 'false'); },
    };
  }
  return { createCard, createCatalog };
});
