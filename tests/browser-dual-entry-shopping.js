/* Controlled replies verify automatic routing, continuity and retry, not model quality. */
async (page, { outputDir = 'outputs/browser-checks' } = {}) => {
  const errors = [], requests = [];
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, rate: 1, font: 'normal' })));
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  let failedOnce = false, taskCount = 0;
  await page.route('**/task/turn', async route => {
    const input = route.request().postDataJSON();
    requests.push(input);
    if (input.text === '我主要在家听纸质书' && !failedOnce) {
      failedOnce = true;
      await route.fulfill({ status: 503, json: { detail: '受控连接失败，请重试。' } });
      return;
    }
    const id = input.state?.id || `dual-entry-${++taskCount}`;
    const revision = (input.state?.revision || 0) + 1;
    const entry = input.images.length || input.state?.shopping?.objects?.length ? 'product' : 'needs';
    const needs = [...(input.state?.shopping?.needs || [])];
    if (input.text === '我主要在家听纸质书') needs.push({ key: 'goal', value: '在家听纸质书', quote: input.text });
    const objects = input.images.length ? [{ id: 'A', category: 'unknown', identity: null, image_refs: [], experiences: [], seller_claims: [], details: [], observations: [] }] : input.state?.shopping?.objects || [];
    const question = input.text === '我会用实体按键' ? '你通常会连续使用多久？'
      : revision === 1 ? '你最希望辅具帮你完成什么事？' : objects.length ? '你通常怎样操作这件商品？' : '你希望通过什么方式导入内容？';
    const shopping = { active: true, dialogue_enabled: true, entry_mode: entry, category: objects.length ? 'unknown' : 'audio_player', needs,
      action_constraints: [], objects, current_object_id: objects.length ? 'A' : null, clarifications: [] };
    const state = { id, revision, status: 'active', domain: 'aid', category: shopping.category, goal: '视障辅具选购', facts: [], shopping };
    await route.fulfill({ json: { state, answer: question, speech: question, evidence: [], missing: [], next_steps: [question], changes: [], warnings: [], comparisons: [] } });
  });

  const submit = async action => {
    const response = page.waitForResponse(reply => reply.url().endsWith('/task/turn'));
    await action();
    await response;
    await page.locator('#send').waitFor({ state: 'attached' });
    await page.waitForFunction(() => !document.getElementById('send').disabled);
  };
  const send = async text => {
    await page.locator('#question').fill(text);
    await submit(() => page.locator('#send').click());
  };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.locator('#scene-aid').click();
  check(await page.locator('#aid-entry-panel').count() === 0, 'manual branch selector remains');
  await send('我想买听书机，还没有具体商品');
  check(requests[0].scene === 'aid' && requests[0].shopping_entry === undefined, 'frontend must not select a branch');
  check(requests[0].state === null && requests[0].images.length === 0, 'needs entry requires or invents product material');
  await page.locator('#desktop-chat .chat-answer .chat-message-text').filter({ hasText: '你最希望辅具帮你完成什么事' }).waitFor();

  await send('我主要在家听纸质书');
  await page.locator('#desktop-chat .chat-retry').last().waitFor();
  await submit(() => page.locator('#desktop-chat .chat-retry').last().click());
  check(JSON.stringify(requests[1]) === JSON.stringify(requests[2]), 'retry changed the entry or original task');
  check(requests[2].shopping_entry === undefined, 'follow-up lost needs entry');
  await page.locator('#desktop-chat .chat-answer .chat-message-text').filter({ hasText: '导入内容' }).waitFor();

  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGP8//8/AwMDEwMYAAAkBgMBXaJOiAAAAABJRU5ErkJggg==', 'base64');
  await page.locator('#photo-files').setInputFiles({ name: 'candidate.png', mimeType: 'image/png', buffer: image });
  await page.locator('#photos img').waitFor({ state: 'attached' });
  await page.waitForFunction(() => !document.getElementById('send').disabled);
  await page.locator('#question').fill('');
  await submit(() => page.locator('#send').click());
  const product = requests.at(-1);
  check(product.shopping_entry === undefined && product.scene === 'aid', 'product entry lost its context');
  check(product.images.length === 1 && product.text.trim(), 'photo-only product entry did not submit the material');
  check(product.state?.id === requests[2].state.id && product.state.shopping.needs[0]?.value === '在家听纸质书', 'switching entry discarded the existing need');

  await send('我会用实体按键');
  check(requests.at(-1).shopping_entry === undefined, 'product follow-up lost its entry');
  check(requests.at(-1).state.shopping.objects.length === 1, 'candidate disappeared on follow-up');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.activeElement?.blur());
    await page.locator('#camera-home #camera-still').waitFor({ state: 'visible' });
    check(await page.locator('#camera-home #open-camera').isVisible(), 'return to the camera is unavailable on mobile');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile entry layout overflows');
    await page.screenshot({ path: `${outputDir}/dual-entry-shopping-${width}.png`, fullPage: true });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#desktop-new-task').click();
  check(await page.locator('#desktop-chat .chat-turn').count() === 0, 'new task retained messages');
  check(await page.locator('#photos img').count() === 0, 'new task retained product photos');
  await send('想了解听书设备');
  check(requests.at(-1).state === null && requests.at(-1).shopping_entry === undefined, 'new task retained the old entry');
  check(requests.at(-1).scene === 'aid', 'ordinary aid input lost its scene');
  await page.locator('#scene-look').click();
  await send('看看杯子是什么颜色');
  check(requests.at(-1).scene === 'look' && requests.at(-1).shopping_entry === undefined, 'visual task retained the purchase entry');
  check(errors.length === 0, errors.join('\n'));
  return { kind: 'controlled dual-entry browser integration', requests: requests.length, needOnly: true, manualSelectorRemoved: true,
    photoOnlyProduct: true, entrySwitchPreservedTask: true, retryIdentical: true, newTaskCleared: true, mobileWidths: [320, 390], errors };
}
