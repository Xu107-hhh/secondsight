/* Playwright CLI run-code fixture. All API replies are mocked.
   Viewport resizing exercises layout only, not an actual phone keyboard or TalkBack. */
async (page) => {
  page.setDefaultTimeout(15000);
  const entry = page.url(), errors = [], submissions = [], checks = [];
  const byId = id => page.locator(`#${id}`);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: true } }));
  for (const endpoint of ['asr', 'tts?*', 'task/visual', 'realtime/session']) {
    await page.route(`**/${endpoint}`, route => route.fulfill({ status: 503, json: { error: 'Not used in this composer fixture' } }));
  }
  await page.route('**/task/turn', async route => {
    const body = route.request().postDataJSON(); submissions.push(body);
    if (body.text.includes('失败恢复')) {
      await route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } }); return;
    }
    await route.fulfill({ json: {
      state: { id: 'inline-composer', revision: submissions.length, status: 'active', domain: 'aid', goal: '输入测试' },
      answer: '测试回答：请补充所选套餐，核对是否包含朗读功能。', speech: '测试回答。',
      missing: [], next_steps: [], changes: [], warnings: [], evidence: [],
    } });
  });
  await page.addInitScript(() => {
    const font = new URL(location.href).searchParams.has('fixture-large-text') ? 'largest' : 'normal';
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font, rate: 1 }));
  });
  const ready = async (width, height, largeText = false) => {
    const url = new URL(entry);
    if (largeText) url.searchParams.set('fixture-large-text', '1');
    await page.setViewportSize({ width, height }); await page.goto(url.href);
    await byId('health-status').filter({ hasText: '服务连接正常' }).waitFor({ state: 'attached' });
  };
  const visibleAction = async (hasText, label) => {
    check(await byId(hasText ? 'send' : 'composer-mic').isVisible(), `${label}: expected action hidden`);
    check(await byId(hasText ? 'composer-mic' : 'send').isHidden(), `${label}: microphone and send displayed together`);
  };
  const reachable = async id => {
    const item = byId(id); await item.scrollIntoViewIfNeeded();
    const box = await item.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom,
        hit: node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)), viewport: innerHeight };
    });
    check(box.width >= 48 && box.height >= 48 && box.top >= 0 && box.bottom <= box.viewport + 1 && box.hit,
      `${id}: too small, offscreen or covered ${JSON.stringify(box)}`);
  };
  const noOverflow = async label => check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: horizontal overflow`);
  const materialFormCollapsed = async label => {
    check(!await byId('materials-panel').evaluate(node => node.open), `${label}: materials expanded on text entry`);
    check(await byId('task-form').isHidden(), `${label}: legacy form exposed on text entry`);
  };

  for (const [width, height, largeText] of [[390, 844, true], [390, 450, false]]) {
    await ready(width, height, largeText);
    const layout = await page.evaluate(() => ({
      largeText: document.body.classList.contains('large-text'),
      cameraBottom: document.querySelector('#open-camera').getBoundingClientRect().bottom,
      dockTop: document.querySelector('.interaction-dock').getBoundingClientRect().top,
      desktopResetVisible: document.querySelector('#desktop-new-task').getClientRects().length > 0,
    }));
    check(layout.largeText === largeText, 'startup did not apply the requested font preference');
    check(!layout.desktopResetVisible, `${width}x${height}: desktop reset overlaps phone navigation`);
    check(layout.cameraBottom <= layout.dockTop, `${width}x${height}: camera start overlaps the voice dock`);
    await noOverflow(`startup ${width}x${height}`);
    checks.push({ width, height, largeText, startupNoOverlap: true });
  }

  for (const [width, height] of [[390, 844], [320, 568]]) {
    await ready(width, height);
    for (const scene of ['look', 'aid', 'travel']) {
      await byId(`scene-${scene}`).click(); await byId('type-question').click();
      check(await byId('question').evaluate(node => document.activeElement === node), `${scene}: text entry did not focus the field`);
      check(await byId('question').getAttribute('placeholder') === '请输入消息…', `${scene}: placeholder changed with scene`);
      await visibleAction(false, `${scene} empty`); await materialFormCollapsed(scene);
      const draft = scene === 'travel' ? '高铁还有 4 小时，怎么申请引导？' : '我想了解助视器 Snow 12。';
      await byId('question').fill(draft); await visibleAction(true, `${scene} draft`);
      await reachable('send'); await noOverflow(`${width} ${scene}`);
      await byId('question').fill(''); await visibleAction(false, `${scene} cleared`); await reachable('composer-mic');
      await byId('close-editor').click();
      checks.push({ width, height, scene, empty_mic_text_send_clear_mic: true, material_form_collapsed: true });
    }
  }

  await ready(390, 844); await byId('type-question').click();
  await page.evaluate(() => {
    window.composerStatusChanges = [];
    new MutationObserver(() => window.composerStatusChanges.push(document.getElementById('status').textContent))
      .observe(document.getElementById('status'), { childList: true, subtree: true, characterData: true });
  });
  for (const text of ['助', '助视', '助视器']) await byId('question').fill(text);
  const statusChanges = await page.evaluate(() => window.composerStatusChanges);
  check(!statusChanges.some(text => text.includes('输入已更新')), 'typing repeats the old live status message');
  const beforeComposition = submissions.length;
  await byId('question').dispatchEvent('compositionstart', { data: '' });
  await byId('question').dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await byId('question').dispatchEvent('compositionend', { data: '助视器' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(submissions.length === beforeComposition, 'IME candidate confirmation sent a request');
  await byId('question').fill('助视器 Snow 12 有朗读吗？'); await byId('send').click();
  await byId('answer-text').filter({ hasText: '测试回答' }).waitFor();
  check(submissions.length === beforeComposition + 1, 'explicit send did not create exactly one request');
  check(submissions.at(-1).text === '助视器 Snow 12 有朗读吗？', 'submitted text differs from draft');
  checks.push({ ime_candidate_not_sent: true, explicit_send_once: true, typing_status_changes: statusChanges });

  await ready(390, 844); await byId('scene-aid').click();
  // A deterministic local fixture image, created in-page and passed through the real file input.
  await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 100;
    const context = canvas.getContext('2d'); context.fillStyle = 'white'; context.fillRect(0, 0, 160, 100);
    context.fillStyle = 'black'; context.font = '24px sans-serif'; context.fillText('Snow 12', 12, 50);
    const raw = atob(canvas.toDataURL('image/png').split(',')[1]);
    const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
    const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'composer-fixture.png', { type: 'image/png' }));
    const input = document.getElementById('photo-files'); input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await byId('status').filter({ hasText: '照片已添加' }).waitFor({ state: 'attached' });
  const originalPhoto = await byId('photos').locator('img').getAttribute('src');
  await byId('type-question').click(); await byId('question').fill('失败恢复：这台的所选套餐包含朗读吗？');
  await materialFormCollapsed('attached image typing');
  check(await byId('attachment-summary').isVisible(), 'attached photo has no compact entry');
  await byId('send').click(); await byId('error-panel').waitFor();
  check(await byId('question').inputValue() === '失败恢复：这台的所选套餐包含朗读吗？', 'failed request lost draft');
  check(await byId('photos').locator('img').getAttribute('src') === originalPhoto, 'failed request lost photo');
  check(submissions.at(-1).images.length === 1, 'attached photo not submitted');
  await visibleAction(true, 'failed draft');
  await byId('close-editor').click(); await byId('type-question').click();
  check(await byId('question').inputValue() === '失败恢复：这台的所选套餐包含朗读吗？', 'closing and reopening text lost draft');
  check(await byId('question').evaluate(node => document.activeElement === node), 'reopened input did not receive focus');
  for (const [width, height] of [[390, 380], [844, 390], [390, 844]]) {
    await page.setViewportSize({ width, height });
    check(await byId('question').inputValue() === '失败恢复：这台的所选套餐包含朗读吗？', 'resize lost draft');
    check(await byId('photos').locator('img').getAttribute('src') === originalPhoto, 'resize lost photo');
    await reachable('send'); await noOverflow(`resized input ${width}x${height}`);
  }
  checks.push({ failure_preserves_draft_photo: true, viewport_resize_preserves_draft_photo: true,
    keyboard_scope: 'Viewport-size simulation only; no real soft keyboard.' });

  await ready(1440, 900);
  check(await byId('desktop-new-task').isVisible(), 'desktop new-conversation control was hidden');
  check(await byId('question').isVisible(), 'desktop input is not visible by default');
  check(await byId('close-editor').isHidden(), 'mobile voice-return control must not overlay the desktop input');
  await visibleAction(false, 'desktop empty');
  await byId('question').fill('电脑端输入'); await visibleAction(true, 'desktop draft'); await reachable('send');
  check(await byId('send').evaluate(node => node.form?.id === 'task-form'), 'send is not associated with the existing task form');
  const beforeDesktopSend = submissions.length;
  await byId('question').press('Shift+Enter');
  check((await byId('question').inputValue()).includes('\n'), 'Shift+Enter did not insert a newline');
  check(submissions.length === beforeDesktopSend, 'Shift+Enter sent the message');
  await byId('question').fill('电脑键盘发送'); await byId('question').press('Enter');
  await page.locator('#desktop-chat .chat-answer').filter({ hasText: '测试回答' }).waitFor();
  check(submissions.length === beforeDesktopSend + 1 && submissions.at(-1).text === '电脑键盘发送', 'desktop Enter did not send exactly once');
  await byId('question').fill(''); await visibleAction(false, 'desktop cleared'); await noOverflow('desktop');
  check(!errors.length, errors.join('\n'));
  return { checks, desktop_always_visible_input: true, submitted_questions: submissions.map(body => body.text), errors,
    scope: 'Mocked composer behavior and viewport layout; not real model, microphone transcription, phone keyboard or TalkBack acceptance.' };
}
