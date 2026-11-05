/* UI-only examples checks. All model answers are fixtures, never paid calls. */
async (page) => {
  page.setDefaultTimeout(12000);
  await page.unrouteAll({ behavior: 'wait' });
  const entry = page.url(), submissions = [], errors = [];
  const check = (value, message) => { if (!value) throw new Error(message); };
  const byId = id => page.locator(`#${id}`);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 })));
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/turn', route => {
    const body = route.request().postDataJSON(); submissions.push(body);
    if (body.action === 'travel_draft') {
      const air = /航班/.test(body.text);
      return route.fulfill({ json: { state: { id: 'example-travel', revision: 0, status: 'active', domain: 'travel', goal: '示例行程', journey: { legs: [] } }, answer: '请确认行程', speech: '', evidence: [], missing: [], next_steps: [], warnings: [], changes: [],
        travel_draft: { task_id: 'example-travel', base_revision: 0, summary: '请逐项核对后确认', missing: [], remove_ids: [], upserts: [{ id: 'leg-1', mode: air ? 'air' : 'rail', operator: air ? 'CA' : 'CR', marketing_carrier: air ? 'CA' : null, services: air ? ['visual_assistance', 'guide_dog'] : ['visual_assistance'], scope: 'mainland_domestic', departure_at: '2026-11-08T10:00:00+08:00' }] } } });
    }
    if (body.travel_update) check(body.text === '' && body.travel_update.task_id === body.state.id, 'confirmation must use a bound structured update');
    const response = { state: { id: body.travel_update ? body.state.id : 'example-test', revision: body.travel_update ? body.state.revision + 1 : submissions.length, status: 'active', domain: body.travel_update ? 'travel' : 'aid', goal: '示例测试' }, answer: '当前请求生成的测试回答', speech: '', evidence: [], missing: [], next_steps: [], warnings: [], changes: [] };
    if (body.travel_update) {
      response.state.journey = { legs: body.travel_update.upserts };
      response.journey_view = { changed_leg_ids: body.travel_update.upserts.map(leg => leg.id), legs: body.travel_update.upserts.map(leg => ({ ...leg, result: { answer: '确认后生成的本段结果', evidence: [], missing: [], next_steps: [], warnings: [], evaluated_at: '2026-11-05T18:00:00+08:00', status: 'has_guidance' } })) };
    }
    return route.fulfill({ json: response });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const cases = [
    ['look', 'example-look-find', /遥控器/, 1],
    ['look', 'example-look-read', /文字|说明/, 1],
    ['aid', 'example-aid-device', /Snow 12/, 1],
    ['aid', 'example-aid-manual', /版本|激活/, 1],
    ['travel', 'example-travel-24', /国内高铁.*24.*小时.*草稿.*确认/, 0],
    ['travel', 'example-travel-4', /国内航班.*现改成国航实际承运.*CA.*草稿.*确认/, 0],
  ];
  for (const [scene, id, pattern, images] of cases) {
    await page.goto(entry);
    await byId('scene-' + scene).click();
    const previous = submissions.length;
    await byId(id).click();
    await page.waitForFunction(() => document.querySelector('#send').disabled === false && document.querySelector('#question').value.length > 0);
    check(pattern.test(await byId('question').inputValue()), `${id}: wrong draft`);
    check(await byId('photos').locator('.photo-item').count() === images, `${id}: incorrect images`);
    check(submissions.length === previous, `${id}: must not auto-submit or use canned answers`);
    check(await page.locator('#desktop-chat .chat-turn').count() === 0, `${id}: must not show a prerecorded answer`);
    if (images) {
      await byId('desktop-attachment').click();
      check(await byId('materials-panel').isVisible(), `${id}: desktop materials inaccessible`);
    }
    await byId('send').click();
    if (scene === 'travel') {
      await byId('journey-confirm').waitFor();
      check(submissions.length === previous + 1 && submissions.at(-1).action === 'travel_draft', `${id}: send must only prepare a draft`);
      check(await page.locator('#desktop-chat .chat-answer .chat-message-text').count() === 0, `${id}: unconfirmed draft became an answer`);
      await byId('journey-confirm').click();
    }
    await page.locator('#desktop-chat .chat-answer .chat-message-text').waitFor({ state: 'visible' });
    check(submissions.length === previous + (scene === 'travel' ? 2 : 1), `${id}: unexpected extraction/confirmation request count`);
    check(submissions.at(-1).images.length === images, `${id}: wrong submitted image count`);
  }
  // A missing sample must not leave the composer blocked, or invent a result.
  await page.goto(entry);
  await page.route('**/examples/snow12-device.webp', route => route.fulfill({ status: 404, body: 'missing test sample' }));
  await byId('scene-aid').click();
  const previous = submissions.length;
  await byId('example-aid-device').click();
  await byId('status').filter({ hasText: /加载|读取|重试|失败/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector('#send').disabled);
  check(submissions.length === previous, 'failed sample should not submit');
  check(await byId('photos').locator('.photo-item').count() === 0, 'failed sample should not create a photo');
  check(await byId('question').inputValue() !== '', 'keep the example question editable after image failure');
  check(errors.length === 0, `page errors: ${errors.join('; ')}`);
  return { suite: 'desktop-examples', cases: cases.length, requests: submissions.length, sampleFailure: 'recoverable', errors };
}
