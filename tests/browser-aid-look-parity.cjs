#!/usr/bin/env node
'use strict';

// Actual DOM/layout with fake camera and controlled replies. No live model calls.
// NODE_PATH=/Users/juncheneto/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules \
//   node tests/browser-aid-look-parity.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE = new URL(process.env.SECONDSIGHT_URL || 'http://127.0.0.1:7893').origin;
const OUT = process.env.OUTPUT_DIR || path.join(__dirname, '..', '本地讨论记录', '辅具前端对齐', '浏览器验收');
const LONG = '已知条件：预算20元以内；展开长度至少1.2米。卖家未确认是否伸缩，不能把折叠当作伸缩。\n'.repeat(28)
  + '完整回答末句：保留数字、单位、否定与适用条件。';
const SOURCE_QUOTE = '这是受控界面验收资料，不代表任何真实商品参数。';
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGP8//8/AwMDEwMYAAAkBgMBXaJOiAAAAABJRU5ErkJggg==', 'base64');

function reply(input, id, revision) {
  const travel = input.action === 'travel_info';
  const answer = travel ? '公交准备测试：请提前向当地运营方确认协助方式。'
    : revision === 1 ? LONG : '后续回答：' + input.text;
  const state = { id, revision, status: 'active', domain: travel ? 'travel' : input.scene === 'aid' ? 'aid' : 'general',
    category: travel ? 'bus' : 'cane', goal: travel ? '公交出行准备' : '当前对话', facts: [],
    shopping: travel ? undefined : { active: input.scene === 'aid', needs: [{ key: 'budget', value: '20元以内' }],
      objects: [{ id: 'A', category: 'cane', identity: null, experiences: [], seller_claims: [], details: [], observations: [] }],
      current_object_id: 'A', action_constraints: [] } };
  return { state, answer, speech: answer, evidence: [{ source_id: 'controlled-source', title: '本轮受控资料',
    url: 'https://example.com/controlled-source', verified_on: '2026-11-06', location: '测试资料第1页', quote: SOURCE_QUOTE }],
    missing: ['当前商品的展开长度'], next_steps: ['可以提供商品说明继续核对。'], changes: [], warnings: [], comparisons: [],
    ...(travel ? { travel_info: input.travel_info } : {}) };
}

async function editor(page) {
  const input = page.locator('#question');
  if (!await input.isVisible()) await page.locator('#type-question').click();
  await input.waitFor({ state: 'visible' });
  await input.click();
  const bounds = await input.boundingBox();
  const visible = await page.evaluate(() => ({ width: innerWidth, height: visualViewport?.height || innerHeight }));
  assert.ok(bounds && bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= visible.width + 1
    && bounds.y + bounds.height <= visible.height + 1, '主输入框超出当前可见区域');
  const unobstructed = await input.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return hit === node || node.contains(hit);
  });
  assert.ok(unobstructed, '主输入框被其他浮层遮挡');
  return input;
}

async function send(page, text) {
  await (await editor(page)).fill(text);
  const pending = page.waitForResponse(res => new URL(res.url()).pathname === '/task/turn');
  await page.locator('#send').click();
  return pending;
}

async function noRedundantPresentation(page, { scene, mobile }) {
  if (scene !== 'aid' && !mobile) return; // Desktop look keeps its existing mainline presentation.
  for (const selector of ['#answer', '#relisten', '#answer-expand', '#quick-expand', '#quick-replay',
    '#task-panel', '#history-panel', '#question-echo', '#result-options', '#desktop-query-actions']) {
    assert.equal(await page.locator(selector).isVisible(), false, `${selector} 不应重复显示在对话流之外`);
  }
  for (const node of await page.locator('#desktop-chat .chat-actions').all()) {
    assert.equal(await node.isVisible(), false, '消息下仍有重复重听/问图片按钮');
  }
  if (scene === 'aid') {
    for (const selector of ['#aid-check-config', '#aid-compare', '#aid-add-photo', '#aid-entry-panel']) {
      const node = page.locator(selector);
      if (await node.count()) assert.equal(await node.isVisible(), false, `${selector} 仍暴露多余的显式步骤`);
    }
  }
}

