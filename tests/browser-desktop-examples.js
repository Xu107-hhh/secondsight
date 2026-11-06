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
    check(body.action !== 'travel_draft' && !body.travel_update, 'current UI must not submit itinerary actions');
    const response = { state: { id: body.state?.id || 'example-test', revision: submissions.length, status: 'active', domain: body.action === 'travel_info' ? 'travel' : 'aid', goal: '示例测试' }, answer: '当前请求生成的测试回答', speech: '', evidence: [], missing: [], next_steps: [], warnings: [], changes: [] };
    return route.fulfill({ json: response });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const cases = [
    ['look', 'example-look-find', /遥控器/, 1],
    ['look', 'example-look-read', /文字|说明/, 1],
    ['aid', 'example-aid-device', /Snow 12/, 1],
    ['aid', 'example-aid-manual', /版本|激活/, 1],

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
    await page.locator('#desktop-chat .chat-answer .chat-message-text').waitFor({ state: 'visible' });
    check(submissions.length === previous + 1, `${id}: unexpected extraction/confirmation request count`);
    check(submissions.at(-1).images.length === images, `${id}: wrong submitted image count`);
  }
  // Preparation topics query knowledge directly; selecting transport or airline does not submit.
  for (const mode of ['metro', 'bus', 'taxi', 'rail', 'air', 'coach', 'ferry', 'walk']) {
    await page.goto(entry); await byId('scene-travel').click();
    const previous = submissions.length;
    await byId('travel-browse').click();
    await byId(`travel-mode-${mode}`).click();
    if (mode === 'air') await byId('travel-carrier-CA').click();
    check(submissions.length === previous, `${mode}: choosing transport must not submit a request`);
    check(await byId('journey-draft').count() === 0, `${mode}: browsing topics must not require a form`);
    await byId('travel-topic-visual_assistance').click();
    await page.locator('#desktop-chat .chat-answer .chat-message-text').waitFor({ state: 'visible' });
    check(submissions.length === previous + 1 && submissions.at(-1).action === 'travel_info', `${mode}: topic must fetch preparation guidance directly`);
    check(submissions.at(-1).travel_info.mode === mode && submissions.at(-1).travel_info.service === 'visual_assistance', `${mode}: selected topic lost`);
    check(submissions.at(-1).images.length === 0 && !submissions.at(-1).travel_update, `${mode}: knowledge browsing must not confirm an itinerary`);
    check(await byId('journey-draft').count() === 0, `${mode}: guidance unexpectedly opened a form`);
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
  return { suite: 'desktop-examples', cases: cases.length + 8, requests: submissions.length, sampleFailure: 'recoverable', errors };
}
