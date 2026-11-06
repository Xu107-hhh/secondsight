/* Direct questions and source-backed transport guidance share the same task. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightTravelGuide = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const carriers = { MU: '中国东方航空', FM: '上海航空', CA: '中国国际航空', OTHER: '其他航空公司', unknown: '还不确定' };
  const modes = { metro: '地铁', bus: '公交', taxi: '出租车／网约车', rail: '高铁／火车', air: '飞机', coach: '长途客车', ferry: '轮渡', walk: '步行接驳' };
  const groups = [{ title: '市内出行', modes: ['metro', 'bus', 'taxi'] }, { title: '跨城出行', modes: ['rail', 'air', 'coach', 'ferry'] }, { title: '步行接驳', modes: ['walk'] }];
  const topics = {
    metro: { visual_assistance: '进出站、换乘需要协助', guide_dog: '携带导盲犬' },
    bus: { visual_assistance: '候车、上下车需要协助', guide_dog: '携带导盲犬' },
    taxi: { visual_assistance: '约车、上车和下车需要协助', guide_dog: '携带导盲犬' },
    coach: { visual_assistance: '进站、乘车需要协助', guide_dog: '携带导盲犬' },
    ferry: { visual_assistance: '码头、上下船需要协助', guide_dog: '携带导盲犬' },
    walk: { visual_assistance: '步行到站与接驳准备' },
    rail: { visual_assistance: '进站、上下车需要协助', guide_dog: '携带导盲犬', transfer: '中转换乘怎样申请协助' },
    air: { visual_assistance: '乘机需要视障协助', guide_dog: '携带导盲犬', cabin_aids: '携带盲杖、助视器等辅具' },
  };
  function requestFor({ mode, operator }, service) {
    if (!topics[mode]?.[service]) throw new Error('请选择出行方式和需要的帮助。');
    if (mode === 'air' && !Object.hasOwn(carriers, operator)) throw new Error('请先选择实际承运的航空公司；不清楚可选“还不确定”。');
    return { mode, service, operator: mode === 'rail' ? 'CR' : mode === 'air' && operator !== 'unknown' ? operator : null };
  }
  function createUI({ container, onNavigate, onQuery, onQuestion, onSources = () => {} }) {
    const doc = container.ownerDocument;
    let selection = { mode: null, operator: null, service: null }; let busy = false; let heading; let browse; let queryControls = []; let buttons = {};
    const node = (tag, text, className) => { const el = doc.createElement(tag); if (text != null) el.textContent = text; if (className) el.className = className; return el; };
    function button(id, text, action, pressed) {
      const el = node('button', text, 'travel-choice'); el.type = 'button'; el.id = id;
      if (pressed !== undefined) el.setAttribute('aria-pressed', String(pressed));
      el.addEventListener('click', action); buttons[id] = el; return el;
    }
    function navigate(next, expandModes = false) {
      onNavigate(); selection = next; draw(expandModes);
      heading?.focus();
    }
    function query(next) {
      const request = requestFor(next, next.service);
      selection = next; draw();
      buttons[`travel-topic-${next.service}`]?.focus();
      onQuery(request, `${next.mode === 'air' ? carriers[next.operator] : modes[next.mode]}：${topics[next.mode][next.service]}`);
    }
    function askCarrier(service) {
      if (Object.hasOwn(topics.air, service)) navigate({ mode: 'air', operator: null, service });
    }
    function draw(expandModes = false) {
      container.replaceChildren(); queryControls = []; buttons = {}; browse = null; container.setAttribute('aria-busy', String(busy));
      const title = node('h2', !selection.mode ? '你想查哪条出行规定？' : selection.mode !== 'air' ? `${modes[selection.mode]}：需要什么帮助？` : selection.operator === null ? '飞机：由哪家航空公司实际承运？' : `${carriers[selection.operator]}：需要什么帮助？`);
      title.id = 'travel-guide-title'; title.tabIndex = -1; heading = title;
      container.append(title, node('p', selection.mode ? '中国大陆境内出行。不需要先买票或填写行程。' : '可以直接问国内出行的携带规定或协助办理方式。', 'help-text'));
      const choices = node('div', null, selection.mode ? 'travel-choices' : 'travel-mode-groups');
      if (!selection.mode) {
        const ask = button('travel-ask-question', '直接提问', onQuestion);
        ask.setAttribute('aria-controls', 'message-editor');
        container.append(ask);
        const shortcuts = node('div', null, 'travel-choices travel-shortcuts');
        shortcuts.append(button('travel-quick-rail', '高铁进站协助', () => query({ mode: 'rail', operator: null, service: 'visual_assistance' })),
          button('travel-quick-air', '飞机携带辅具', () => askCarrier('cabin_aids')));
        container.append(shortcuts);
        for (const [index, group] of groups.entries()) {
          const section = node('section', null, 'travel-mode-group');
          const label = node('h3', group.title); label.id = `travel-group-${index}`; section.setAttribute('aria-labelledby', label.id);
          const options = node('div', null, 'travel-choices');
          for (const mode of group.modes) options.append(button(`travel-mode-${mode}`, modes[mode], () => navigate({ mode, operator: null, service: null })));
          section.append(label, options); choices.append(section);
        }
        browse = node('details', null, 'travel-browse'); browse.open = expandModes;
        const summary = node('summary', '按交通方式浏览'); summary.id = 'travel-browse';
        browse.append(summary, choices); container.append(browse);
      } else if (selection.mode === 'air' && selection.operator === null) {
        container.append(node('p', '请看机票上的“实际承运”。购票平台或航班号不一定就是实际承运公司。', 'help-text'));
        for (const [operator, label] of Object.entries(carriers)) choices.append(button(`travel-carrier-${operator}`, label, () => {
          const next = { ...selection, operator };
          if (next.service) query(next); else navigate(next);
        }));
      } else {
        if (selection.mode === 'walk') container.append(node('p', '用于出发前安排接驳和求助，不判断实时路况、过街时机或道路是否安全。', 'help-text'));
        else if (!['rail', 'air'].includes(selection.mode)) container.append(node('p', '具体服务和办理方式可能因城市、站点及运营方不同，请按回答中的渠道确认。', 'help-text'));
        if (selection.mode === 'rail') container.append(node('p', '先看共同的铁路服务要求；具体车站是否受理及如何接应，仍需向车站确认。', 'help-text'));
        for (const [service, label] of Object.entries(topics[selection.mode])) {
          const el = button(`travel-topic-${service}`, label, () => query({ ...selection, service }), selection.service === service);
          el.disabled = busy; queryControls.push(el); choices.append(el);
        }
      }
      if (selection.mode) container.append(choices);
      const actions = node('div', null, 'travel-guide-actions');
      if (selection.mode) actions.append(button('travel-back', selection.mode === 'air' && selection.operator !== null ? '重新选择航空公司' : '重新选择出行方式', () => navigate(selection.mode === 'air' && selection.operator !== null ? { mode: 'air', operator: null, service: null } : { mode: null, operator: null, service: null }, true)));
      actions.append(button('travel-open-sources', '依据与来源', () => onSources(selection.mode)));
      if (selection.mode) actions.append(button('travel-ask-question', '直接提问', onQuestion));
      container.append(actions);
    }
    draw();
    return {
      setBusy(value) {
        busy = Boolean(value); container.setAttribute('aria-busy', String(busy));
        for (const el of queryControls) el.disabled = busy;
      },
      reset() { selection = { mode: null, operator: null, service: null }; busy = false; draw(); },
      askCarrier,
      restoreView({ mode, operator, service, browseOpen }) {
        selection = { mode, operator, service }; draw(browseOpen);
      },
      selectMode(mode) { if (topics[mode]) navigate({ mode, operator: null, service: null }); },
      restoreSelection(info) {
        const next = { mode: info.mode, service: info.service, operator: info.mode !== 'air' ? null : info.operator === null ? 'unknown' : info.operator };
        if (!topics[next.mode]?.[next.service] || (next.mode === 'air' && !Object.hasOwn(carriers, next.operator))) {
          navigate({ mode: topics[next.mode] ? next.mode : null, operator: null, service: null }); return;
        }
        requestFor(next, next.service); navigate(next);
      },
      selection: () => ({ ...selection, browseOpen: Boolean(browse?.open) }),
      focus() { heading?.focus(); },
    };
  }
  return { carriers, modes, groups, topics, requestFor, createUI };
});