async function ensureCamera(page, scene) {
  if (scene === 'look' && page.viewportSize().width <= 780) {
    // Mobile look opens automatically; its temporary permission button disappears.
    // Wait for that existing lifecycle instead of racing it with a manual click.
    await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0
      && document.querySelector('#camera-video').srcObject?.getVideoTracks().some(track => track.readyState === 'live'));
    return;
  }
  const ready = () => page.locator('#camera-video').evaluate(video => video.videoWidth > 0
    && video.srcObject?.getVideoTracks().some(track => track.readyState === 'live'));
  if (scene === 'aid') {
    assert.equal(await ready(), false, '进入选辅具不应自动取景');
    assert.equal(await page.locator('#realtime-toggle').getAttribute('aria-pressed'), 'false', '进入选辅具不应自动开麦');
  }
  if (!await ready()) {
    let clicked = false;
    for (const selector of ['#open-camera', '#desktop-camera', '#aid-start-camera']) {
      if (await page.locator(selector).isVisible()) { await page.locator(selector).click(); clicked = true; break; }
    }
    assert.ok(clicked, `${scene} 缺少现有相机入口`);
  }
  await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
}

async function verifyScenario(browser, spec) {
  const name = `${spec.scene}-${spec.width}-${spec.font}`;
  const context = await browser.newContext({ viewport: { width: spec.width, height: 844 },
    isMobile: spec.mobile, hasTouch: spec.mobile, permissions: ['camera', 'microphone'], serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const result = { name, status: 'running', requests: [], errors: [], unexpectedNetwork: [], checks: [] };
  let previous = null, revision = 0, failOnce = true, failedInput;
  const requests = [];
  page.on('pageerror', error => result.errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(font => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ font, rate: 1, autoSpeak: false }));
    // The layout test needs a stable, drawable frame; hardware selection has its own suite.
    navigator.mediaDevices.enumerateDevices = async () => [];
    navigator.mediaDevices.getUserMedia = async ({ video, audio }) => {
      if (!video || audio) throw new Error('Unexpected media request during typed camera test');
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      const ctx = canvas.getContext('2d');
      const paint = () => { ctx.fillStyle = '#42556b'; ctx.fillRect(0, 0, 640, 480); };
      paint(); const stream = canvas.captureStream(4); const timer = setInterval(paint, 250);
      const track = stream.getVideoTracks()[0], stop = track.stop.bind(track);
      track.stop = () => { clearInterval(timer); stop(); };
      return stream;
    };
  }, spec.font);
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== BASE) {
      result.unexpectedNetwork.push(url.origin + url.pathname); return route.abort('blockedbyclient');
    }
    if (url.pathname === '/task/health') return route.fulfill({ json: { ok: true, local_ocr: false } });
    if (url.pathname === '/task/turn') {
      const input = request.postDataJSON(); requests.push(input);
      try {
        assert.equal(Object.hasOwn(input, 'shopping_entry'), false, '展示变更不应增加分流字段');
        if (input.action === 'travel_info') {
          assert.equal(input.state, null, '切换出行应保留主线的新任务行为');
          return route.fulfill({ json: reply(input, 'travel-smoke', 1) });
        }
        assert.equal(input.scene, spec.scene, '展示修改改变了场景提交');
        assert.deepEqual(input.state, previous, '连续提问或材料操作丢失/修改了任务状态');
        if (input.text === '请测试失败后重试' && failOnce) {
          failOnce = false; failedInput = input;
          return route.fulfill({ status: 503, json: { detail: '受控失败，请重试。' } });
        }
        if (input.text === '请测试失败后重试') assert.deepEqual(input, failedInput, '重试未保留原请求');
        revision++;
        const data = reply(input, name, revision);
        previous = JSON.parse(JSON.stringify(data.state));
        return route.fulfill({ json: data });
      } catch (error) {
        result.errors.push(error.message);
        return route.fulfill({ status: 422, json: { detail: error.message } });
      }
    }
    if (!['GET', 'HEAD'].includes(request.method())) {
      result.unexpectedNetwork.push(`${request.method()} ${url.pathname}`); return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    if (spec.scene !== 'look') await page.locator(`#scene-${spec.scene}`).click();
    await page.waitForFunction(scene => document.body.dataset.scene === scene, spec.scene);
    await ensureCamera(page, spec.scene);
    assert.equal((await send(page, '请核对这根盲杖的说明，预算20元以内。')).status(), 200);
    const rows = page.locator('#desktop-chat .chat-turn');
    const firstAnswer = rows.first().locator('.chat-answer-text');
    await firstAnswer.waitFor({ state: 'visible' });
    assert.equal(await firstAnswer.textContent(), LONG, '长回答正文被截断或改写');
    assert.ok(requests[0].images.length, '现有相机画面未随提问提交');
    result.metrics = await page.locator('#desktop-chat').evaluate(log => {
      const text = log.querySelector('.chat-answer-text'), box = log.getBoundingClientRect();
      const dock = document.getElementById('interaction-dock').getBoundingClientRect();
      return { clientHeight: log.clientHeight, scrollHeight: log.scrollHeight,
        lineClamp: getComputedStyle(text).webkitLineClamp, font: getComputedStyle(text).fontSize,
        answerBottom: box.bottom, dockTop: dock.top };
    });
    assert.ok(['none', ''].includes(result.metrics.lineClamp), '消息仍有行数截断');
    if (spec.mobile) {
      assert.ok(result.metrics.scrollHeight > result.metrics.clientHeight, '长对话未形成可滚动区域');
      if (spec.font === 'normal') assert.ok(result.metrics.answerBottom <= result.metrics.dockTop + 2, '对话覆盖主输入区');
      await page.locator('#desktop-chat').evaluate(log => { log.scrollTop = 0; });
      assert.ok(await page.locator('#desktop-chat').evaluate(log => log.scrollTop < 1), '不能滚回长文本开头');
      await page.locator('#desktop-chat').evaluate(log => { log.scrollTop = log.scrollHeight; });
      assert.ok(await page.locator('#desktop-chat').evaluate(log => log.scrollTop > 0), '不能滚到长文本末尾');
    }
    if (spec.font === 'largest') assert.ok(parseFloat(result.metrics.font) > 16, '最大字号未应用于对话');
    await noRedundantPresentation(page, spec);
    const evidence = rows.first().locator('.chat-evidence');
    await evidence.locator(':scope > summary').click();
    await evidence.locator('.source-excerpt > summary').click();
    assert.equal(await evidence.locator('.source-excerpt-body').innerText(), SOURCE_QUOTE, '消息来源无法展开');
    assert.ok(await evidence.locator('.source-link').isVisible(), '来源链接不可见');
    result.checks.push('完整长文本与滚动', '无重复结果卡或操作按钮', '来源可展开');
    await page.screenshot({ path: path.join(OUT, `${name}-source.png`), fullPage: true });

    assert.equal((await send(page, '预算仍是20元以内，继续看看。')).status(), 200);
    await rows.nth(1).locator('.chat-answer-text').waitFor({ state: 'visible' });
    assert.equal(await rows.count(), 2);
    assert.equal(await firstAnswer.textContent(), LONG, '新回答覆盖了上一条正文');
    assert.ok(await evidence.evaluate(node => node.open), '新回答意外收起历史来源');
    assert.equal((await send(page, '请测试失败后重试')).status(), 503);
    const retry = rows.nth(2).locator('.chat-retry');
    await retry.waitFor({ state: 'visible' });
    const pendingRetry = page.waitForResponse(res => new URL(res.url()).pathname === '/task/turn');
    await retry.click(); assert.equal((await pendingRetry).status(), 200);
    await rows.nth(2).locator('.chat-answer-text').waitFor({ state: 'visible' });
    assert.equal(await rows.count(), 3, '重试重复创建用户消息');
    await noRedundantPresentation(page, spec);
    result.checks.push('连续消息与同一任务状态', '失败可见且同消息重试');

    if (spec.scene === 'aid') {
      await page.locator('#photo-files').setInputFiles({ name: 'material.png', mimeType: 'image/png', buffer: PHOTO });
      await page.waitForFunction(() => document.querySelectorAll('#photos .photo-item').length === 1
        && !document.getElementById('send').disabled);
      await page.locator('#more').click();
      await page.locator('#more-materials').click();
      assert.ok(await page.locator('#materials-panel').isVisible(), '材料管理被整体隐藏');
      assert.ok(await page.locator('#materials-panel').evaluate(node => node.open), '材料管理未展开');
      await page.screenshot({ path: path.join(OUT, `${name}-materials.png`), fullPage: true });
      await page.locator('#photos .photo-item').getByRole('button', { name: /^移除/ }).click();
      assert.equal(await page.locator('#photos .photo-item').count(), 0, '材料无法移除');
      assert.equal((await send(page, '移除资料后继续核对')).status(), 200);
      await rows.nth(3).locator('.chat-answer-text').waitFor({ state: 'visible' });
      assert.equal(requests.at(-1).state.shopping.needs[0].value, '20元以内', '材料操作丢失预算');
      assert.equal(requests.at(-1).state.shopping.objects[0].id, 'A', '材料操作丢失候选');
      result.checks.push('材料管理可打开并实际移除', '材料操作后任务不丢失');
      if (spec.mobile) {
        assert.equal(await page.locator('.mobile-welcome').isVisible(), false, '纯文字对话仍与欢迎插画重叠');
        assert.ok(await page.locator('#open-camera').isVisible(), '纯文字对话丢失返回相机入口');
      }
      await page.locator('#more').click();
      assert.ok(await page.locator('#more-export-result').isVisible(), '更多中丢失导出入口');
      await page.locator('#more-save-result').click();
      await page.locator('#more-save-status').filter({ hasText: '已保存' }).waitFor({ state: 'visible' });
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('secondsight_saved_results_v1') || '[]'));
      assert.equal(saved.length, 1, '保存动作没有写入浏览器保存记录');
      assert.equal(saved[0].result.answer, '后续回答：移除资料后继续核对', '保存的不是当前回答');
      assert.equal(saved[0].sources[0].quote, SOURCE_QUOTE, '保存时丢失来源');
      await page.screenshot({ path: path.join(OUT, `${name}-saved.png`), fullPage: true });
      await page.locator('#open-saved').click();
      await page.locator('#saved-dialog').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#saved-list .saved-row').count(), 1, '保存清单无法回读');
      await page.locator('#close-saved').click();
      result.checks.push('更多中保存成功且清单可回读', '导出入口保留但未下载');
    }
    await editor(page);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '页面横向溢出');
    result.checks.push('主输入可见且无遮挡');
    await page.screenshot({ path: path.join(OUT, `${name}-conversation.png`), fullPage: true });

    if (spec.scene === 'aid' && spec.font === 'normal' && (spec.width === 390 || !spec.mobile)) {
      await page.locator('#scene-travel').click();
      assert.ok(await page.locator('#travel-guide').isVisible(), '出行入口被展示修改影响');
      assert.equal(await page.locator('[id^="travel-mode-"]').count(), 8, '出行方式列表异常');
      await page.locator('#travel-browse').click();
      await page.locator('#travel-mode-bus').click();
      const pending = page.waitForResponse(res => new URL(res.url()).pathname === '/task/turn');
      await page.locator('#travel-topic-visual_assistance').click();
      assert.equal((await pending).status(), 200);
      const display = page.locator(spec.mobile ? '#answer-text' : '#desktop-chat .chat-answer-text');
      await display.filter({ hasText: '公交准备测试' }).waitFor({ state: 'visible' });
      result.checks.push('出行基本查询保持可用');
      await page.screenshot({ path: path.join(OUT, `${name}-travel.png`), fullPage: true });
    }
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.unexpectedNetwork, []);
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed'; result.failure = error.stack || String(error);
    await page.screenshot({ path: path.join(OUT, `${name}-failure.png`), fullPage: true }).catch(() => {});
  } finally {
    result.requests = requests.map(input => ({ scene: input.scene, text: input.text, action: input.action,
      imageCount: input.images.length, stateId: input.state?.id, revision: input.state?.revision,
      hasShoppingEntry: Object.hasOwn(input, 'shopping_entry') }));
    await context.close();
  }
  return result;
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const report = { scope: '真实页面、模拟相机、受控响应；不验证真实模型、硬件或读屏', startedAt: new Date().toISOString(), cases: [] };
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    for (const scene of ['look', 'aid']) {
      for (const width of [320, 390]) for (const font of ['normal', 'largest']) {
        report.cases.push(await verifyScenario(browser, { scene, width, font, mobile: true }));
      }
      report.cases.push(await verifyScenario(browser, { scene, width: 1440, font: 'normal', mobile: false }));
    }
  } finally { await browser.close(); }
  report.finishedAt = new Date().toISOString();
  report.passed = report.cases.length === 10 && report.cases.every(item => item.status === 'passed');
  await fs.writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, report: path.join(OUT, 'report.json'),
    cases: report.cases.map(item => ({ name: item.name, status: item.status, failure: item.failure?.split('\n')[0] })) }, null, 2));
  if (!report.passed) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
