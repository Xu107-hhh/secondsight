/* Confirmed journey inputs and their editable, task-bound draft. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightJourney = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const modes = { rail: '铁路', air: '航空' };
  const operators = { CR: '中国铁路', MU: '中国东方航空', FM: '上海航空', CA: '中国国际航空', OTHER: '其他运营方' };
  const services = { visual_assistance: '视障协助 / 引导服务', guide_dog: '携带导盲犬' };
  function legInput(value = {}) {
    return {
      id: typeof value.id === 'string' ? value.id : '',
      mode: modes[value.mode] ? value.mode : null,
      operator: operators[value.operator] ? value.operator : null,
      marketing_carrier: ['MU', 'FM', 'CA', 'OTHER'].includes(value.marketing_carrier) ? value.marketing_carrier : null,
      services: Array.isArray(value.services) ? [...new Set(value.services.filter(x => services[x]))] : [],
      scope: ['mainland_domestic', 'other'].includes(value.scope) ? value.scope : null,
      departure_at: typeof value.departure_at === 'string' ? value.departure_at : null,
      origin: typeof value.origin === 'string' ? value.origin : '',
      destination: typeof value.destination === 'string' ? value.destination : '',
    };
  }
  function draftLegs(current = [], draft = {}) {
    const legs = current.filter(leg => !(draft.remove_ids || []).includes(leg.id)).map(legInput);
    for (const patch of draft.upserts || []) {
      const index = legs.findIndex(leg => leg.id === patch.id);
      if (index < 0) legs.push(legInput(patch));
      else legs[index] = legInput({ ...legs[index], ...patch });
    }
    if (legs.length > 2) throw new Error('最多支持两段行程，请先移除一段。');
    return legs;
  }
  function toLocalTime(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 16) : '';
  }
  function toDeparture(value) {
    if (!value) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('请填写有效的出发日期和时间。');
    const iso = `${value}:00+08:00`;
    if (toLocalTime(iso) !== value) throw new Error('请填写有效的出发日期和时间。');
    return iso;
  }
  function describeLeg(leg, index = 0) {
    const labels = [`第 ${index + 1} 段 · ${modes[leg.mode] || '交通方式待确认'}`];
    if (leg.origin || leg.destination) labels.push(`${leg.origin || '出发地待确认'} → ${leg.destination || '目的地待确认'}`);
    labels.push(`实际运营方：${operators[leg.operator] || '待确认'}`);
    if (leg.mode === 'air') labels.push(`航班号所属航司：${operators[leg.marketing_carrier] || '待确认'}`);
    labels.push(`服务：${(leg.services || []).map(x => services[x]).filter(Boolean).join('；') || '待确认'}`);
    labels.push(`范围：${leg.scope === 'mainland_domestic' ? '中国大陆境内' : leg.scope === 'other' ? '其他地区 / 国际及港澳台' : '待确认'}`);
    labels.push(`出发：${toLocalTime(leg.departure_at).replace('T', ' ') || '待确认'}（北京时间 UTC+08:00）`);
    return labels.join('\n');
  }
  function createUI({ draftContainer, resultContainer, onConfirm, onCancel, onReplay, onEdit, onStatus }) {
    const doc = draftContainer.ownerDocument;
    let shownDraft = null; let shownResult = null; let fields = []; let current = []; let removed = [];
    const node = (tag, text, className) => { const e = doc.createElement(tag); if (text != null) e.textContent = text; if (className) e.className = className; return e; };
    const button = (label, action) => { const e = node('button', label, 'outline-button'); e.type = 'button'; e.addEventListener('click', action); return e; };
    function list(parent, title, values) {
      if (!values?.length) return;
      parent.append(node('h4', title)); const ul = node('ul');
      for (const text of values) ul.append(node('li', String(text)));
      parent.append(ul);
    }
    function read() {
      return fields.map(({ leg, controls }) => ({ ...leg, mode: controls.mode.value || null, operator: controls.operator.value || null,
        marketing_carrier: controls.marketing_carrier.value || null, scope: controls.scope.value || null,
        departure_at: toDeparture(controls.departure_at.value), origin: controls.origin.value.trim(), destination: controls.destination.value.trim(),
        services: Object.keys(services).filter(key => controls[key].checked) }));
    }
    function editForm(legs) {
      const formDraft = shownDraft;
      fields = []; draftContainer.replaceChildren();
      const title = node('h2', '按出发时间核对'); title.id = 'journey-draft-title';
      draftContainer.append(title, node('p', shownDraft.summary || '只补充影响申请时限的信息，再确认查询。', 'help-text'), node('p', '“明天”“还有几小时”等时间已换算为下方绝对日期，请核对。确认仅用于查询规定，不代表已预约或已获批准。', 'help-text'));
      list(draftContainer, '还需要确认', shownDraft.missing);
      const form = node('form'); form.id = 'journey-confirm-form';
      for (const [index, leg] of legs.entries()) {
        const group = node('fieldset'); group.append(node('legend', `第 ${index + 1} 段行程`));
        const controls = {}; const wrappers = {}; const grid = node('div', null, 'journey-fields');
        const extra = node('details', null, 'journey-extra'); extra.append(node('summary', '地点及其他行程条件（选填或修改）'));
        const extraGrid = node('div', null, 'journey-fields'); extra.append(extraGrid);
        function field(key, label, options) {
          const wrap = node('label', null, 'journey-field'); const control = node(options ? 'select' : 'input');
          control.id = `journey-${index + 1}-${key}`; control.setAttribute('aria-label', `第 ${index + 1} 段${label}`);
          wrap.htmlFor = control.id; wrap.append(node('span', label));
          if (options) for (const [value, text] of Object.entries(options)) { const option = node('option', text); option.value = value; control.append(option); }
          else { control.type = key === 'departure_at' ? 'datetime-local' : 'text'; if (key !== 'departure_at') control.maxLength = 100; }
          control.value = key === 'departure_at' ? toLocalTime(leg[key]) : leg[key] || '';
          controls[key] = control; wrappers[key] = wrap; wrap.append(control); grid.append(wrap); return control;
        }
        const mode = field('mode', '交通方式', { '': '请选择', ...modes });
        field('operator', '实际运营方', { '': '待确认', ...(leg.mode === 'rail' ? { CR: operators.CR, OTHER: operators.OTHER } : { MU: operators.MU, FM: operators.FM, CA: operators.CA, OTHER: operators.OTHER }) });
        const marketing = field('marketing_carrier', '航班号所属航司（如 MU / FM / CA）', { '': leg.mode === 'rail' ? '铁路不适用' : '待确认', MU: `MU · ${operators.MU}`, FM: `FM · ${operators.FM}`, CA: `CA · ${operators.CA}`, OTHER: operators.OTHER });
        marketing.disabled = leg.mode === 'rail'; wrappers.marketing_carrier.hidden = marketing.disabled; if (marketing.disabled) marketing.value = '';
        if (leg.mode === 'rail' && leg.operator === 'CR') { extraGrid.append(wrappers.operator); }
        field('scope', '行程范围', { '': '待确认', mainland_domestic: '中国大陆境内', other: '其他地区 / 国际及港澳台' });
        field('origin', '出发地（选填）'); field('destination', '目的地（选填）'); field('departure_at', '出发时间（北京时间）');
        if (leg.scope === 'mainland_domestic') extraGrid.append(wrappers.scope);
        extraGrid.append(wrappers.origin, wrappers.destination);
        if (leg.mode === 'rail' && leg.operator === 'CR' && leg.scope === 'mainland_domestic') group.append(node('p', '当前按中国大陆铁路查询；具体车站保障需向车站确认。', 'help-text'));
        group.append(grid);
        for (const [key, text] of Object.entries(services)) {
          const label = node('label', null, 'check-row'); const input = node('input'); input.type = 'checkbox';
          input.id = `journey-${index + 1}-${key}`; input.checked = leg.services.includes(key); input.setAttribute('aria-label', `第 ${index + 1} 段${text}`);
          label.htmlFor = input.id; controls[key] = input; label.append(input, node('span', text)); group.append(label);
        }
        fields.push({ leg, controls });
        mode.addEventListener('change', () => {
          try { const values = read(); values[index].operator = null; values[index].marketing_carrier = null; editForm(values); fields[index].controls.mode.focus(); }
          catch (error) { onStatus(error.message, true); }
        });
        group.append(extra);
        extra.append(button(`移除第 ${index + 1} 段`, () => {
          try { const values = read(); if (current.some(item => item.id === leg.id)) removed.push(leg.id); values.splice(index, 1); editForm(values); draftContainer.focus(); }
          catch (error) { onStatus(error.message, true); }
        }));
        form.append(group);
      }
      const actions = node('div', null, 'journey-actions');
      const add = button('添加一段行程', () => {
        try { const values = read(); const ids = new Set([...current, ...values].map(item => item.id)); let n = 1; while (ids.has(`leg-${n}`)) n++;
          values.push(legInput({ id: `leg-${n}` })); editForm(values); fields.at(-1).controls.mode.focus(); }
        catch (error) { onStatus(error.message, true); }
      });
      add.id = 'journey-add-leg'; add.disabled = legs.length >= 2;
      const confirm = node('button', '确认并查询申请时限', 'primary-button'); confirm.type = 'submit'; confirm.id = 'journey-confirm';
      const advanced = node('details', null, 'journey-extra'); advanced.append(node('summary', '还有另一段行程？'), add); form.append(advanced);
      actions.append(confirm, button('取消本次修改', onCancel)); form.append(actions);
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (shownDraft !== formDraft) { onStatus('行程草稿已失效，请重新填写。', true); return; }
        try { const values = read(); if (!values.length && !removed.length) throw new Error('请至少添加一段行程。');
          const unknown = values.findIndex(leg => !leg.mode);
          if (unknown >= 0) { fields[unknown].controls.mode.focus(); throw new Error(`请选择第 ${unknown + 1} 段的交通方式。`); }
          onConfirm({ upserts: values, remove_ids: [...new Set(removed)] });
        } catch (error) { onStatus(error.message, true); }
      });
      draftContainer.append(form);
    }
    function renderResults(legs, target = resultContainer) {
      target.replaceChildren();
      for (const [index, leg] of legs.entries()) {
        const card = node('article', null, 'journey-leg-result');
        card.append(node('h3', `第 ${index + 1} 段 · ${modes[leg.mode] || '行程'}`));
        const result = leg.result || {};
        card.append(node('p', result.answer || '条件尚未核对。', 'journey-answer'));
        if (result.evaluated_at) card.append(node('p', `规则核对时间：${result.evaluated_at}`, 'small-note'));
        list(card, '准备材料与办理步骤', result.next_steps); list(card, '还需确认', result.missing);
        const conditions = node('details', null, 'journey-extra'); conditions.append(node('summary', '查看本次行程条件与提醒'), node('p', describeLeg(leg, index), 'journey-conditions'));
        list(conditions, '提醒', result.warnings); card.append(conditions);
        if (result.evidence?.length) {
          const details = node('details'); details.append(node('summary', '本段依据与来源'));
          for (const source of result.evidence) {
            const item = node('section', null, 'evidence-item'); item.append(node('h4', source.title || '来源'), node('p', source.location || ''), node('p', source.quote || ''));
            if (source.verified_on) item.append(node('p', `来源核验日期：${source.verified_on}`, 'small-note'));
            if (/^https?:\/\//i.test(source.url || '')) { const link = node('a', '打开来源原文'); link.href = source.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; item.append(link); }
            details.append(item);
          }
          card.append(details);
        }
        if (onReplay) card.append(button(`重听第 ${index + 1} 段结果`, () => onReplay([result.answer, ...(result.next_steps || []), ...(result.missing || []), ...(result.warnings || [])].filter(Boolean).join('。'))));
        target.append(card);
      }
    }
    return {
      render({ travelDraft, state, result, busy }) {
        draftContainer.hidden = !travelDraft;
        if (travelDraft && travelDraft !== shownDraft) {
          shownDraft = travelDraft; current = (state?.journey?.legs || []).map(legInput); removed = [...(travelDraft.remove_ids || [])];
          try { editForm(draftLegs(current, travelDraft)); } catch (error) { draftContainer.replaceChildren(node('p', error.message)); onStatus(error.message, true); }
        }
        if (!travelDraft) shownDraft = null;
        const legs = result?.journey_view?.legs || [];
        resultContainer.hidden = !legs.length;
        if (result !== shownResult) { shownResult = result; renderResults(legs); if (legs.length && onEdit) resultContainer.append(button('修改行程条件', onEdit)); }
        draftContainer.setAttribute('aria-busy', String(busy));
      },
      focus() { draftContainer.focus(); draftContainer.scrollIntoView?.({ block: 'start' }); },
      renderResults,
    };
  }
  return { legInput, draftLegs, toLocalTime, toDeparture, describeLeg, createUI };
});
