/* Controlled API replies test the shared shopping UI, not model accuracy. */
async (page, { outputDir = 'outputs/browser-checks' } = {}) => {
  const errors = [], requests = [];
  const check = (value, message) => { if (!value) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, rate: 1, font: 'normal' })));
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  let revision = 0, failed = false;
  const needs = [{ key: 'usage', value: '在家听书', quote: '在家听书' }, { key: 'budget', value: '500元以内', quote: '500元以内' }];
  const first = { id: 'A', category: 'unknown', identity: null, experiences: [], seller_claims: [], observations: [] };
  const second = { id: 'B', category: 'audio_player', identity: null, experiences: [{ dimension: 'operation', value: '按键容易找到', quote: '按键容易找到' }], seller_claims: [{ attribute: 'total_price', value: '到手价450元包邮', quote: '到手价450元包邮', origin: 'seller_text' }], observations: [] };
  await page.route('**/task/turn', async route => {
    const input = route.request().postDataJSON(); requests.push(input);
    if (revision === 1 && !failed) { failed = true; await route.fulfill({ status: 503, json: { detail: '受控连接失败' } }); return; }
    revision++;
    const objects = revision < 2 ? [] : revision < 3 ? [first] : [first, second];
    const shopping = { active: true, needs, objects, current_object_id: objects.at(-1)?.id || null, action_constraints: [] };
    const answer = revision === 1 ? '已记下听书需求，可以先说遇到的困难。' : revision === 2 ? '第一件的品类和型号待确认。' : '两件可以继续比较，第一件资料仍需补充。';
    await route.fulfill({ json: { state: { id: 'generic-shopping', revision, status: 'active', domain: 'aid', category: 'unknown', goal: '选购视障辅具', facts: [], shopping }, answer, speech: answer, evidence: [], missing: ['第一件的功能和价格待确认'], next_steps: ['向卖家核对第一件的商品说明'], changes: [], warnings: [] } });
  });
  await page.setViewportSize({ width: 1440, height: 900 }); await page.reload();
  await page.locator('#scene-aid').click();
  const send = async text => {
    await page.locator('#question').fill(text);
    const response = page.waitForResponse(r => r.url().endsWith('/task/turn'));
    await page.locator('#send').click(); await response;
  };
  await send('想找个辅具在家听书，预算500元以内，还没有候选');
  await page.locator('#desktop-chat .chat-message-text').filter({ hasText: '已记下听书需求' }).waitFor();
  check(requests[0].scene === 'aid', 'ordinary aid turn lost its scene');
  await page.locator('#task-title').click();
  check((await page.locator('#shopping-needs').innerText()).includes('500元以内'), 'needs summary lost budget');
  check((await page.locator('#shopping-candidates').innerText()).includes('还没有具体候选'), 'need-only turn invented a candidate');
  check(await page.locator('#shopping-compare').isHidden(), 'comparison offered without candidates');
  await send('这件不知道名字，作为第一件候选');
  await page.locator('#desktop-chat .chat-retry').last().click();
  await page.locator('#desktop-chat .chat-message-text').filter({ hasText: '第一件的品类和型号待确认' }).waitFor();
  check(JSON.stringify(requests[1]) === JSON.stringify(requests[2]), 'retry changed the scene or original request');
  await send('另一件是听书机，按键容易找到，卖家说到手价450元包邮');
  await page.locator('#shopping-compare').waitFor();
  const summary = await page.locator('#shopping-candidates').innerText();
  check(summary.includes('第一件') && summary.includes('品类待确认') && summary.includes('第二件') && summary.includes('听书机'), 'unnamed candidates cannot be distinguished');
  check(summary.includes('你的体验') && summary.includes('卖家声明') && summary.includes('待核实'), 'summary conflated user experience and seller claims');
  await page.locator('#shopping-compare').click();
  const comparison = await page.locator('#question').inputValue();
  check(comparison.includes('第一件') && comparison.includes('第二件') && comparison.includes('需求'), 'compare requires known model names');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile shopping summary overflows');
    await page.screenshot({ path: `${outputDir}/generic-shopping-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const organize = page.waitForResponse(r => r.url().endsWith('/task/turn'));
  await page.locator('#aid-check-config').click(); await organize;
  check(requests.at(-1).images.length === 0 && requests.at(-1).scene === 'aid', 'organizing shopping information requires a photo');
  check(!requests.at(-1).text.includes('文字朗读是否需要'), 'generic information action forces magnifier activation');
  await page.locator('#desktop-new-task').click();
  check(await page.locator('#shopping-summary').isHidden(), 'new task retained the previous summary');
  check(await page.locator('#desktop-chat .chat-turn').count() === 0, 'new task retained messages');
  check(errors.length === 0, errors.join('\n'));
  return { kind: 'controlled generic shopping browser integration', requests: requests.length, retryIdentical: true, needOnly: true, unnamedComparison: true, mobileWidths: [320, 390], errors };
}
