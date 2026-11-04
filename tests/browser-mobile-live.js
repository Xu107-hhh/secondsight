/* Run with playwright-cli run-code --filename tests/browser-mobile-live.js.
   Open the release origin first. Use the V3 camera and microphone fixtures when
   automating media. This uses real service endpoints and reports first results. */
async (page) => {
  const entry = page.url();
  const results = { entry, environment: '390px Chromium emulation with media fixtures', steps: [], errors: [], platform_errors: [] };
  let app = page.mainFrame();
  const check = (condition, message) => { if (!condition) results.errors.push(message); };
  const byId = id => app.locator(`#${id}`);
  const post = path => page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === path, { timeout: 75000 });
  const requestPaths = [];
  page.on('request', request => {
    if (request.method() === 'POST') requestPaths.push(new URL(request.url()).pathname);
  });
  page.on('pageerror', error => {
    const errors = error.stack?.includes('https://g.alicdn.com/sail-web/maas/') ? results.platform_errors : results.errors;
    errors.push(error.message);
  });
  const upload = async files => {
    await byId('photo-files').setInputFiles(files.map(file => `docs/validation-pack/assets/${file}`));
    await byId('status').filter({ hasText: /照片已添加|已添加.*照片/ }).waitFor({ timeout: 10000 });
  };
  const secondary = async (action, legacy) => {
    if (!await byId('more').isVisible()) { await byId(legacy).click(); return; }
    await byId('more').click();
    await byId(`more-${action}`).click();
  };
  async function turn(label, input) {
    if (input) {
      if (!await byId('question').isVisible()) await secondary('text', 'type-question');
      await byId('question').fill(input);
    }
    const pending = post('/task/turn');
    const start = Date.now();
    await byId('send').click();
    const feedback = await byId('status').innerText();
    const feedbackMs = Date.now() - start;
    const response = await pending;
    const data = await response.json();
    const sent = response.request().postDataJSON();
    results.steps.push({ label, input: sent.text, image_count: sent.images.length,
      focus: sent.focus_image_id, http: response.status(), elapsed_ms: Date.now() - start, feedback, feedback_ms: feedbackMs,
      answer: data.answer || data.detail, sources: data.evidence?.map(item => item.url), retries: 0 });
    check(response.ok(), `${label} HTTP ${response.status()}`);
    if (response.ok()) await byId('answer-text').filter({ hasText: data.answer }).waitFor({ timeout: 10000 });
    return { sent, data };
  }

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences',
      JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 })));
    await page.goto(entry);
    if (new URL(page.url()).hostname.endsWith('modelscope.cn')) {
      await page.frameLocator('iframe[src*=".ms.show"]').first().locator('#camera-home').waitFor({ timeout: 30000 });
      app = page.frames().find(frame => new URL(frame.url()).hostname.endsWith('.ms.show'));
    }
    const health = await app.evaluate(async () => (await fetch('/task/health')).json());
    results.origin = new URL(app.url()).origin;
    results.health = { model: health.model, local_ocr: health.local_ocr };
    const status = byId('status');
    const q = byId('question');
    const video = byId('camera-video');
    check(await byId('camera-home').isVisible(), 'mobile camera home missing');
    check(await app.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile layout overflows');
    check(await video.evaluate(el => !el.srcObject), 'camera started without user action');
    await byId('open-camera').click();
    await app.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
    const started = Date.now();
    await secondary('capture', 'capture');
    await byId('camera-still').waitFor({ state: 'visible' });
    results.steps.push({ label: '定格', feedback: await status.innerText(), elapsed_ms: Date.now() - started });
    check(await video.evaluate(el => !el.srcObject), 'camera track retained after freezing');

    const compact = await byId('more').isVisible();
    const read = post(health.local_ocr ? '/local-ocr' : compact ? '/task/visual' : '/task/turn');
    const readStarted = Date.now();
    await byId(compact ? 'quick-read' : 'read-current').click();
    const readResponse = await read;
    const readResult = await readResponse.json();
    results.steps.push({ label: health.local_ocr ? '本机读字' : '联网读图', http: readResponse.status(),
      elapsed_ms: Date.now() - readStarted, answer: readResult.text || readResult.answer || readResult.detail, retries: 0 });
    check(readResponse.ok(), 'captured frame read failed');

    const turnsBeforeRecording = requestPaths.filter(path => path === '/task/turn').length;
    await byId('mic').press('Space');
    await status.filter({ hasText: '麦克风已就绪' }).waitFor();
    await page.waitForTimeout(5900);
    const speech = post('/asr');
    const speechStarted = Date.now();
    await byId('mic').press('Space');
    const asr = await speech;
    const asrResult = await asr.json();
    if (asr.ok()) await app.waitForFunction(() => document.querySelector('#question').value.length > 0);
    results.steps.push({ label: '合成音频转写', http: asr.status(), elapsed_ms: Date.now() - speechStarted,
      transcript: await q.inputValue(), detail: asrResult.detail, retries: 0 });
    check(asr.ok(), `ASR HTTP ${asr.status()}`);
    check(requestPaths.filter(path => path === '/task/turn').length === turnsBeforeRecording,
      'recording submitted without confirmation');
    if (await byId('apply-suggestion').isVisible()) {
      const original = await q.inputValue();
      await byId('apply-suggestion').click();
      results.steps.push({ label: '用户采用转写建议', original, corrected: await q.inputValue() });
      await byId('restore-transcript').click();
      check(await q.inputValue() === original, 'correction lost original transcript');
    }
    const asked = await turn('确认转写后问同一张图', '这款助视器是 Snow 12 吗？请根据照片说出型号和机身重量。');
    check(asked.sent.images.length === 1 && asked.sent.focus_image_id === asked.sent.images[0].id,
      'edited question lost current image');
    if (asked.data.answer) {
      const playback = post('/tts');
      await byId('relisten').click();
      const audio = await playback;
      results.steps.push({ label: '重听回答', http: audio.status(), bytes: (await audio.body()).length });
      check(audio.ok(), 'cloud playback failed');
      if (await byId('stop-speech').isVisible()) await byId('stop-speech').click();
      else if (await byId('stop').isVisible()) await byId('stop').click();
      check(await byId('answer').isVisible(), 'stop removed the answer');
    }

    await secondary('reset', 'new-task');
    await byId('scene-aid').click();
    await upload(['m02.webp']);
    const first = await turn('Snow 12 先问', '我想买这台 Snow 12 看纸质书。到手就能把文字读给我听吗？');
    check(/卖家|商家|店铺/.test(first.data.answer || ''), 'Snow 12 response missed seller verification');
    await upload(['m03.png']);
    await turn('Snow 12 补厂商页', '这页是商家给的厂商手册。能确认我买到的这一台开通朗读了吗？我怎么问卖家？');
    await upload(['m04.png', 'm05.png']);
    const swapped = await turn('换成 Luna 6', '我换成 Luna 6 了。按新照片核对型号、屏幕、机身重量和标称续航。');
    check(/luna\s*6/i.test(swapped.data.answer || ''), 'aid swap failed to identify Luna 6');

    await byId('new-task').click();
    await byId('scene-travel').click();
    check(await video.evaluate(el => !el.srcObject), 'travel has an active camera');
    const rail = [
      ['24小时', /线上/], ['4小时', /乘车站.*现场|现场.*乘车站/],
      ['6小时5分钟', /线上/], ['6小时', /线上/], ['5小时55分钟', /现场/],
      ['60分钟', /现场/], ['59分钟', /时限已过|超过.*时限|联系.*站|咨询.*站/],
    ];
    for (const [remaining, expected] of rail) {
      const checked = await turn(`铁路 ${remaining}`, `我是低视力高铁乘客，已有车票，距离发车${remaining}，怎么申请进站引导？`);
      check(expected.test(checked.data.answer || ''), `rail channel missing at ${remaining}`);
      check(checked.data.evidence?.some(source => source.url?.includes('12306.cn')), `rail citation missing at ${remaining}`);
    }
  } catch (error) {
    results.errors.push(error.message);
  }
  return results;
}
