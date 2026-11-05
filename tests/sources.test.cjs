const { test } = require('node:test');
const assert = require('node:assert/strict');
const sources = require('../web/sources.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const doc = { activeElement: null };
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.textContent = ''; this.open = false; this.hidden = false; }
    get ownerDocument() { return doc; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, fn) { this[name] = fn; }
    focus() { doc.activeElement = this; }
  }
  doc.createElement = tag => new Element(tag);
  const all = root => [root, ...root.children.flatMap(all)];
  return { doc, container: new Element('section'), status: new Element('p'), all, find: (root, id) => all(root).find(el => el.id === id) };
}
const source = {
  source_id: 'rule-1', title: '乘机准备建议', document_title: '正式文件名称', issuer: '实际发布机关', provider: '路由标签',
  region: '仅适用指定运营方国内航班', source_level: 'operator', legal_level: '运营方服务规定', verified_on: '2026-11-05',
  preparation_label: '出发前询问建议（非原文条款）', preparation_steps: ['确认受理渠道'], location: '第二部分（摘要）',
  quote: '已登记的中文摘要，不是逐字引用。', url: 'https://example.com/official',
};
test('source card keeps formal title, true issuer and scope beside suggestions and original link', () => {
  const ui = setup(), card = sources.createCard(ui.doc, source), all = ui.all(card);
  assert.equal(all.find(el => el.tagName === 'h3').textContent, source.document_title);
  assert.ok(all.some(el => el.textContent === source.issuer));
  assert.ok(!all.some(el => el.textContent === source.provider));
  assert.ok(all.some(el => el.textContent === source.region));
  assert.ok(all.some(el => el.textContent === source.preparation_label));
  assert.ok(all.some(el => el.textContent === source.preparation_steps[0]));
  const link = all.find(el => el.tagName === 'a');
  assert.equal(link.href, source.url); assert.match(link.attributes['aria-label'], /正式文件名称/); assert.equal(link.rel, 'noopener noreferrer');
  const details = all.find(el => el.tagName === 'details'); assert.equal(details.open, false);
  assert.equal(details.children[0].textContent, '查看对应事项与依据摘要');
  const excerpt = ui.all(details).find(el => el.className === 'source-excerpt-body');
  assert.equal(excerpt.tagName, 'p'); assert.equal(excerpt.textContent, source.quote);
  assert.ok(ui.all(details).some(el => el.textContent === source.preparation_steps[0]));
  assert.ok(card.children.indexOf(link) < card.children.indexOf(details), 'original source link precedes long text');
});
test('missing scope never becomes a national rule and unsafe URLs or markup remain inert', () => {
  const ui = setup(), card = sources.createCard(ui.doc, { title: '<script>bad()</script>', url: 'javascript:alert(1)' });
  const all = ui.all(card), text = all.map(el => el.textContent).join(' ');
  assert.match(text, /未标明.*原文适用范围/); assert.doesNotMatch(text, /全国性依据|官方原文/);
  assert.equal(all.filter(el => el.tagName === 'a').length, 0); assert.ok(all.some(el => el.textContent === '<script>bad()</script>'));
});
test('catalogue follows a selection made while loading, keeps focus and discards closed late loads', async () => {
  const ui = setup(); let resolve, signal;
  const api = sources.createCatalog({ ...ui, modes: { rail: '高铁／火车', air: '飞机' }, load: options => { signal = options.signal; return new Promise(r => { resolve = r; }); } });
  api.open('rail'); ui.find(ui.container, 'travel-source-mode-air').click();
  const heading = ui.find(ui.container, 'travel-source-mode-title'); assert.equal(ui.doc.activeElement, heading);
  resolve({ modes: [{ mode: 'rail', sources: [{ ...source, title: '铁路规则' }] }, { mode: 'air', scope_note: '仅限标明的航司', sources: [source] }] }); await tick();
  assert.equal(ui.doc.activeElement, heading); assert.match(heading.textContent, /飞机/);
  assert.ok(ui.all(ui.container).some(el => el.textContent === '仅限标明的航司'));
  assert.ok(!ui.all(ui.container).some(el => el.textContent === '本条用于：铁路规则'));
  const other = setup(); let late;
  const closed = sources.createCatalog({ ...other, modes: { rail: '铁路' }, load: options => { signal = options.signal; return new Promise(r => { late = r; }); } });
  closed.open('rail'); closed.close(); assert.equal(signal.aborted, true);
  late({ modes: [{ mode: 'rail', sources: [source] }] }); await tick();
  assert.equal(other.find(other.container, 'travel-source-list').children.length, 0);
});
test('catalogue failure exposes a retry without sending a task or claiming loaded sources', async () => {
  const ui = setup(); let calls = 0;
  const api = sources.createCatalog({ ...ui, modes: { bus: '公交' }, load: async () => { if (++calls === 1) throw new Error('offline'); return { modes: [{ mode: 'bus', sources: [] }] }; } });
  api.open('bus'); await tick(); const retry = ui.find(ui.container, 'travel-sources-retry');
  assert.equal(retry.hidden, false); assert.match(ui.status.textContent, /无法加载/);
  retry.click(); await tick(); assert.equal(calls, 2); assert.equal(retry.hidden, true);
  assert.ok(ui.all(ui.container).some(el => /没有收录/.test(el.textContent)));
});
