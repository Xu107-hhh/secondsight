const { test } = require('node:test');
const assert = require('node:assert/strict');
const guide = require('../web/travel-guide.js');

function ui() {
  let doc;
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; }
    get ownerDocument() { return doc; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    click() { if (!this.disabled) this.listeners.click?.(); }
    focus() { doc.activeElement = this; }
  }
  doc = { createElement: tag => new Element(tag), activeElement: null };
  const container = new Element('section'), queries = [];
  let cancellations = 0, questions = 0;
  const api = guide.createUI({ container, onNavigate() { cancellations++; },
    onQuery: (request, label) => queries.push({ request, label }), onQuestion() { questions++; } });
  const all = root => [root, ...root.children.flatMap(all)];
  return { api, queries, container, doc, cancellations: () => cancellations, questions: () => questions,
    find: id => all(container).find(el => el.id === id), text: () => all(container).map(el => el.textContent || '').join(' ') };
}

test('rail preparation is available without buying tickets or entering a date', () => {
  const page = ui();
  page.find('travel-mode-rail').click();
  assert.match(page.text(), /不需要先买票/);
  assert.equal(page.find('travel-carrier-CA'), undefined);
  page.find('travel-topic-transfer').click();
  assert.deepEqual(page.queries[0].request, { mode: 'rail', operator: 'CR', service: 'transfer' });
  assert.equal(page.find('travel-check-time'), undefined);
  page.find('travel-topic-visual_assistance').click();
  assert.equal(page.find('travel-topic-visual_assistance').attributes['aria-pressed'], 'true');
  assert.equal(page.find('travel-check-time'), undefined);
});

test('direct question precedes shortcuts and shortcuts ask only for missing information', () => {
  const page = ui(), order = page.container.children.map(el => el.id);
  assert.ok(order.indexOf('travel-ask-question') >= 0);
  assert.equal(page.find('travel-browse').tagName, 'summary');
  assert.equal(page.api.selection().browseOpen, false);
  page.find('travel-ask-question').click();
  assert.equal(page.questions(), 1); assert.equal(page.queries.length, 0);
  page.find('travel-quick-rail').click();
  assert.deepEqual(page.queries[0].request, { mode: 'rail', operator: 'CR', service: 'visual_assistance' });
  page.api.reset(); page.find('travel-quick-air').click();
  assert.deepEqual(page.api.selection(), { mode: 'air', operator: null, service: 'cabin_aids', browseOpen: false });
  assert.equal(page.queries.length, 1);
  page.find('travel-carrier-unknown').click();
  assert.deepEqual(page.queries[1].request, { mode: 'air', operator: null, service: 'cabin_aids' });
  page.api.askCarrier('guide_dog');
  page.find('travel-carrier-CA').click();
  assert.deepEqual(page.queries[2].request, { mode: 'air', operator: 'CA', service: 'guide_dog' });
});

test('airline must be explicit and unknown remains unknown, including for cabin aids', () => {
  assert.throws(() => guide.requestFor({ mode: 'air', operator: null }, 'guide_dog'), /实际承运/);
  const page = ui(); page.find('travel-mode-air').click();
  assert.equal(page.find('travel-topic-guide_dog'), undefined);
  assert.match(page.text(), /购票平台或航班号不一定/);
  page.find('travel-carrier-unknown').click(); page.find('travel-topic-cabin_aids').click();
  assert.deepEqual(page.queries[0].request, { mode: 'air', operator: null, service: 'cabin_aids' });
  page.find('travel-back').click(); page.find('travel-carrier-CA').click(); page.find('travel-topic-guide_dog').click();
  assert.deepEqual(page.queries[1].request, { mode: 'air', operator: 'CA', service: 'guide_dog' });
});

test('busy topic cannot be submitted twice; backing out cancels old request and moves focus to current step', () => {
  const page = ui(); page.find('travel-mode-rail').click();
  page.find('travel-topic-guide_dog').click(); page.api.setBusy(true);
  page.find('travel-topic-guide_dog').click(); assert.equal(page.queries.length, 1);
  const before = page.cancellations(); page.find('travel-back').click();
  assert.equal(page.cancellations(), before + 1);
  assert.equal(page.doc.activeElement.id, 'travel-guide-title');
  assert.equal(page.find('travel-topic-guide_dog'), undefined);
  assert.equal(page.api.selection().service, null);
});

test('transport groups expose all modes directly and non-air topics never invent an operator', () => {
  const page = ui();
  assert.deepEqual(guide.groups.flatMap(group => group.modes), ['metro', 'bus', 'taxi', 'rail', 'air', 'coach', 'ferry', 'walk']);
  for (const mode of Object.keys(guide.modes)) assert.ok(page.find(`travel-mode-${mode}`));
  for (const mode of ['metro', 'bus', 'taxi', 'coach', 'ferry', 'walk']) {
    page.api.reset(); page.find(`travel-mode-${mode}`).click();
    page.find('travel-topic-visual_assistance').click();
    assert.deepEqual(page.queries.at(-1).request, { mode, operator: null, service: 'visual_assistance' });
    assert.equal(page.find('travel-check-time'), undefined);
    assert.equal(page.find('travel-carrier-CA'), undefined);
  }
  assert.throws(() => guide.requestFor({ mode: 'walk' }, 'guide_dog'), /请选择/);
  assert.match(page.text(), /不判断实时路况/);
});
