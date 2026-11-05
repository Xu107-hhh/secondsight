/* Fake microphone plus intercepted ASR failures: checks browser recovery controls,
   not real provider availability or speech recognition accuracy. */
async (page) => {
  const entry = page.url(), checks = [], errors = [], bodies = [];
  let requestCount = 0, fail = true;
  const byId = id => page.locator('#' + id);
  const check = (value, message) => { if (!value) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false })));
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: false } }));
  await page.route('**/asr', route => {
    requestCount++; bodies.push(route.request().postDataBuffer().toString('base64'));
    return route.fulfill(fail ? { status: 502, json: { detail: 'private-provider-token' } } : { json: { text: '请查询地铁协助' } });
  });
  await page.route('**/task/turn', () => { throw new Error('Editor ASR must wait for explicit send'); });
  for (const width of [390, 1280, 320]) {
    await page.setViewportSize({ width, height: 844 }); await page.goto(entry);
    const before = requestCount; fail = true;
    if (width <= 780) await byId('type-question').click();
    await byId('composer-mic').click();
    await page.waitForFunction(() => document.getElementById('composer-mic').getAttribute('aria-pressed') === 'true');
    await page.waitForTimeout(450); await byId('composer-mic').click();
    await byId('asr-retry').waitFor({ state: 'visible' });
    check((await byId('status').innerText()).includes('语音识别服务连接失败'), 'failure was not recognition-specific');
    check(!((await byId('status').innerText()).includes('private-provider')), 'provider detail leaked');
    const accessible = await byId('asr-retry').evaluate(el => {
      const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { height: r.height, reachable: el.contains(hit) };
    });
    check(accessible.height >= 44 && accessible.reachable, width + ': retry control obstructed');
    await byId('asr-retry').click();
    await page.waitForFunction(() => document.getElementById('asr-retry').disabled === false);
    check(requestCount === before + 2, 'retry did not upload once');
    fail = false; await byId('asr-retry').click();
    await page.waitForFunction(() => document.getElementById('question').value === '请查询地铁协助');
    check(bodies[before] === bodies[before + 1] && bodies[before] === bodies[before + 2], 'retry changed the recording');
    check(await byId('asr-recovery').isHidden(), 'success retained retry control');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), width + ': overflow');
    check(await page.evaluate(() => !Object.keys(localStorage).some(key => /asr|recording|audio/i.test(key))), 'recording stored locally');
    checks.push({ width, sameWavRetries: 2, recoveryToEditableText: true, reachable: accessible.reachable });
  }
  check(!errors.length, errors.join('; '));
  return { checks, requestCount, errors, limitation: 'Mock ASR and fake microphone; no actual phone or provider validation.' };
}
