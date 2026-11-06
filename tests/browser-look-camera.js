/* Synthetic preview and permission events; no model calls or physical-phone claim. */
async page => {
  const report = { scope: 'Chromium synthetic camera / permissions / lifecycle, no cloud calls', checks: [], errors: [] };
  const base = new URL('/', page.url()).href;
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  async function scenario(name, width, mode, run) {
    const context = await page.context().browser().newContext({ viewport: { width, height: 844 } });
    const target = await context.newPage(); let queries = 0;
    target.on('pageerror', error => report.errors.push(error.message));
    await target.addInitScript(mode => {
      localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false }));
      window.confirm = () => true;
      let visibility = 'visible';
      Object.defineProperty(document, 'visibilityState', { get: () => visibility });
      const qa = window.cameraQA = { calls: 0, stopped: 0, mode, constraints: [] };
      qa.visibility = value => { visibility = value; document.dispatchEvent(new Event('visibilitychange')); };
      const create = () => {
        const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 1280;
        const pen = canvas.getContext('2d'); pen.fillStyle = '#000000'; pen.fillRect(0, 0, 720, 1280);
        pen.fillStyle = '#2462a6'; pen.fillRect(220, 480, 280, 360);
        const stream = canvas.captureStream(2);
        for (const track of stream.getTracks()) { const stop = track.stop.bind(track); track.stop = () => { qa.stopped++; stop(); }; }
        return stream;
      };
      navigator.mediaDevices.getUserMedia = async constraints => {
        qa.calls++; qa.constraints.push(constraints);
        if (qa.mode === 'denied') throw new DOMException('Denied', 'NotAllowedError');
        if (qa.mode === 'pending') return new Promise(resolve => { qa.resolve = () => resolve(create()); });
        return create();
      };
      if (mode === 'enumeration-pending') navigator.mediaDevices.enumerateDevices = () => new Promise(() => {});
    }, mode);
    await target.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
    await target.route('**/task/visual', route => { queries++; return route.fulfill({ json: { has_content: true, text: '桌上有一个蓝色杯子。' } }); });
    try {
      await target.goto(base); await run(target, () => queries);
      report.checks.push({ name, passed: true });
    } catch (error) {
      report.checks.push({ name, passed: false, error: String(error) });
      await target.screenshot({ path: `output/playwright/look-camera-${name}-failure.png` });
    } finally { await context.close(); }
  }
  const preview = target => target.waitForFunction(() => document.getElementById('camera-video').videoWidth > 0 && !document.getElementById('camera-video').hidden, null, { timeout: 6000 });
  await scenario('mobile-lifecycle', 390, 'allowed', async (target, queries) => {
    await preview(target);
    check(await target.evaluate(() => cameraQA.calls === 1 && cameraQA.constraints[0].audio === false), 'One automatic camera-only request');
    check(queries() === 0, 'Preview must not trigger analysis');
    check(await target.locator('#close-camera').isHidden(), 'No close-camera button on mobile look');
    const style = await target.evaluate(() => ({ background: getComputedStyle(document.body).backgroundColor, fit: getComputedStyle(document.getElementById('camera-video')).objectFit, box: document.getElementById('camera-video').getBoundingClientRect().toJSON() }));
    check(style.background === 'rgb(247, 242, 234)', 'Look paper matches other scenes');
    const nav = await target.locator('.scene-nav').evaluate(el => getComputedStyle(el, '::before').backgroundColor);
    check(nav === 'rgb(247, 242, 234)', 'Light navigation stays opaque over a black camera frame');
    check(style.fit === 'cover' && Math.abs(style.box.width - 390) < 2 && Math.abs(style.box.height - 844) < 2, 'Camera still fills viewport');
    await target.locator('#quick-describe').click(); await target.locator('.chat-answer-text').filter({ hasText: '蓝色杯子' }).waitFor();
    await target.locator('#quick-describe').focus();
    await target.evaluate(() => cameraQA.visibility('hidden'));
    check(await target.evaluate(() => cameraQA.stopped > 0), 'Hidden page releases camera');
    await target.evaluate(() => cameraQA.visibility('visible')); await preview(target);
    check(await target.evaluate(() => cameraQA.calls === 2 && document.activeElement.id === 'quick-describe'), 'Resume once without stealing focus');
    check(await target.locator('.chat-answer-text').count() === 1, 'Automatic resume preserves answer');
    await target.screenshot({ path: 'output/playwright/look-camera-light-live.png' });
    await target.locator('#scene-travel').click();
    check(await target.locator('#camera-video').isHidden(), 'Leaving look closes preview');
    await target.locator('#scene-look').click(); await preview(target);
  });
  await scenario('permission-retry', 390, 'denied', async target => {
    await target.waitForFunction(() => cameraQA.calls === 1 && !document.body.classList.contains('camera-pending'));
    check(await target.locator('#open-camera').isVisible(), 'Permission error retains retry');
    await target.evaluate(() => { cameraQA.visibility('hidden'); cameraQA.visibility('visible'); });
    await target.waitForTimeout(150);
    check(await target.evaluate(() => cameraQA.calls === 1), 'Permission denied must not auto-loop');
    await target.screenshot({ path: 'output/playwright/look-camera-light-fallback.png' });
    await target.evaluate(() => { cameraQA.mode = 'allowed'; });
    await target.locator('#open-camera').click(); await preview(target);
  });
  await scenario('late-permission', 390, 'pending', async target => {
    await target.waitForFunction(() => cameraQA.calls === 1);
    await target.locator('#scene-travel').click();
    await target.evaluate(() => cameraQA.resolve()); await target.waitForTimeout(150);
    check(await target.evaluate(() => cameraQA.stopped === 1 && document.body.dataset.scene === 'travel'), 'Late stream is released after leaving');
    check(await target.locator('#camera-video').isHidden(), 'Late stream cannot restore preview');
  });
  await scenario('enumeration-pending', 390, 'enumeration-pending', async target => {
    await preview(target);
    check(await target.evaluate(() => cameraQA.calls === 1 && cameraQA.stopped === 0), 'Already granted stream is shown without a second permission request');
  });
  await scenario('stalled-start-retry', 390, 'pending', async target => {
    const open = target.locator('#open-camera');
    await target.waitForFunction(() => cameraQA.calls === 1 && document.getElementById('open-camera').disabled);
    await target.waitForFunction(() => !document.getElementById('open-camera').disabled, null, { timeout: 20000 });
    check(await target.evaluate(() => cameraQA.calls === 1), 'A slow camera must not trigger repeated permission prompts');
    await target.evaluate(() => { cameraQA.mode = 'allowed'; });
    await open.click(); await preview(target);
    await target.evaluate(() => cameraQA.resolve());
    await target.waitForFunction(() => cameraQA.stopped === 1);
    check(await target.locator('#camera-video').isVisible(), 'Late first permission result cannot replace or stop the new preview');
  });
  await scenario('photo-priority', 390, 'allowed', async target => {
    await preview(target);
    await target.locator('#photo-files').setInputFiles('docs/validation-pack/assets/m03.png');
    await target.locator('#camera-still').waitFor();
    const calls = await target.evaluate(() => cameraQA.calls);
    await target.evaluate(() => { cameraQA.visibility('hidden'); cameraQA.visibility('visible'); });
    await target.waitForTimeout(150);
    check(await target.evaluate(expected => cameraQA.calls === expected, calls), 'Resume cannot replace uploaded photo');
    check(await target.locator('#camera-still').isVisible(), 'Uploaded photo stays selected');
    check(await target.locator('#open-camera').textContent() === '返回取景', 'Photo offers return-to-preview action');
    await target.locator('#open-camera').click(); await preview(target);
  });
  await scenario('desktop-manual', 1280, 'allowed', async target => {
    await target.locator('#scene-look').waitFor(); await target.waitForTimeout(150);
    check(await target.evaluate(() => cameraQA.calls === 0), 'Desktop keeps manual camera');
    await target.locator('#desktop-camera').click(); await preview(target);
    check(await target.locator('#close-camera').isVisible(), 'Desktop manual close remains available');
  });
  report.passed = report.checks.every(item => item.passed) && report.errors.length === 0;
  return report;
}
