/* Playwright CLI run-code fixture. Open the V3.1 origin with a fake camera. */
async (page) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const entry = page.url();
  const measurements = [];
  const answer = '这张说明页写有型号、屏幕尺寸和使用距离。请核对包装标注的实际型号，再确认所选配置是否带有朗读功能。';
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false })));
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/visual', route => route.fulfill({ json: { text: answer, has_content: true } }));
  await page.route('**/task/turn', route => route.fulfill({ json: {
    state: { id: 'layout-test', revision: 1, status: 'active', domain: 'general', goal: '查看说明' },
    answer, speech: answer, evidence: [], changes: [], warnings: [], missing: [], next_steps: [],
  } }));
  for (const [width, height] of [[320, 568], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto(entry);
    const size = await page.evaluate(() => {
      const camera = document.querySelector('#camera-home .camera-stage').getBoundingClientRect();
      const shortcuts = Array.from(document.querySelectorAll('.interaction-dock button'))
        .filter(button => button.getClientRects().length).map(button => button.id);
      return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
        cameraRatio: (camera.width * camera.height) / (innerWidth * innerHeight),
        targets: shortcuts.map(id => {
          const box = document.getElementById(id)?.getBoundingClientRect();
          return [id, box && { width: box.width, height: box.height, top: box.top, bottom: box.bottom }];
        }) };
    });
    check(size.cameraRatio >= 0.7, `camera covers ${Math.round(size.cameraRatio * 100)}% at ${width}×${height}`);
    check(size.scrollWidth <= width, `horizontal overflow at ${width}×${height}`);
    check(size.targets.map(([id]) => id).join(',') === 'quick-describe,quick-read,mic,more', `unexpected idle controls at ${width}×${height}`);
    for (const [id, box] of size.targets) {
      check(box && box.width >= 48 && box.height >= 48, `${id} has a small touch target`);
      check(box.top >= 0 && box.bottom <= height, `${id} outside the viewport`);
    }
    measurements.push(size);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('#open-camera').click();
  await page.waitForFunction(() => document.getElementById('camera-video').videoWidth > 0);
  await page.locator('#quick-describe').click();
  await page.locator('#quick-result').waitFor();
  const beforeDock = id => page.locator(`#${id}`).evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return bounds.top >= 0 && bounds.bottom <= document.querySelector('.interaction-dock').getBoundingClientRect().top;
  });
  check(await beforeDock('quick-result-text'), 'quick result text is covered by the dock');
  check(await beforeDock('quick-replay'), 'replay button is covered by the dock');
  check(await page.locator('#quick-describe').evaluate(button => document.activeElement === button), 'quick result stole focus');
  await page.locator('#quick-follow-up').click();
  await page.locator('#question').fill('这张图写了什么？');
  await page.locator('#send').click();
  await page.locator('#answer').waitFor();
  check(await beforeDock('answer-text'), 'follow-up result is outside the viewfinder');
  const moreIsReachable = await page.locator('#more').evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
  });
  check(moreIsReachable, 'another panel intercepts More after an answer');
  await page.locator('#more').press('Enter');
  await page.locator('#more-dialog').waitFor();
  for (const id of ['more-tap', 'more-observe', 'more-upload', 'more-text', 'more-settings', 'more-capture']) {
    check(await page.locator(`#${id}`).isVisible(), `${id} is missing from More`);
  }
  await page.keyboard.press('Escape');
  check(await page.locator('#more').evaluate(button => document.activeElement === button), 'dismissed More did not restore focus');
  await page.locator('#answer-expand').click();
  check(await page.locator('#answer-expand').getAttribute('aria-expanded') === 'true', 'cannot open the complete answer');
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--font-scale', 2);
    document.body.classList.add('large-text');
  });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal overflow at 200% text size');
  await page.locator('#quick-describe').focus();
  check(await page.locator('#quick-describe').evaluate(button => document.activeElement === button), 'cannot focus shortcut at 200% text size');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(entry);
  check(await page.locator('#quick-describe').isHidden(), 'mobile shortcut leaked onto desktop');
  check(await page.locator('#more').isHidden(), 'mobile More leaked onto desktop');
  return measurements;
}
