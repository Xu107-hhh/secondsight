/* Run with playwright-cli run-code --filename tests/browser-smoke.js.
   HTTP fixtures validate UI only. They are never shipped as product answers. */
async (page) => {
  const failures = [], requests = [], errors = [];
  const check = (condition, text) => { if (!condition) failures.push(text); };
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({width: 390, height: 844});
  await page.route('**/task/health', route => route.fulfill({json: {ok: true, model: 'ui-fixture-not-live-ai'}}));
  await page.route('**/task/turn', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (body.text.includes('等待')) await new Promise(resolve => setTimeout(resolve, 300));
    if (body.text.includes('失败')) { await route.fulfill({status: 503, json: {detail: '服务未配置'}}); return; }
    const ended = body.action === 'end';
    const state = {id: body.state?.id || 'browser-test-task', revision: (body.state?.revision || 0) + 1,
      status: ended ? 'ended' : 'active', goal: '接口桩测试：比较助视器并准备出行',
      domain: body.text.includes('火车') ? 'travel' : body.state?.domain || 'aid',
      missing: ended ? [] : ['确认主要使用场景'], next_steps: ended ? [] : ['补充阅读场景']};
    try { await route.fulfill({json: {state,
      answer: ended ? '接口桩测试：任务结束。' : body.text.includes('等待') ? '不应出现的迟到结果' : '接口桩测试：请补充阅读场景。',
      speech: '这是接口桩测试，不是真实模型结果。', evidence: [{source_id: 'aid-zoomax-snow12', title: '测试引用：官方资料登记', url: 'https://zoomax.com/', location: '测试位置', quote: '测试摘录', verified_on: '2026-10-28'}],
      missing: state.missing, next_steps: state.next_steps, changes: ['接口桩测试：条件更新'], warnings: ['测试限制：未经真实模型验证'],
      meta: {model: 'ui-fixture-not-live-ai', latency_ms: 1, llm_calls: 0}}}); } catch (_) { /* Browser abort expected in cancellation check. */ }
  });
  await page.goto('http://127.0.0.1:7862/');
  await page.locator('#open-settings').click();
  await page.locator('#auto-speak').uncheck();
  await page.locator('#font-size').selectOption('largest');
  await page.evaluate(() => localStorage.setItem('ss_cfg', 'v1-setting-test-marker'));
  await page.locator('#clear-storage').click();
  check(await page.evaluate(() => localStorage.getItem('ss_cfg')) === 'v1-setting-test-marker', 'clearing preferences changed v1 settings');
  await page.locator('#auto-speak').uncheck();
  await page.locator('#font-size').selectOption('largest');
  await page.locator('#close-settings').click();
  check(await page.evaluate(() => document.activeElement.id) === 'open-settings', 'dialog focus not restored');
  check(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, 'large-text mobile layout overflows');
  await page.locator('#question').fill('比较Snow 12和Luna 6');
  await page.locator('#send').click();
  await page.locator('#answer-text').filter({hasText: '接口桩测试'}).waitFor();
  check(await page.evaluate(() => document.activeElement.id) === 'answer', 'screen-reader mode did not focus updated answer');
  check(await page.locator('#warnings-section').isVisible(), 'restrictions not visible');
  check(await page.locator('#task-missing').innerText() === '确认主要使用场景', 'missing conditions absent');
  await page.locator('#evidence-summary').click();
  check(await page.locator('#evidence-list a').getAttribute('rel') === 'noopener noreferrer', 'unsafe source link');
  await page.locator('#question').fill('我改坐火车出行');
  await page.locator('#send').click();
  await page.waitForFunction(() => document.getElementById('task-revision').textContent.includes('2'));
  check(requests[1].state.id === requests[0].state?.id || requests[1].state.id === 'browser-test-task', 'context lost on task domain change');
  check(requests[1].reuse_aid === false, 'aid reuse was implicitly authorized');
  await page.locator('#end-task').click();
  await page.locator('#task-status').filter({hasText: '已结束'}).waitFor();
  check(await page.locator('#question').isDisabled(), 'ended task still accepts input');
  await page.locator('#new-task').click();
  check(await page.locator('#answer').isHidden(), 'new task retained old answer');
  await page.locator('#question').fill('等待这个请求');
  await page.locator('#send').click();
  await page.locator('#new-task').click();
  await page.waitForTimeout(400);
  check(await page.locator('#answer').isHidden(), 'late answer returned after new task');
  await page.locator('#question').fill('失败时保留这段文字');
  await page.locator('#send').click();
  await page.locator('#error-panel').waitFor({state: 'visible'});
  check(await page.locator('#question').inputValue() === '失败时保留这段文字', 'failed request lost text');
  check(await page.locator('#retry').isVisible(), 'failed request cannot retry');
  check(errors.length === 0, `page errors: ${errors.join('; ')}`);
  await page.unroute('**/task/turn'); await page.unroute('**/task/health');
  await page.evaluate(() => {localStorage.removeItem('ss_cfg'); localStorage.removeItem('secondsight_v2_preferences');});
  await page.goto('http://127.0.0.1:7862/eval-v2.html');
  await page.waitForFunction(() => document.querySelectorAll('.case').length === 20);
  check(await page.locator('.case').count() === 20, 'evaluation case count mismatch');
  check(await page.locator('#run-all').isDisabled(), 'unconfigured live evaluation is enabled');
  if (failures.length) throw new Error(failures.join('\n'));
  return {passed: true, requests: requests.length, cases: 20, viewport: '390x844', largestText: true,
    limitation: 'HTTP fixture UI checks only; no live AI, microphone, speaker or physical screen reader verification'};
}
