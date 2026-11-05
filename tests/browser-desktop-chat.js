/* Continuous desktop conversation regression. All model responses are fixtures. */
async (page) => {
  page.setDefaultTimeout(15000);
  await page.unrouteAll({ behavior: 'wait' });
  const entry = page.url(), errors = [], requests = [], checks = [];
  const byId = id => page.locator(`#${id}`);
  const rows = () => page.locator('#desktop-chat .chat-turn');
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  let failOnce = true, releaseWaiting, waitingReceived;
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.confirm = () => true; // Explicitly accept reset in this fixture; native dialog UI is not under test.
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
  });
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: true } }));
  await page.route('**/task/turn', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (body.text === '请测试失败重试' && failOnce) {
      failOnce = false; await route.fulfill({ status: 503, json: { error: '模拟网络失败，请重试' } }); return;
    }
    if (body.text === '等待中的问题') await new Promise(resolve => { releaseWaiting = resolve; waitingReceived?.(); });
    try {
      await route.fulfill({ json: {
        state: { id: 'chat-browser-test', revision: requests.length, status: 'active', domain: 'aid', goal: '连续对话测试' },
        answer: body.text === '等待中的问题' ? '这条迟到回答不应显示' : `当前回答：${body.text}`,
        speech: '测试播报', missing: [], next_steps: [], changes: [], warnings: [],
        evidence: [{ source_id: 'source-' + requests.length, title: '本轮测试资料', url: 'https://www.zoomax.com/', quote: '此依据只属于本轮问题：' + body.text }],
      } });
    } catch (error) { if (body.text !== '等待中的问题') throw error; }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(entry);
  await byId('health-status').filter({ hasText: '服务连接正常' }).waitFor({ state: 'attached' });
  await byId('example-look-find').click();
  await page.waitForFunction(() => document.querySelector('#send').disabled === false && document.querySelectorAll('#photos .photo-item').length === 1);
  const firstQuestion = await byId('question').inputValue();
  await byId('send').click();
  await rows().first().locator('.chat-answer').filter({ hasText: '当前回答' }).waitFor();
  check(requests.length === 1, 'example should submit exactly once after confirmation');
  check(await rows().count() === 1, 'first turn duplicated');
  const originalSource = await rows().first().locator('.chat-images img').getAttribute('src');
  check(originalSource?.startsWith('data:image/'), 'first user message must retain its image');
  await page.evaluate(() => { window.originalChatRow = document.querySelector('#desktop-chat .chat-turn'); });
  await rows().first().locator('.chat-evidence > summary').click();

  await byId('question').fill('再说明一下右边有什么');
  await byId('question').press('Enter');
  await rows().nth(1).locator('.chat-answer').filter({ hasText: '当前回答' }).waitFor();
  check(await byId('question').evaluate(node => node === document.activeElement), 'new answer stole focus from keyboard input');
  check(await rows().first().locator('.chat-evidence').evaluate(node => node.open), 'old evidence collapsed on a new reply');
  check(await page.evaluate(() => window.originalChatRow === document.querySelector('#desktop-chat .chat-turn')), 'older message DOM was rebuilt');

  await byId('desktop-attachment').click();
  await page.locator('#photos .photo-item').first().getByRole('button', { name: /^移除/ }).click();
  check(await rows().first().locator('.chat-images img').getAttribute('src') === originalSource, 'removing current attachment erased the historical image');
  await byId('photo-files').setInputFiles({ name: 'new-image.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
  await page.waitForFunction(() => document.querySelectorAll('#photos .photo-item').length === 1 && !document.querySelector('#send').disabled);
  await byId('question').fill('第三个问题：请看新图片');
  await byId('question').press('Enter');
  await rows().nth(2).locator('.chat-answer').filter({ hasText: '当前回答' }).waitFor();
  check(await rows().count() === 3, 'three turns are not all present');
  const texts = await rows().locator('.chat-question .chat-message-text').allTextContents();
  check(JSON.stringify(texts) === JSON.stringify([firstQuestion, '再说明一下右边有什么', '第三个问题：请看新图片']), 'question ordering changed');
  const imageSources = await rows().locator('.chat-images img').evaluateAll(images => images.map(img => img.src));
  check(imageSources[0] === originalSource && imageSources.at(-1) !== originalSource, 'image snapshots do not follow each turn');
  for (let i = 0; i < 3; i++) check(await rows().nth(i).locator('.chat-answer').isVisible(), `turn ${i + 1} requires opening old history`);
  await rows().first().locator('.source-excerpt > summary').click();
  check(await rows().first().locator('.chat-evidence').innerText().then(text => text.includes(firstQuestion)), 'first evidence was replaced with a later source');
  check(await byId('desktop-query-evidence').isVisible() && await byId('desktop-query-next').isHidden(), 'actions must match available evidence and next steps');
  checks.push({ consecutive_turns: 3, history_visible: true, image_snapshots: true, focus_preserved: true, old_evidence_preserved: true });

  const originalImageButton = rows().first().locator('.chat-images button').first();
  await originalImageButton.click();
  await byId('chat-image-dialog').waitFor();
  check(await byId('chat-image-full').getAttribute('src') === originalSource, 'zoom opened a different/current image');
  await byId('chat-image-close').click();
  check(await originalImageButton.evaluate(node => document.activeElement === node), 'image dialog did not return focus');

  await byId('question').fill('请测试失败重试'); await byId('send').click();
  await rows().nth(3).locator('.chat-retry').waitFor();
  check(await rows().count() === 4, 'failed user message missing or duplicated');
  await rows().nth(3).locator('.chat-retry').click();
  await rows().nth(3).locator('.chat-answer').filter({ hasText: '当前回答' }).waitFor();
  check(await rows().count() === 4, 'retry appended a duplicate user message');
  check(requests.filter(body => body.text === '请测试失败重试').length === 2, 'retry did not reuse failed request');
  checks.push({ retry_same_bubble: true, historical_image_dialog: true });

  const waiting = new Promise(resolve => { waitingReceived = resolve; });
  await byId('question').fill('等待中的问题'); await byId('send').click();
  await waiting;
  check(await rows().count() === 5, 'pending user message not visible immediately');
  await byId('stop').click();
  releaseWaiting(); waitingReceived = null;
  await page.waitForFunction(() => document.querySelector('#answer-panel').getAttribute('aria-busy') === 'false');
  await page.waitForTimeout(50); // Let the deliberately late local mock response settle.
  check(!(await byId('desktop-chat').innerText()).includes('这条迟到回答不应显示'), 'cancelled answer appeared');
  check(await byId('question').inputValue() === '等待中的问题', 'cancel removed draft');
  await byId('desktop-new-task').click();
  check(await rows().count() === 0, 'new conversation did not clear the old thread');
  check(await byId('desktop-examples').isVisible(), 'new conversation did not restore examples');
  check(await byId('question').inputValue() === '', 'new conversation did not clear draft');
  checks.push({ pending_visible: true, cancelled_late_reply_ignored: true, reset_clears_thread: true });
  check(errors.length === 0, errors.join('\n'));
  return { checks, submitted_questions: requests.map(body => body.text), errors,
    scope: 'Desktop UI and mocked requests only; no live model, physical audio, real phone keyboard or TalkBack acceptance.' };
}
