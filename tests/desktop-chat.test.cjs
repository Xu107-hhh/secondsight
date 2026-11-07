const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '../web/desktop-chat.js');
const impl = fs.existsSync(file) ? require(file) : {};

function setup(options = {}) {
  const scrolls = [], replayed = [], opened = [], followed = [], counts = [], retried = [];
  let doc;
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.hidden = false; this.textContent = ''; this.className = ''; this.open = false; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, handler) { this.events[name] = handler; }
    click() { this.events.click?.(); }
    getClientRects() { return options.hidden ? [] : [1]; }
    scrollIntoView(value) { scrolls.push({ node: this, ...value }); }
  }
  const view = { innerHeight: 800, scrollY: options.scrolledUp ? 0 : 1000 };
  doc = { createElement: tag => new Element(tag), documentElement: { scrollHeight: 1800 }, defaultView: view };
  const container = new Element('section'); container.ownerDocument = doc;
  if (options.scrollBox) Object.assign(container, { clientHeight: 240, scrollHeight: 1000, scrollTop: options.scrolledUp ? 100 : 760 });
  const chat = impl.createChat({ container, onReplay: (...args) => replayed.push(args), onImage: image => opened.push(image), onFollowUp: value => followed.push(value), onChange: count => counts.push(count), onRetry: id => retried.push(id) });
  const all = (root = container) => [root, ...root.children.flatMap(child => all(child))];
  const byClass = (name, root) => all(root).filter(el => el.className.split(' ').includes(name));
  return { chat, container, scrolls, replayed, opened, followed, counts, retried, all, byClass };
}

test('appends successive turns, preserving old expanded evidence and image snapshots', () => {
  assert.equal(typeof impl.createChat, 'function');
  const ui = setup(), photos = [{ id: 'p1', label: '正面', data_url: 'data:image/png;base64,QQ==' }];
  const first = ui.chat.begin({ text: '这是什么？', images: photos });
  photos[0].label = '后来改名'; photos[0].data_url = 'data:image/png;base64,Qg==';
  ui.chat.complete(first, { answer: '这是说明书。', speech: '说明书', evidence: [{ title: '原说明', url: 'https://example.com/manual', quote: '原文内容' }] });
  const firstNode = ui.container.children[0], details = ui.byClass('chat-evidence')[0]; details.open = true;
  const second = ui.chat.begin({ text: '再看看背面。', images: photos });
  ui.chat.complete(second, { answer: '背面的内容。' });
  assert.equal(ui.chat.count, 2); assert.equal(ui.chat.hasMessages, true);
  assert.equal(ui.container.children[0], firstNode); assert.equal(details.open, true);
  assert.equal(ui.all(firstNode).find(el => el.tagName === 'img').src, 'data:image/png;base64,QQ==');
  const buttons = ui.all(firstNode).filter(el => el.tagName === 'button');
  buttons.find(el => el.attributes['aria-label']?.includes('放大')).click();
  assert.equal(ui.opened[0].label, '正面');
  buttons.find(el => el.textContent === '重听').click();
  assert.equal(ui.replayed[0][0], '这是说明书。');
  buttons.find(el => el.textContent === '问这张图').click();
  assert.equal(ui.followed[0].images[0].label, '正面');
  assert.equal(ui.followed[0].text, '这是什么？');
  assert.equal(ui.followed[0].answer, '这是说明书。');
});

test('failed request retries in place and cancelled or cleared turns reject late replies', () => {
  const ui = setup();
  const failed = ui.chat.begin({ text: '第一问' });
  ui.chat.fail(failed, '连接失败，请重试');
  assert.equal(ui.byClass('chat-state')[0].textContent, '连接失败，请重试');
  ui.chat.retry(failed); ui.chat.complete(failed, { answer: '重新回答成功' });
  assert.equal(ui.container.children.length, 1);
  const cancelled = ui.chat.begin({ text: '第二问' }); ui.chat.cancel(cancelled);
  ui.chat.complete(cancelled, { answer: '不应出现的迟到答案' });
  assert.ok(!ui.all().some(el => el.textContent.includes('迟到答案')));
  ui.chat.clear(); assert.equal(ui.chat.count, 0); assert.equal(ui.chat.hasMessages, false);
  ui.chat.complete(failed, { answer: '清空后的迟到答案' });
  const next = ui.chat.begin({ text: '新对话' });
  assert.ok(next > cancelled); assert.equal(ui.container.children.length, 1);
  assert.ok(!ui.all().some(el => el.textContent.includes('迟到答案')));
});

