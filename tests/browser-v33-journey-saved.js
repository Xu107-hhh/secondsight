/* Playwright run-code fixture. Deterministic replies exercise the real DOM;
   this does not claim real model, Android device or TalkBack verification. */
async (page) => {
  const entry = page.url(), calls = [], errors = [], checks = [];
  const byId = id => page.locator(`#${id}`);
  const openSaved = async () => {
    if (await byId('more').isVisible()) { await byId('more').click(); await byId('open-saved').click(); }
    else await byId('desktop-open-saved').click();
  };
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  let nextTask = 0, lateResolve; const draftFailures = new Set();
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
    const state = body.state || { id: `v33-${++nextTask}`, revision: 0, domain: 'travel', status: 'active', facts: [], goal: '两段行程核对', journey: { legs: [] }, signature: 'MUST-NOT-BE-SAVED', history: ['private chat'] };
    const result = { state, answer: '按确认条件逐段核对。', speech: '按确认条件逐段核对。', evidence: [], missing: [], next_steps: [], warnings: [], changes: [] };
    if (body.text === '草稿失败重试测试' && !draftFailures.has(state.id)) { draftFailures.add(state.id); await route.fulfill({ status: 503, json: { error: 'mock draft unavailable' } }); return; }
    if (body.action === 'travel_draft') {
      if (body.text === '等待取消') await new Promise(resolve => { lateResolve = resolve; });
      result.travel_draft = { task_id: state.id, base_revision: state.revision, summary: '请核对交通方式、实际运营方和北京时间。', missing: [], remove_ids: [], upserts: body.text ? [{ id: 'leg-1', mode: 'rail', operator: 'CR', services: ['visual_assistance'], scope: 'mainland_domestic', departure_at: '2026-11-07T09:30:00+08:00', origin: '北京', destination: '上海' }] : [] };
    } else if (body.travel_update) {
      check(body.text === '' && body.images.length === 0 && !body.reuse_aid, 'structured confirmation must not mix a text or media turn');
      check(body.travel_update.task_id === state.id && body.travel_update.base_revision === state.revision, 'confirmation lost task binding');
      const map = new Map(state.journey.legs.map(leg => [leg.id, leg]));
      body.travel_update.remove_ids.forEach(id => map.delete(id));
      body.travel_update.upserts.forEach(leg => map.set(leg.id, { ...(map.get(leg.id) || {}), ...leg }));
      state.journey.legs = [...map.values()]; state.revision++;
      result.journey_view = { changed_leg_ids: body.travel_update.upserts.map(leg => leg.id), legs: state.journey.legs.map(leg => ({ ...leg, result: {
        answer: leg.mode === 'rail' ? '本段请核对铁路服务申请渠道。' : '本段请联系实际承运航司确认导盲犬服务。', status: 'has_guidance', evaluated_at: '2026-11-05T18:00:00+08:00', missing: ['请以实际受理确认为准'], next_steps: ['联系实际运营方'], warnings: ['这是规则查询，并未预约。'], evidence: [{ title: '界面测试来源', location: '办理条件', url: 'https://example.com/rules', verified_on: '2026-11-05', quote: '此为测试引用。' }] } })) };
    }
    try { await route.fulfill({ json: result }); } catch (error) { if (body.text !== '等待取消') throw error; }
  });
  for (const width of [390, 1280, 320]) {
    const large = width === 320, height = large ? 568 : 900;
    const fontScale = async () => { if (large) await page.evaluate(() => { document.documentElement.style.setProperty('--font-scale', '2'); document.body.classList.add('large-text'); }); };
    await page.setViewportSize({ width, height }); await page.goto(entry);
    await page.evaluate(() => localStorage.removeItem('secondsight_saved_results_v1')); await page.reload();
    await fontScale();
    await byId('scene-travel').click(); await byId('travel-manual').click();
    await byId('journey-1-mode').selectOption('rail'); await byId('journey-1-operator').selectOption('CR');
    await byId('journey-1-scope').selectOption('mainland_domestic'); await byId('journey-1-visual_assistance').check();
    await byId('journey-1-departure_at').fill('2026-11-07T09:30');
    await byId('journey-add-leg').click(); await byId('journey-2-mode').selectOption('air');
    await byId('journey-2-operator').selectOption('MU'); await byId('journey-2-marketing_carrier').selectOption('MU');
    await byId('journey-2-scope').selectOption('mainland_domestic'); await byId('journey-2-guide_dog').check();
    await byId('journey-2-departure_at').fill('2026-11-08T10:00');
    check(await byId('journey-add-leg').isDisabled(), 'third leg must be unavailable');
    check(await byId('answer').isHidden(), 'unconfirmed draft must not be published as answer');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px draft overflows viewport`);
    for (const id of ['journey-1-mode', 'journey-2-operator', 'journey-2-guide_dog', 'journey-confirm']) {
      await byId(id).scrollIntoViewIfNeeded();
      check(await byId(id).evaluate(element => { const rect = element.getBoundingClientRect(); const x = Math.min(innerWidth - 1, Math.max(1, rect.x + rect.width / 2)); const y = Math.min(innerHeight - 1, Math.max(1, rect.y + rect.height / 2)); const hit = document.elementFromPoint(x, y); return rect.x >= -1 && rect.right <= innerWidth + 1 && (hit === element || element.contains(hit)); }), `${width}px control ${id} is clipped or covered`);
    }
    await byId('journey-confirm').click(); await page.getByText('本段请联系实际承运航司确认导盲犬服务。', { exact: true }).waitFor();
    check(await byId('journey-results').locator('article').count() === 2, 'two independent results required');
    const sent = calls.at(-1); check(sent.travel_update.upserts[1].departure_at.endsWith('+08:00'), 'date must carry Beijing offset');
    if (await byId('type-question').isVisible()) await byId('type-question').click();
    await byId('question').fill('草稿失败重试测试'); await byId('send').click();
    await byId('error-panel').waitFor({ state: 'visible' });
    check(await byId('retry').isVisible(), 'draft503 after existing chat must expose retry');
    await byId('retry').click(); await byId('journey-confirm').waitFor();
    check(calls.at(-1).text === '草稿失败重试测试', 'retry lost original draft text');
    await byId('journey-draft').getByText('取消本次修改', { exact: true }).click();
    await byId('result-options').locator('summary').click(); await byId('save-result').click();
    const stored = await page.evaluate(() => localStorage.getItem('secondsight_saved_results_v1'));
    check(!/MUST-NOT-BE-SAVED|private chat|signature|data:image|data:audio|history/.test(stored), 'saved projection leaked private state');
    await page.reload(); await fontScale(); await openSaved(); await byId('saved-list').getByText('查看结果', { exact: true }).click();
    check((await byId('saved-detail-body').innerText()).includes('2026-11-05'), 'saved result must retain verification date');
    const downloadEvent = page.waitForEvent('download'); await byId('saved-export').click();
    check((await downloadEvent).suggestedFilename().endsWith('.txt'), 'text export missing');
    await byId('saved-recheck').click(); await byId('journey-2-mode').waitFor();
    check(calls.at(-1).state === null && calls.at(-1).action === 'travel_draft', 'recheck must bootstrap a new task');
    check(await byId('journey-2-mode').inputValue() === 'air', 'recheck lost confirmed second leg');
    check(await byId('answer').isHidden(), 'recheck must wait for new confirmation');
    await byId('journey-draft').getByText('取消本次修改', { exact: true }).click();
    await openSaved(); await byId('saved-list').getByText('删除这份', { exact: true }).click();
    check(await page.evaluate(() => JSON.parse(localStorage.getItem('secondsight_saved_results_v1')).length === 0), 'single delete not persisted');
    await byId('close-saved').click();
    checks.push({ width, height, fontScale: large ? 2 : 1, noHorizontalOverflow: true, controlsUncovered: true, twoLegs: true, draft503Retry: true, saveRefreshExportRecheckDelete: true });
  }
  if (await byId('type-question').isVisible()) await byId('type-question').click();
  await byId('question').fill('等待取消'); await byId('send').click();
  await page.waitForFunction(() => document.getElementById('answer-panel').getAttribute('aria-busy') === 'true');
  if (await byId('desktop-new-task').isVisible()) await byId('desktop-new-task').click();
  else { await byId('more').click(); await byId('more-reset').click(); }
  lateResolve?.();
  await page.waitForTimeout(100);
  check(await byId('journey-draft').isHidden(), 'late draft appeared after new task');
  check(errors.length === 0, `page errors: ${errors.join('; ')}`);
  return { checks, requestCount: calls.length, errors, limitation: 'Mock transport and browser viewport checks; Android/TalkBack not verified.' };
}
