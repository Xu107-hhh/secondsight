/* Desktop failure UX regression. API replies are fixtures, not live-model results.
   Geometry is measured immediately after each reply, without scrollIntoView repair. */
async (page) => {
  page.setDefaultTimeout(15000);
  await page.unrouteAll({ behavior: 'wait' });
  const entry = page.url(), errors = [], requests = [], measurements = [];
  const errorText = '服务暂未就绪，请稍后重试或联系提供此页面的人。';
  const byId = id => page.locator(`#${id}`);
  const rows = () => page.locator('#desktop-chat .chat-turn');
  const check = (value, message) => { if (!value) throw new Error(message); };
  let failuresLeft = 1, releaseAnswer, answerReceived;
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.confirm = () => true;
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
  });
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: true } }));
  await page.route('**/task/turn', async route => {
    const body = route.request().postDataJSON(); requests.push({ text: body.text, action: body.action });
    if (body.text.includes('失败') && failuresLeft > 0) {
      failuresLeft--;
      await route.fulfill({ status: 503, json: { detail: 'Fixture unavailable' } }); return;
    }
    if (body.text === '延迟返回，用于历史阅读') await new Promise(resolve => { releaseAnswer = resolve; answerReceived?.(); });
    const nextSteps = body.text.includes('失败') ? ['询问卖家是否包含朗读功能。'] : [];
    await route.fulfill({ json: {
      state: { id: 'failure-ux', revision: requests.length, status: 'active', domain: 'general', goal: '看清画面', next_steps: nextSteps },
      answer: '遥控器在沙发靠垫之间。它是黑色的，上端有一个红色按键。',
      speech: '测试播报', next_steps: nextSteps, missing: [], changes: [], warnings: [],
      evidence: [{ title: '当前图片', location: '沙发右侧靠垫之间', quote: '图中可见黑色遥控器。' }],
    } });
  });
  const settled = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const visibleErrors = () => page.evaluate(text => {
    const visuallyShown = node => {
      for (let parent = node; parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent), rect = parent.getBoundingClientRect();
        if (css.display === 'none' || css.visibility === 'hidden' || Number(css.opacity) === 0 ||
            css.clipPath === 'inset(50%)' || (css.overflow === 'hidden' && (rect.width <= 2 || rect.height <= 2))) return false;
      }
      const rect = node.getBoundingClientRect(); return rect.width > 2 && rect.height > 2;
    };
    return [...document.querySelectorAll('body *')]
      .filter(node => !node.children.length && node.textContent.trim() === text && visuallyShown(node))
      .map(node => ({ id: node.id, className: node.className }));
  }, errorText);
  const measure = async (label, stateSelector) => {
    await settled();
    const result = await page.evaluate(({ label, stateSelector }) => {
      const composer = document.getElementById('composer').getBoundingClientRect();
      const row = document.querySelector('#desktop-chat .chat-turn:last-child');
      const target = row.querySelector(stateSelector), box = target.getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(target);
      const line = [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0) || box;
      const x = line.left + Math.min(line.width / 2, 100), y = line.top + line.height / 2;
      const hit = document.elementFromPoint(x, y);
      const action = [...document.querySelectorAll('#send, #composer-mic')].find(node => !node.hidden);
      const actionBox = action.getBoundingClientRect(), input = document.getElementById('question').getBoundingClientRect();
      const actionHit = document.elementFromPoint(actionBox.left + actionBox.width / 2, actionBox.top + actionBox.height / 2);
      return { label, width: innerWidth, height: innerHeight, footerHeight: composer.height,
        composerTop: composer.top, messageTop: box.top, messageBottom: box.bottom,
        messageHit: Boolean(hit && target.contains(hit)), coveringElement: hit?.id || hit?.className || hit?.tagName,
        inputHeight: input.height, actionWidth: actionBox.width, actionHeight: actionBox.height,
        actionHit: Boolean(actionHit && action.contains(actionHit)), horizontalOverflow: document.documentElement.scrollWidth > innerWidth };
    }, { label, stateSelector });
    check(result.footerHeight <= 180 && result.footerHeight <= result.height * 0.26,
      `${label}: footer still dominates viewport ${JSON.stringify(result)}`);
    check(result.messageTop >= 0 && result.messageBottom <= result.composerTop + 1 && result.messageHit,
      `${label}: latest text is offscreen or covered ${JSON.stringify(result)}`);
    check(result.inputHeight >= 48 && result.actionWidth >= 48 && result.actionHeight >= 48 && result.actionHit,
      `${label}: input/action too small or covered ${JSON.stringify(result)}`);
    check(!result.horizontalOverflow, `${label}: horizontal overflow`);
    measurements.push(result);
  };
  const sendText = async text => { await byId('question').fill(text); await byId('send').click(); };

  for (const [width, height] of [[1440, 900], [1280, 720], [900, 700]]) {
    failuresLeft = 1;
    await page.setViewportSize({ width, height }); await page.goto(entry);
    await byId('health-status').filter({ hasText: '服务连接正常' }).waitFor({ state: 'attached' });
    await byId('example-look-find').click();
    await page.waitForFunction(() => document.querySelectorAll('#photos .photo-item').length === 1 && !document.querySelector('#send').disabled);
    await byId('send').click();
    await rows().last().locator('.chat-answer .chat-message-text').waitFor();
    check(await byId('desktop-query-next').isHidden(), 'next-step button exists despite empty next_steps');
    check(!(await byId('desktop-chat').innerText()).includes('请求信息不完整'), 'valid answer was replaced by incomplete-input error');
    await measure(`${width}: attached success`, '.chat-answer .chat-message-text');

    await sendText('请测试失败后恢复');
    await rows().last().locator('.chat-retry').waitFor();
    check(await rows().count() === 2, 'failed request did not remain as one conversation turn');
    check(await rows().last().locator('.chat-error-label').isVisible(), 'failure is presented as an ordinary answer');
    const copies = await visibleErrors();
    check(copies.length === 1, `failure is visually repeated ${JSON.stringify(copies)}`);
    await measure(`${width}: attached failure`, '.chat-state');
    const failedDraft = await byId('question').inputValue();
    check(failedDraft === '请测试失败后恢复', 'failed request lost its draft');
    await rows().last().locator('.chat-retry').click();
    await rows().last().locator('.chat-answer .chat-message-text').waitFor();
    check(await rows().count() === 2, 'retry duplicated the user message');
    check((await visibleErrors()).length === 0, 'resolved error remains visible');
    check(await byId('desktop-query-next').isVisible(), 'real next_steps are no longer reachable');
    check(await byId('desktop-query-actions').evaluate(node => !document.getElementById('composer').contains(node)), 'next actions still inflate the composer');
    await measure(`${width}: retry success`, '.chat-answer .chat-message-text');

    await sendText('继续看看周围还有什么');
    await rows().last().locator('.chat-answer .chat-message-text').waitFor();
    check(await rows().count() === 3, 'earlier messages disappeared after another question');
    check(await byId('desktop-query-next').isHidden(), 'next action leaked from the previous task result');
    await measure(`${width}: third reply`, '.chat-answer .chat-message-text');
  }

  // An abandoned failed message must not replay an unrelated later request.
  failuresLeft = 1;
  await sendText('保留失败，再提新问题');
  await rows().last().locator('.chat-retry').waitFor();
  await sendText('另一个新问题');
  await rows().last().locator('.chat-answer .chat-message-text').waitFor();
  const activeRetry = await page.locator('#desktop-chat .chat-retry').evaluateAll(buttons =>
    buttons.filter(node => !node.disabled && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden').length);
  check(activeRetry === 0, 'old failed bubble can retry a later request');

  // Delayed answer should not pull a person away from reading older messages.
  const received = new Promise(resolve => { answerReceived = resolve; });
  await sendText('延迟返回，用于历史阅读'); await received;
  await page.evaluate(() => window.scrollTo(0, 0));
  releaseAnswer(); answerReceived = null;
  await rows().last().locator('.chat-answer .chat-message-text').waitFor({ state: 'attached' });
  await settled();
  check(await page.evaluate(() => scrollY < 3), 'late answer stole scroll from older history');
  check(!requests.some(request => request.action === 'next'), 'UI submitted next without an explicit available action');
  check(errors.length === 0, errors.join('\n'));
  return { measurements, visible_error_copies: 1, retry_same_bubble: true, old_retry_disabled: true,
    history_scroll_preserved: true, requests: requests.length, errors,
    scope: 'Mocked desktop layout/error recovery only; not live-model accuracy, real microphone, phone keyboard or TalkBack validation.' };
}
