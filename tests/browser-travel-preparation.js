/* Run against the local backend. Topic requests use registered knowledge, not a
   model. One retry and one late-response case deliberately mock HTTP failures.
   This verifies browser semantics/layout, not a human VoiceOver/TalkBack trial. */
async (page, { outputDir } = {}) => {
  const entry = page.url(), checks = [], errors = [], requests = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url().endsWith('/task/turn')) requests.push(request.postDataJSON());
  });
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
    localStorage.removeItem('secondsight_saved_results_v1');
    window.confirm = () => true;
  });
  const byId = id => page.locator('#' + id);
  const check = (value, message) => { if (!value) throw new Error(message); };
  const ready = () => page.waitForFunction(() => document.getElementById('answer-panel').getAttribute('aria-busy') === 'false');
  async function query(id) {
    const reply = page.waitForResponse(response => response.url().endsWith('/task/turn') && response.request().method() === 'POST');
    await byId(id).click();
    const response = await reply;
    check(response.status() === 200, `${id}: HTTP ${response.status()}`);
    const data = await response.json(); await ready();
    await page.locator('#desktop-chat .chat-answer-text').last().filter({ hasText: data.answer }).waitFor({ state: 'visible' });
    check(data.meta.llm_calls === 0, `${id}: unexpectedly called model`);
    check(!data.travel_draft && data.state.journey.legs.length === 0, `${id}: created an itinerary`);
    check(await byId('journey-draft').count() === 0, `${id}: forced confirmation form`);
    return data;
  }
  async function noOverflow(label) {
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: horizontal overflow`);
  }
  async function usable(id) {
    const el = byId(id); await el.scrollIntoViewIfNeeded();
    check(await el.evaluate(node => {
      const r = node.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return r.width >= 48 && r.height >= 48 && (hit === node || node.contains(hit));
    }), `${id}: control is too small or covered`);
  }
  for (const [width, height, large] of [[1280, 900, false], [390, 844, false], [320, 640, true]]) {
    await page.setViewportSize({ width, height }); await page.goto(entry);
    await byId('scene-travel').focus(); await page.keyboard.press('Enter');
    if (large) await page.evaluate(() => {
      document.documentElement.style.setProperty('--font-scale', '2'); document.body.classList.add('large-text');
    });
    check(await byId('travel-guide').isVisible(), `${width}: guide absent`);
    check(await page.locator('#journey-tools, #journey-draft, #travel-check-time, #travel-apply-window, #travel-follow-up').count() === 0, `${width}: retired itinerary controls remain`);
    check(!await byId('travel-mode-metro').isVisible() && !await byId('realtime-toggle').isVisible(), 'travel entry shows a secondary control as a primary action');
    check(await byId('travel-ask-question').count() === 0, 'travel guide duplicates the shared question entry');
    await usable('travel-quick-rail'); await usable('travel-quick-air'); await noOverflow(`${width} entry`);
    if (outputDir) await page.screenshot({ path: `${outputDir}/travel-entry-${width}.png`, fullPage: true });
    await byId('scene-travel').focus(); await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.activeElement.id) === 'travel-quick-rail', 'keyboard does not reach the first shortcut');
    if (await byId('type-question').isVisible()) {
      await usable('mic'); await byId('type-question').click();
    } else {
      await page.locator('a[href="#composer"]').focus(); await page.keyboard.press('Enter');
      for (let i = 0; i < 16 && await page.evaluate(() => document.activeElement.id) !== 'question'; i++) await page.keyboard.press('Tab');
    }
    check(await page.evaluate(() => document.activeElement.id) === 'question' && await byId('composer-mic').isVisible(), 'shared text/voice input is not reachable');
    if (await byId('close-editor').isVisible()) await byId('close-editor').click();
    await byId('travel-browse').click();
    for (const mode of ['metro', 'bus', 'taxi', 'rail', 'air', 'coach', 'ferry', 'walk']) await usable('travel-mode-' + mode);
    const rail = await query('travel-quick-rail');
    check(rail.next_steps.join('').includes('有效车票') && rail.speech.includes('6小时')
      && rail.speech.includes('60分钟'), 'rail materials or paired timing missing');
    const transfer = await query('travel-topic-transfer');
    check(transfer.evidence.some(source => source.source_id === 'rail-12306-transfer'), 'transfer knowledge unused');
    const dog = await query('travel-topic-guide_dog');
    check(dog.evidence.some(source => source.source_id === 'rail-12306-guide-dog-boarding'), 'rail dog knowledge absent');
    if (width < 780) {
      const turns = page.locator('#desktop-chat .chat-turn');
      check(await turns.count() >= 3 && await turns.first().locator('.chat-question').isVisible(), 'previous mobile travel questions disappeared');
      check(await byId('answer').isHidden() && await byId('history-panel').isHidden(), 'duplicate answer/history appeared beside the mobile conversation');
      check(await turns.last().locator('.chat-answer-text').evaluate(el => el === document.activeElement), 'screen reader focus missed the latest travel reply');
      check(await turns.last().locator('.chat-evidence').evaluate(el => !el.open), 'long sources displaced the latest reply');
      check(await turns.last().getByRole('button', {name:'重听', exact:true}).isVisible(), 'mobile travel reply lost replay');
    }
    check(await byId('travel-check-time').count() === 0, 'time form must not return after a topic query'); await noOverflow(`${width} rail`);
    if (outputDir) await page.screenshot({ path: `${outputDir}/travel-rail-${width}.png`, fullPage: true });
    await byId('travel-back').click(); await byId('travel-quick-air').click();
    await usable('travel-carrier-unknown');
    const unknown = await query('travel-carrier-unknown');
    check(unknown.travel_info.service === 'cabin_aids', 'pending query lost its topic');
    check(!unknown.evidence.length && !unknown.answer.includes('48小时'), 'unknown carrier inherited known policy');
    await byId('travel-back').click(); await byId('travel-carrier-CA').click();
    const cabin = await query('travel-topic-cabin_aids');
    check(cabin.evidence.some(source => source.source_id === 'air-airchina-cabin-aids'), 'cabin aids knowledge unused');
    if (!await byId('save-result').isVisible()) await byId('result-options').locator('summary').click();
    await byId('save-result').click();
    if (await byId('more').isVisible()) { await byId('more').click(); await byId('open-saved').click(); }
    else await byId('desktop-open-saved').click();
    await byId('saved-list').getByRole('button', { name: /^查看/ }).first().click();
    const recheckReply = page.waitForResponse(response => response.url().endsWith('/task/turn') && response.request().method() === 'POST');
    await byId('saved-recheck').click();
    const renewed = await (await recheckReply).json(); await ready();
    check(renewed.travel_info.operator === 'CA' && renewed.travel_info.service === 'cabin_aids', 'saved advice lost original carrier/topic');
    check(renewed.meta.llm_calls === 0 && requests.at(-1).state === null, 'saved general advice reused state or called a model');
    check(renewed.evidence.some(source => source.source_id === 'air-airchina-cabin-aids'), 'saved advice recheck lost its source');
    await query('travel-topic-visual_assistance');
    await noOverflow(`${width} air`);
    checks.push({ width, height, large, guide: true, keyboard: true, knowledge: true, noHorizontalOverflow: true });
  }
  for (const mode of ['metro', 'bus', 'taxi', 'coach', 'ferry', 'walk']) {
    await page.goto(entry); await byId('scene-travel').click(); await byId('travel-browse').click(); await byId('travel-mode-' + mode).click();
    const data = await query('travel-topic-visual_assistance');
    check(data.travel_info.mode === mode && data.travel_info.operator === null, mode + ': wrong transport or invented operator');
    check(!data.evidence.some(source => /^(rail-12306|air-ceair|air-airchina)/.test(source.source_id)), mode + ': unrelated rail/air rule leaked');
  }
  await page.setViewportSize({ width: 1280, height: 900 }); await page.goto(entry);
  await byId('scene-travel').click(); await byId('travel-browse').click(); await byId('travel-mode-rail').click();
  let failOnce = true;
  await page.route('**/task/turn', async route => {
    if (failOnce) { failOnce = false; await route.fulfill({ status: 503, json: { detail: 'simulated temporary failure' } }); }
    else await route.continue();
  });
  await byId('travel-topic-visual_assistance').click();
  await page.locator('.chat-retry').last().waitFor();
  await page.locator('.chat-retry').last().click(); await ready();
  check(requests.at(-1).action === 'travel_info', 'retry changed the request type');
  check(requests.at(-1).travel_info.service === 'visual_assistance', 'retry lost selected topic');
  await page.unroute('**/task/turn');
  check(errors.length === 0, 'browser errors: ' + errors.join('; '));
  return { checks, retry: true, savedTopicRecheck: true, errors, requestCount: requests.length,
    limitation: 'Real local knowledge endpoints; simulated viewports/keyboard and one HTTP failure. No real screen-reader/user validation or cloud speech test.' };
}
