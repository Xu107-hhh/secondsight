/* Same-origin dual preview, synthetic camera and one mocked visual answer. */
async page => {
  const report = { scope: 'Dual preview and mobile viewport emulation; no cloud calls', checks: [], errors: [] };
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false }));
    window.confirm = () => true;
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 1280;
      const context = canvas.getContext('2d'); context.fillStyle = '#849d91'; context.fillRect(0, 0, 720, 1280);
      return canvas.captureStream(2);
    };
  });
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/visual', route => route.fulfill({ json: { has_content: true, text: '桌上有一个杯子。' } }));
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto(new URL('/preview.html', page.url()).href);
  const app = page.frameLocator('#app');
  const check = (ok, text) => { if (!ok) throw new Error(text); };
  const retired = ['more-camera-switch', 'more-tap', 'more-upload', 'more-text', 'more-capture', 'more-observe'];
  const buttons = () => app.locator('#more-dialog .more-options button').evaluateAll(items => items.filter(el => el.getClientRects().length).map(el => el.textContent.trim()));
  async function menu(expected) {
    await app.locator('#more').click();
    const actual = await buttons();
    check(actual.length === expected.length && expected.every(text => actual.includes(text)), 'Unexpected menu: ' + actual.join(', '));
    await app.locator('#close-more').click();
    check(await app.locator('#more').evaluate(el => el === document.activeElement), 'Close returns focus to More');
    return actual;
  }
  await app.locator('#camera-video').waitFor();
  for (const id of retired) check(await app.locator('#' + id).count() === 0, id + ' must be removed');
  for (const mode of ['手机端', '网页端']) {
    await page.getByRole('button', { name: mode, exact: true }).click();
    await page.waitForFunction(width => document.getElementById('app').contentWindow.innerWidth === width, mode === '手机端' ? 390 : 1280);
    check(await app.locator('body').getAttribute('data-scene') === 'look', 'Preview preserves current scene');
    await menu(['阅读与语音设置']);
    await app.locator('#more').click();
    await page.screenshot({ path: mode === '手机端' ? 'output/playwright/compact-menu-phone-options.png' : 'output/playwright/compact-menu-desktop-options.png' });
    await app.locator('#more-settings').click();
    check(await app.locator('#settings-dialog').isVisible(), 'Reading settings remain accessible');
    await app.locator('#close-settings').click();
    check(await app.locator('#more').evaluate(el => el === document.activeElement), 'Settings returns focus to More');
    report.checks.push({ mode, initialMenu: ['阅读与语音设置'], focusReturn: true });
  }
  await page.getByRole('button', { name: '手机端', exact: true }).click();
  await app.locator('#quick-describe').click();
  await app.locator('.chat-answer-text').filter({ hasText: '桌上有一个杯子。' }).waitFor();
  await menu(['重听上一条', '阅读与语音设置', '新对话']);
  const dock = await app.locator('#interaction-dock').evaluate(el => getComputedStyle(el).backgroundColor);
  check(dock === 'rgba(0, 0, 0, 0)', 'Camera controls must not have a large background rectangle');
  await page.screenshot({ path: 'output/playwright/compact-menu-phone.png' });
  await app.locator('#more').click(); await app.locator('#more-reset').click();
  check(await app.locator('.chat-turn').count() === 0, 'New conversation clears messages');
  await menu(['阅读与语音设置']);
  for (const scene of ['aid', 'travel']) {
    await app.locator('#scene-' + scene).click();
    await menu(['保存的清单', '阅读与语音设置']);
    report.checks.push({ scene, savedEntryRetained: true });
  }
  await app.locator('#scene-look').click();
  await app.locator('body').evaluate(() => { document.body.classList.add('large-text'); document.documentElement.style.setProperty('--font-scale', '2'); });
  await page.locator('#app').evaluate(el => { el.style.width = '320px'; });
  await app.locator('#more').click();
  check(await app.locator('body').evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '320px large text horizontal overflow');
  check((await buttons()).length === 1, 'Large text menu stays compact');
  await page.screenshot({ path: 'output/playwright/compact-menu-large.png' });
  report.checks.push({ dynamicReplayAndReset: true, transparentDock: true, narrowLargeText: true });
  report.passed = report.errors.length === 0;
  return report;
}
