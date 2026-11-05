/* Layout/state regression with synthetic camera and mocked answers; no phone claim. */
async page => {
  const report = { scope: 'Chromium mobile emulation, synthetic media, mocked service', cases: [], errors: [] };
  page.on('pageerror', e => report.errors.push(e.message));
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 1280;
      const c = canvas.getContext('2d'); c.fillStyle = '#bec9c1'; c.fillRect(0, 0, 720, 1280);
      c.fillStyle = '#eee5cc'; c.fillRect(110, 290, 500, 650); c.fillStyle = '#252b22';
      c.font = '38px sans-serif'; c.fillText('面包', 180, 440); c.fillText('保质期：12个月', 180, 540);
      c.fillText('生产日期：2026-10-01', 140, 640);
      const stream = canvas.captureStream(2); setInterval(() => c.fillRect(0, 0, 1, 1), 500); return stream;
    };
  });
  let latestInput;
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/visual', route => route.fulfill({ json: { has_content: true, text: '面包\n保质期：12个月\n生产日期：2026-10-01\n配料：小麦粉、水。'.repeat(5) } }));
  await page.route('**/task/turn', route => {
    const input = latestInput = route.request().postDataJSON();
    return route.fulfill({ json: { state: { id: 'mobile-test', revision: 1, status: 'active', domain: 'general', goal: '看当前图片' },
      answer: '这是当前这张图片中的面包。包装上的文字可以用读文字查看。'.repeat(6), speech: '这是面包。', evidence: [], missing: [], changes: [], warnings: [], next_steps: [] } });
  });
  const visible = id => page.locator('#' + id).isVisible();
  const currentOnly = async owner => {
    check(await visible('answer') === (owner === 'task'), 'task answer visibility');
    check(await visible('quick-result') === (owner === 'quick'), 'quick answer visibility');
    for (const id of ['task-panel', 'materials-panel', 'result-options', 'question-echo', 'history-panel']) check(!await visible(id), id + ' must stay off look screen');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'horizontal overflow');
  };
  for (const [width, height] of [[390, 844], [320, 568], [430, 932], [780, 390]]) {
    await page.setViewportSize({ width, height }); await page.reload();
    await page.locator('#open-camera').click();
    await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
    const frame = await page.locator('#camera-video').boundingBox();
    if (height > 480) check(frame.x === 0 && frame.y === 0 && Math.abs(frame.height - height) < 2 && Math.abs(frame.width - width) < 2, 'camera must fill viewport');
    await page.locator('#quick-read').click(); await page.locator('#quick-result').waitFor();
    await currentOnly('quick');
    const overlap = await page.evaluate(() => {
      const a = document.querySelector('#answer-panel').getBoundingClientRect(), d = document.querySelector('#interaction-dock').getBoundingClientRect();
      return { answerBottom: a.bottom, dockTop: d.top };
    });
    if (height > 480) check(overlap.answerBottom <= overlap.dockTop, 'answer overlaps dock');
    await page.screenshot({ path: `output/playwright/rc6-read-${width}.png` });
    await page.locator('#quick-expand').click(); check(await visible('answer-dialog'), 'full reading text must open');
    check((await page.locator('#answer-dialog-text').innerText()).length > 80, 'full text is not truncated');
    await page.locator('#answer-dialog-close').click();
    check(await page.locator('#quick-expand').evaluate(el => el === document.activeElement), 'dialog returns focus');
    await page.locator('#photo-files').setInputFiles('docs/validation-pack/assets/m03.png');
    await page.locator('#status').filter({ hasText: '照片已添加' }).waitFor(); await currentOnly('none');
    const retake = await page.locator('#open-camera').boundingBox();
    check(retake.height <= 80, 'retake must be a button, not a stretched column');
    await page.locator('#type-question').click(); await page.locator('#question').fill('这是什么');
    await page.locator('#send').click(); await page.locator('#answer').waitFor(); await currentOnly('task');
    check(latestInput.images.length === 1, 'uploaded current image sent');
    await page.locator('#photo-files').setInputFiles('docs/validation-pack/assets/m03.png');
    await page.locator('#status').filter({ hasText: '照片已添加' }).waitFor(); await currentOnly('none');
    await page.locator('#type-question').click(); await page.locator('#question').fill('新图是什么');
    await page.locator('#send').click(); await page.locator('#answer').waitFor();
    check(latestInput.state === null && latestInput.images.length === 1, 'new image must start fresh current material');
    await currentOnly('task');
    await page.screenshot({ path: `output/playwright/rc6-answer-${width}.png` });
    await page.locator('#answer-expand').click(); await page.locator('#answer-dialog-close').click();
    await page.locator('#more').click(); check(await visible('open-saved'), 'saved lists remain in More');
    await page.locator('#open-saved').click(); check(await visible('saved-dialog'), 'saved dialog opens from More');
    await page.locator('#close-saved').click();
    report.cases.push({ width, height, camera: frame, overlap, currentImage: latestInput.images[0].id, passed: true });
  }
  return report;
}
