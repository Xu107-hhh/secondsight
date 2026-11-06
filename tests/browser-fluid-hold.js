/* Real Chromium touch dispatch; synthetic media and service responses. */
async page => {
  const report = { checks: [], errors: [], events: [] };
  page.on('pageerror', e => report.errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false }));
    window.holdEvents = [];
    const media = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!constraints.video) return media(constraints);
      const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 1280;
      const pen = canvas.getContext('2d'); pen.fillStyle = '#c7b69d'; pen.fillRect(0, 0, 720, 1280);
      return canvas.captureStream(2);
    };
    for (const name of ['pointerdown', 'gotpointercapture', 'lostpointercapture', 'pointercancel', 'pointerup']) {
      document.addEventListener(name, e => window.holdEvents.push({ type: name, target: e.target.id || e.target.tagName, label: document.querySelector('#mic-label')?.textContent }), true);
    }
    // Isolate the original button event issue from cloud/network conditions.
    Object.defineProperty(window, 'SecondSightSpeech', { configurable: true, get: () => undefined, set() {} });
  });
  let requests = 0;
  await page.route('**/asr', r => r.fulfill({ json: { text: '看看眼前的物品' } }));
  await page.route('**/task/turn', r => {
    requests++;
    return r.fulfill({ json: { state: { id: 'hold', revision: requests, status: 'active', domain: 'general' }, answer: '桌上有一个物品。', speech: '桌上有一个物品。', evidence: [], changes: [], warnings: [], missing: [], next_steps: [] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('camera-video').videoWidth > 0);
  const touch = await page.context().newCDPSession(page);
  try {
    for (const position of ['center', 'icon', 'edge']) {
      const box = await page.locator('#mic').boundingBox();
      const icon = await page.locator('#mic svg').boundingBox();
      const point = position === 'icon' ? { x: icon.x + icon.width / 2, y: icon.y + icon.height / 2 }
        : { x: box.x + (position === 'center' ? box.width / 2 : 4), y: box.y + box.height / 2 };
      const before = requests;
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await page.waitForTimeout(900);
      const label = await page.locator('#mic-label').textContent();
      report.checks.push({ position, heldLabel: label });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(650);
      report.checks[report.checks.length - 1].requests = requests - before;
      if (!/松开/.test(label)) report.errors.push(position + ': hold was cancelled before release');
      if (requests !== before + 1) report.errors.push(position + ': expected exactly one submitted turn');
    }
  } finally {
    await touch.detach();
    report.events = await page.evaluate(() => window.holdEvents);
  }
  return report;
}