test('renders untrusted text literally, keeps per-turn warnings, and filters source URLs', () => {
  const ui = setup(); const id = ui.chat.begin({ text: '<img onerror=alert(1)>' });
  ui.chat.complete(id, { answer: '<script>bad()</script>', local: true, warnings: ['配置仍未确认'], evidence: [
    { title: '<b>unsafe</b>', url: 'javascript:alert(1)', quote: '<svg onload=alert(1)>' },
    { title: '可靠来源', url: 'https://example.com/source', verified_on: '2026-11-05' },
  ] });
  const links = ui.all().filter(el => el.tagName === 'a');
  assert.equal(links.length, 1); assert.equal(links[0].rel, 'noopener noreferrer');
  assert.ok(ui.all().some(el => el.textContent === '<script>bad()</script>'));
  assert.ok(ui.all().some(el => el.textContent === '配置仍未确认'));
  ui.all().find(el => el.tagName === 'button' && el.textContent === '重听').click();
  assert.equal(ui.replayed[0][2].localOnly, true);
  assert.equal(ui.container.attributes['aria-live'], 'off');
});

test('empty answers do not fabricate successful content or playback controls', () => {
  const ui = setup(); const id = ui.chat.begin({ text: '读字' });
  ui.chat.complete(id, { answer: '  ' });
  assert.match(ui.byClass('chat-state')[0].textContent, /没有|未收到/);
  assert.ok(!ui.all().some(el => el.tagName === 'button' && el.textContent === '重听'));
});

test('multi-image replies do not silently choose one image for follow-up, and settled rows are immutable', () => {
  const ui = setup(), image = { data_url: 'data:image/png;base64,QQ==', label: '资料' };
  const id = ui.chat.begin({ text: '比较这两张', images: [{ ...image, id: 'p1' }, { ...image, id: 'p2' }] });
  ui.chat.complete(id, { answer: '比较结果' });
  const count = ui.all().length;
  assert.ok(!ui.all().some(el => el.tagName === 'button' && el.textContent === '问这张图'));
  assert.equal(ui.chat.complete(id, { answer: '重复结果' }), false);
  assert.equal(ui.chat.fail(id, '迟到错误'), false);
  assert.equal(ui.chat.cancel(id), false);
  assert.equal(ui.chat.retry(id), false);
  assert.equal(ui.all().length, count);
});

test('new content follows the bottom only when desktop is visible and reader has not scrolled up', () => {
  for (const options of [{}, { hidden: true }, { scrolledUp: true }]) {
    const ui = setup(options); const id = ui.chat.begin({ text: '问题' });
    ui.chat.complete(id, { answer: '答案' });
    assert.equal(ui.scrolls.length > 0, !options.hidden && !options.scrolledUp);
  }
});

test('failed turn is clearly labelled and only the current failed request can retry', () => {
  const ui = setup(); const id = ui.chat.begin({ text: '读取图片' });
  ui.chat.fail(id, '服务暂时无法回答');
  assert.equal(ui.byClass('chat-error-label')[0]?.textContent, '请求未完成');
  const retry = ui.byClass('chat-retry')[0];
  assert.ok(retry && !retry.hidden);
  retry.click(); assert.deepEqual(ui.retried, [id]);
  ui.chat.retry(id); assert.equal(retry.hidden, true);
  ui.chat.fail(id, '仍然失败');
  assert.equal(ui.byClass('chat-retry').length, 1);
  ui.chat.begin({ text: '换个问题' });
  assert.equal(retry.hidden, true);
});

test('streaming answers update one complete-text paragraph and commit replay only on completion', () => {
  const ui=setup(); const id=ui.chat.begin({text:'读这张图'});
  ui.chat.update(id,'第一段\n第二段');ui.chat.update(id,'第一段\n第二段\n第三段');
  assert.equal(ui.byClass('chat-answer-text').length,1);
  assert.equal(ui.byClass('chat-answer-text')[0].textContent,'第一段\n第二段\n第三段');
  assert.equal(ui.chat.lastReply,null);
  ui.chat.complete(id,{answer:'第一段\n第二段\n第三段',speech:'完整播报',local:true});
  assert.equal(ui.byClass('chat-answer-text').length,1);
  assert.deepEqual(ui.chat.lastReply,{text:'第一段\n第二段\n第三段',localOnly:true});
  assert.equal(ui.chat.update(id,'迟到内容'),false);
  ui.chat.separate('已切换新图片');assert.equal(ui.chat.lastReply,null);
  assert.equal(ui.byClass('chat-separator')[0].textContent,'已切换新图片');
});

test('cancelled streaming answers reject late fragments',()=>{
  const ui=setup(),id=ui.chat.begin({text:'当前画面'});ui.chat.update(id,'看到了');ui.chat.cancel(id);
  assert.equal(ui.chat.update(id,'迟到的旧数字'),false);
  assert.equal(ui.chat.complete(id,{answer:'迟到的旧数字'}),false);
  assert.equal(ui.byClass('chat-answer-text')[0].textContent,'看到了');
  assert.equal(ui.byClass('chat-state')[0].hidden,false);
});

test('bounded conversation follows its own scrollbar only when reader is already at bottom',()=>{
  for(const scrolledUp of [false,true]){
    const ui=setup({scrollBox:true,scrolledUp}),id=ui.chat.begin({text:'继续问'});
    const before=ui.container.scrollTop;ui.chat.update(id,'新的完整文字');
    assert.equal(ui.container.scrollTop,scrolledUp?before:1000);
    assert.equal(ui.scrolls.length,0,'never move the page to follow a bounded log');
  }
});
