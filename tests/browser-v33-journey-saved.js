/* Preparation browsing and saved-result regression. All replies are fixtures;
   no model calls and no claim of real screen-reader or target-user validation. */
async (page) => {
  const entry = page.url(), calls = [], errors = [], checks = [];
  const byId = id => page.locator('#' + id);
  const openSaved = async () => {
    if (await byId('more').isVisible()) { await byId('more').click(); await byId('open-saved').click(); }
    else await byId('desktop-open-saved').click();
  };
  const revealSave = async () => { if (!await byId('save-result').isVisible()) await byId('result-options').locator('summary').click(); };
  const check = (value, message) => { if (!value) throw new Error(message); };
  let nextTask = 0, failOnce = false, hold = false, lateResolve;
  page.on('pageerror', error => errors.push(error.message));
  await page.unrouteAll({ behavior: 'wait' });
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
    window.confirm = () => true;
  });
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: false } }));
  await page.route('**/task/turn', async route => {
    const body = route.request().postDataJSON(); calls.push(body);
    check(body.action === 'travel_info' && !body.travel_update, 'topic must not create or confirm an itinerary');
    if (failOnce) { failOnce = false; await route.fulfill({ status: 503, json: { detail: 'simulated temporary failure' } }); return; }
    if (hold) { hold = false; await new Promise(resolve => { lateResolve = resolve; }); }
    const state = { id: body.state?.id || `prep-${++nextTask}`, revision: (body.state?.revision || 0) + 1, domain: 'travel', status: 'active', goal: '国航：辅具准备', journey: { legs: [] }, signature: 'MUST-NOT-BE-SAVED', history: ['private chat'] };
    const result = { state, travel_info: body.travel_info, answer: '先联系运营方确认所需协助。', speech: '先联系运营方确认所需协助。准备车票等材料。', next_steps: ['准备车票等材料'], missing: [], warnings: [], changes: [], evidence: [{ title: '界面测试来源', location: '办理条件', url: 'https://example.com/rules', verified_on: '2026-11-05', quote: '此为测试引用。' }], journey_view: { legs: [], changed_leg_ids: [] } };
    try { await route.fulfill({ json: result }); } catch (error) { if (!lateResolve) throw error; }
  });
  const query = async id => {
    const pending = page.waitForResponse(r => r.url().endsWith('/task/turn'));
    await byId(id).click(); const response = await pending;
    check(response.ok(), 'preparation request failed');
    await page.waitForFunction(() => document.getElementById('answer-panel').getAttribute('aria-busy') === 'false');
  };
  for (const width of [390, 1280, 320]) {
    const large = width === 320, height = large ? 640 : 900;
    await page.setViewportSize({ width, height }); await page.goto(entry);
    await page.evaluate(() => localStorage.removeItem('secondsight_saved_results_v1')); await page.reload();
    if (large) await page.evaluate(() => { document.documentElement.style.setProperty('--font-scale', '2'); document.body.classList.add('large-text'); });
    await byId('scene-travel').click();
    check(await page.locator('#journey-tools, #journey-draft, #journey-results, #travel-check-time').count() === 0, 'retired itinerary form returned');
    await byId('travel-mode-air').click(); await byId('travel-carrier-CA').click(); await query('travel-topic-cabin_aids');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), width + ': overflow');
    failOnce = true; await byId('travel-topic-guide_dog').click();
    if (width > 780) { await page.locator('.chat-retry').last().waitFor(); await page.locator('.chat-retry').last().click(); }
    else { await byId('retry').waitFor(); await byId('retry').click(); }
    await page.waitForFunction(() => document.getElementById('answer-panel').getAttribute('aria-busy') === 'false' && document.getElementById('error-panel').hidden);
    check(calls.at(-1).travel_info.service === 'guide_dog', 'retry lost topic');
    await revealSave(); await byId('save-result').click();
    const stored = await page.evaluate(() => localStorage.getItem('secondsight_saved_results_v1'));
    check(!/MUST-NOT-BE-SAVED|private chat|signature|data:image|data:audio|history/.test(stored), 'saved result leaked private state');
    await page.reload(); if (large) await page.evaluate(() => { document.documentElement.style.setProperty('--font-scale', '2'); document.body.classList.add('large-text'); }); await openSaved(); await byId('saved-list').getByText('查看结果', { exact: true }).click();
    const sources = byId('saved-detail-body').locator('.saved-sources');
    await sources.locator(':scope > summary').click();
    check(/来源核验日期\s*2026-11-05/.test(await sources.innerText()), 'saved source verification date missing after expanding sources');
    const download = page.waitForEvent('download'); await byId('saved-export').click(); check((await download).suggestedFilename().endsWith('.txt'), 'text export missing');
    const renewed = page.waitForResponse(r => r.url().endsWith('/task/turn'));
    await byId('saved-recheck').click(); await renewed;
    check(calls.at(-1).state === null && calls.at(-1).action === 'travel_info', 'saved recheck reused old state or itinerary');
    check(calls.at(-1).travel_info.operator === 'CA' && calls.at(-1).travel_info.service === 'guide_dog', 'saved recheck lost carrier or topic');
    await openSaved(); await byId('saved-list').getByText('删除这份', { exact: true }).click();
    check(await page.evaluate(() => JSON.parse(localStorage.getItem('secondsight_saved_results_v1')).length === 0), 'delete not persisted');
    await byId('close-saved').click(); checks.push({ width, large, noForm: true, retry: true, saveRefreshExportRecheckDelete: true });
  }
  await page.goto(entry); await byId('scene-travel').click(); await byId('travel-mode-bus').click();
  hold = true; await byId('travel-topic-visual_assistance').click();
  await page.waitForFunction(() => document.getElementById('answer-panel').getAttribute('aria-busy') === 'true');
  await byId('travel-back').click(); await byId('travel-mode-metro').click(); lateResolve?.();
  await page.waitForTimeout(100);
  check(await byId('answer').isHidden(), 'late old-mode answer appeared');
  check(errors.length === 0, 'browser errors: ' + errors.join('; '));
  return { checks, requestCount: calls.length, errors, limitation: 'Fixture transport, simulated viewports; no actual VoiceOver/TalkBack validation.' };
}
