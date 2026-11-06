/* Real local source catalogue + deterministic travel answers. Only the first
   catalogue failure is injected; no cloud model or real screen-reader claim. */
async (page, { outputDir } = {}) => {
  page.setDefaultTimeout(12000);
  const entry = page.url(), checks = [], errors = []; let turns = 0, failCatalog = true, catalogs = 0;
  const byId = id => page.locator('#' + id);
  const check = (value, message) => { if (!value) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().endsWith('/task/turn')) turns++; });
  await page.addInitScript(() => { localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal' })); localStorage.removeItem('secondsight_saved_results_v1'); });
  await page.route('**/travel/sources', route => {
    catalogs++;
    if (failCatalog) { failCatalog = false; return route.fulfill({ status: 503, json: { detail: 'simulated catalogue unavailable' } }); }
    return route.continue();
  });
  const checkCards = async (container, label) => {
    const cards = container.locator('.source-card'); check(await cards.count() > 0, label + ': no source cards');
    for (let i = 0; i < await cards.count(); i++) {
      const card = cards.nth(i);
      check((await card.locator('.source-title').innerText()).trim().length > 2, label + ': formal document title missing');
      const meta = await card.locator('.source-meta').innerText();
      check(/发布／制定机构/.test(meta) && /适用范围/.test(meta) && /来源核验日期/.test(meta), label + ': required metadata missing');
      check(!/未提供|未标明/.test(meta), label + ': registered source lost metadata');
      const link = card.locator('.source-link'); check(await link.count() === 1, label + ': official link missing');
      check(/^https:\/\//.test(await link.getAttribute('href')), label + ': unsafe original link');
      check((await link.getAttribute('aria-label')).includes(await card.locator('.source-title').innerText()), label + ': ambiguous reader link label');
      check(await card.locator('.source-excerpt').evaluate(el => !el.open), label + ': long source details expanded by default');
      check(await card.locator('.source-title').evaluate(el => el.scrollHeight <= el.clientHeight + 1), label + ': title clipped');
    }
    const first = cards.first().locator('.source-link'); await first.scrollIntoViewIfNeeded();
    check(await first.evaluate(el => { const r = el.getBoundingClientRect(); return r.height >= 44 && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), label + ': official link too small or covered');
    return cards.count();
  };
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 }); await page.goto(entry);
    await page.evaluate(() => localStorage.removeItem('secondsight_saved_results_v1'));
    if (width === 320) await page.evaluate(() => { document.documentElement.style.setProperty('--font-scale', '2'); document.body.classList.add('large-text'); });
    await byId('scene-travel').click(); await byId('travel-browse').click(); await byId('travel-mode-rail').click();
    const before = turns;
    await byId('travel-open-sources').focus(); await page.keyboard.press('Enter');
    await byId('travel-sources-dialog').waitFor({ state: 'visible' });
    check(await page.evaluate(() => document.activeElement.id === 'close-travel-sources'), width + ': initial dialog focus missing');
    if (width === 1280) {
      await byId('travel-sources-retry').waitFor({ state: 'visible' });
      check((await byId('travel-sources-status').innerText()).includes('无法加载'), 'catalogue failure missing');
      await byId('travel-sources-retry').click();
    }
    await byId('travel-source-list').locator('.source-card').first().waitFor();
    check(turns === before, 'opening the catalogue created a task');
    check(await byId('travel-source-mode-rail').getAttribute('aria-pressed') === 'true', 'catalogue ignored current travel mode');
    check(await byId('travel-sources-content').locator('.source-mode-filters button').count() === 8, 'catalogue modes missing');
    const railCards = await checkCards(byId('travel-source-list'), width + ': rail catalogue');
    await byId('travel-source-mode-air').focus(); await page.keyboard.press('Space');
    check(await page.evaluate(() => document.activeElement.id === 'travel-source-mode-title'), 'mode change did not move focus predictably');
    const airCards = await checkCards(byId('travel-source-list'), width + ': air catalogue');
    check((await byId('travel-sources-dialog').innerText()).includes('运营方规则'), 'airline-specific scope not visible');
    const columns = await byId('travel-source-list').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    check(columns === (width === 1280 ? 2 : 1), width + ': incorrect catalogue columns');
    check(await byId('travel-sources-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), width + ': source dialog overflow');
    if (outputDir) {
      await page.screenshot({ path: outputDir + `/sources-card-${width}.png`, fullPage: false });
      await byId('travel-sources-dialog').evaluate(el => { el.scrollTop = 0; });
      await page.screenshot({ path: outputDir + `/sources-catalog-${width}.png`, fullPage: false });
    }
    await page.keyboard.press('Escape');
    check(await byId('travel-sources-dialog').isHidden(), 'Escape did not close source catalogue');
    check(await page.evaluate(() => document.activeElement.id === 'travel-open-sources'), 'closing catalogue lost trigger focus');
    const response = page.waitForResponse(res => res.url().endsWith('/task/turn'));
    await byId('travel-topic-visual_assistance').click(); const data = await (await response).json();
    check(data.meta.llm_calls === 0 && data.evidence.length > 0, 'travel source check was not deterministic');
    const answerSources = page.locator('#desktop-chat .chat-evidence').last();
    await answerSources.waitFor({ state: 'visible' });
    check(await answerSources.evaluate(el => el.open) === (width === 1280), 'narrow-screen sources should stay collapsed beside the answer');
    if (width !== 1280) await answerSources.locator(':scope > summary').click();
    const answerCards = await checkCards(answerSources, width + ': answer');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), width + ': answer overflow');
    if (!await byId('save-result').isVisible()) await byId('result-options').locator('summary').click();
    await byId('save-result').click();
    if (await byId('more').isVisible()) { await byId('more').click(); await byId('open-saved').click(); }
    else await byId('desktop-open-saved').click();
    await byId('saved-list').getByText('查看结果', { exact: true }).click();
    const savedSources = byId('saved-detail-body').locator('.saved-sources'); await savedSources.locator(':scope > summary').click();
    const savedCards = await checkCards(savedSources, width + ': saved');
    check(savedCards === answerCards, 'saving lost source cards');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('secondsight_saved_results_v1'))[0]);
    check(saved.sources[0].issuer === data.evidence[0].issuer && saved.sources[0].document_title === data.evidence[0].document_title && saved.sources[0].region === data.evidence[0].region, 'saved source metadata changed');
    await byId('close-saved').click();
    checks.push({ width, textScale: width === 320 ? 2 : 1, columns, railCards, airCards, answerCards, savedCards, keyboard: true });
  }
  check(!errors.length, errors.join('; '));
  return { checks, catalogs, turns, errors, limitation: 'Simulated desktop/mobile viewports and keyboard; no actual VoiceOver/TalkBack validation.' };
}
