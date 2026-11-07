/* Shared message history. Requests and speech remain in the app. */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./sources.js') : root.SecondSightSources);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightChat = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (sources) {
  'use strict';
  function createChat({ container, onReplay = () => {}, onImage = () => {}, onFollowUp = () => {}, onChange = () => {}, onRetry = () => {}, onComplete = () => {}, expandTravelSources = () => true }) {
    const doc = container.ownerDocument, view = doc.defaultView;
    let rows = new Map(); let sequence = 0; let lastReply = null;
    container.setAttribute('aria-live', 'off');
    const node = (tag, className, text) => {
      const element = doc.createElement(tag);
      if (className) element.className = className;
      if (text != null) element.textContent = String(text);
      return element;
    };
    const button = (label, action) => {
      const element = node('button', '', label); element.type = 'button';
      element.addEventListener('click', () => action(element)); return element;
    };
    const scrollBox = () => container.clientHeight > 0 && container.scrollHeight > container.clientHeight;
    const nearBottom = () => Boolean(container.getClientRects().length && (scrollBox()
      ? container.scrollHeight - container.scrollTop - container.clientHeight < 60
      : view && doc.documentElement.scrollHeight - view.scrollY - view.innerHeight < 140));
    const followBottom = (row, follow) => {
      if (!follow || !container.getClientRects().length) return;
      if (scrollBox()) container.scrollTop = container.scrollHeight;
      else row.element.scrollIntoView({ block: 'end', behavior: 'auto' });
    };
    const copies = images => images.map(image => ({ ...image }));
    function disableRetry() { for (const row of rows.values()) if (row.retryControl) row.retryControl.hidden = true; }
    function begin({ text = '', images = [], label = '你' } = {}) {
      disableRetry();
      const follow = nearBottom(), id = ++sequence;
      const savedImages = images.map(({ id, data_url, label, revision }) => ({ id, data_url, label, revision }));
      const element = node('article', 'chat-turn'); element.setAttribute('data-chat-id', String(id));
      const question = node('div', 'chat-question');
      question.append(node('span', 'chat-author', label), node('p', 'chat-message-text', text || '请看看这张图片。'));
      if (savedImages.length) {
        const gallery = node('div', 'chat-images');
        for (const image of savedImages) {
          if (!/^data:image\/(?:jpeg|png|webp);base64,/.test(image.data_url || '')) continue;
          const preview = node('img'); preview.src = image.data_url; preview.alt = image.label || '本轮图片';
          const open = button('', () => onImage({ ...image }));
          open.setAttribute('aria-label', `放大${preview.alt}`); open.append(preview); gallery.append(open);
        }
        question.append(gallery);
      }
      const answer = node('div', 'chat-answer');
      const state = node('p', 'chat-state', '正在回答…');
      const author = node('span', 'chat-author', '看见');
      answer.append(author, state);
      element.append(question, answer);
      const row = { element, answer, author, state, status: 'pending', text, images: savedImages, retryControl: null };
      rows.set(id, row); container.append(element); onChange(rows.size); followBottom(row, follow);
      return id;
    }
    function complete(id, { answer = '', message, evidence = [], warnings = [], local = false, travel_info, state } = {}) {
      const row = rows.get(id);
      if (!row || row.status !== 'pending') return false;
      answer = String(message?.text ?? answer);
      if (!answer.trim()) return fail(id, '没有收到可用回答，请重试。');
      const follow = nearBottom(); update(id, answer); row.status = 'complete'; row.state.hidden = true;
      row.message = Object.freeze({ id: message?.id || `chat-${id}`, text: answer, localOnly: local });
      lastReply = { text: row.message.text, localOnly: local };
      const actions = node('div', 'chat-actions');
      actions.append(button('重听', control => onReplay(row.message.text, control, { localOnly: row.message.localOnly })));
      if (row.images.length === 1) actions.append(button('问这张图', () => onFollowUp({ text: row.text, answer: row.message.text, messageId: row.message.id, images: copies(row.images) })));
      row.answer.append(actions);
      if (warnings.length || evidence.length) {
        const details = node('details', 'chat-evidence');
        const travel = Boolean(travel_info || state?.domain === 'travel');
        details.open = travel && expandTravelSources();
        details.append(node('summary', '', `依据与来源（${evidence.length}）`));
        if (travel) details.append(node('p', 'source-scope-note', '请按每条来源的适用范围核对。运营方规则不能直接用于其他公司；核验日期不代表生效日期。'));
        if (warnings.length) {
          const list = node('ul', 'chat-warnings');
          for (const warning of warnings) list.append(node('li', '', warning));
          details.append(list);
        }
        for (const source of evidence) details.append(sources.createCard(doc, source, { className: 'chat-source' }));
        row.answer.append(details);
      }
      followBottom(row, follow); onComplete(row.element, row.answerText); return true;
    }
    function update(id, text) {
      const row = rows.get(id);
      if (!row || row.status !== 'pending') return false;
      const follow = nearBottom();
      if (!row.answerText) { row.answerText = node('p', 'chat-message-text chat-answer-text'); row.answer.append(row.answerText); }
      row.answerText.textContent = text; row.state.hidden = Boolean(text);
      followBottom(row, follow); return true;
    }
    function fail(id, message) {
      const row = rows.get(id);
      if (!row || row.status !== 'pending') return false;
      const follow = nearBottom(); disableRetry();
      row.status = 'failed'; row.state.hidden = false;
      row.author.className = 'chat-author chat-error-label'; row.author.textContent = '请求未完成';
      row.state.textContent = message || '这次请求失败，请重试。';
      if (!row.retryControl) {
        row.retryControl = button('重试这条消息', () => onRetry(id)); row.retryControl.className = 'chat-retry';
        row.answer.append(row.retryControl);
      }
      row.retryControl.hidden = false; followBottom(row, follow); return true;
    }
    function retry(id) {
      const row = rows.get(id);
      if (!row || row.status !== 'failed') return false;
      row.status = 'pending'; row.state.textContent = '正在重新回答…';
      row.author.className = 'chat-author'; row.author.textContent = '看见'; row.retryControl.hidden = true; return true;
    }
    function cancel(id) {
      const row = rows.get(id);
      if (!row || row.status !== 'pending') return false;
      row.status = 'cancelled'; row.state.hidden = false; row.state.textContent = '已停止这次请求。'; return true;
    }
    return {
      begin, complete, update, fail, retry, cancel, disableRetry,
      saveSession: () => ({ rows, elements: [...container.children], lastReply, scrollTop: container.scrollTop }),
      restoreSession(saved) {
        rows = saved?.rows ?? new Map(); lastReply = saved?.lastReply ?? null;
        container.replaceChildren(...(saved?.elements ?? [])); onChange(rows.size);
        container.scrollTop = saved?.scrollTop ?? 0;
      },
      separate(text) { disableRetry(); lastReply = null; container.append(node('p', 'chat-separator', text)); },
      clear() { rows.clear(); lastReply = null; container.replaceChildren(); onChange(0); },
      get lastReply() { return lastReply ? { ...lastReply } : null; },
      get count() { return rows.size; }, get hasMessages() { return rows.size > 0; },
    };
  }
  return { createChat };
});
