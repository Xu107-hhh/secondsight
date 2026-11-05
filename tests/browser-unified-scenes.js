/* Playwright CLI run-code fixture. This file supplies a canvas-backed synthetic
   camera and fixed replies; it checks UI actions/focus, not physical devices. */
async (page) => {
  page.setDefaultTimeout(12000);
  let step = 'setup';
  try {
  await page.unrouteAll({ behavior: 'wait' });
  const entry = page.url();
  const byId = id => page.locator(`#${id}`);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const submissions = [];
  const measurements = [];
  const errors = [];
  const waitForCamera = async () => {
    try { await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0); }
    catch (error) { throw new Error(`合成相机未就绪：${await byId('camera-help').innerText()}。本fixture需要浏览器支持canvas.captureStream。原错误：${error.message}`); }
  };
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!constraints.video) return original(constraints);
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      const stream = canvas.captureStream(5), context = canvas.getContext('2d');
      const draw = () => { context.fillStyle = '#d9cfc2'; context.fillRect(0, 0, 640, 480); context.fillStyle = '#2c2925'; context.fillRect(160, 120, 320, 240); };
      draw();
      const timer = setInterval(() => { if (stream.getVideoTracks()[0].readyState === 'ended') clearInterval(timer); else draw(); }, 200);
      return stream;
    };
  });
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/visual', route => route.fulfill({ json: {
    text: '画面里是一张辅具说明页，可以读文字或继续问这张图。', has_content: true,
  } }));
  await page.route('**/task/turn', route => {
    const body = route.request().postDataJSON();
    submissions.push(body);
    if (body.action === 'travel_draft') {
      const air = /航班/.test(body.text);
      const state = body.state || { id: 'ui-scene-travel', revision: 0, status: 'active', domain: 'travel', goal: '行程草稿', journey: { legs: [] } };
      return route.fulfill({ json: { state, answer: '请确认行程', speech: '', evidence: [], missing: [], next_steps: [], warnings: [], changes: [],
        travel_draft: { task_id: state.id, base_revision: state.revision, summary: '请核对实际行程条件', missing: [], remove_ids: [], upserts: [{ id: 'leg-1', mode: air ? 'air' : 'rail', operator: air ? 'CA' : 'CR', marketing_carrier: air ? 'CA' : null, services: air ? ['visual_assistance', 'guide_dog'] : ['visual_assistance'], scope: 'mainland_domestic', departure_at: '2026-11-08T10:00:00+08:00' }] } } });
    }
    const travel = Boolean(body.travel_update);
    if (travel) check(body.text === '' && body.travel_update.task_id === body.state.id && body.travel_update.base_revision === body.state.revision, 'travel confirmation lost its binding');
    const answer = travel
      ? body.travel_update.upserts[0].mode === 'air' ? '请联系国航确认本次导盲犬及视障服务，尚未预约。' : '可通过铁路12306线上申请重点旅客服务，办理以铁路核验为准。'
      : '照片中的型号为 Snow 12。所选套餐与朗读激活状态还需确认，可以请卖家演示。';
    const result = {
      state: { id: travel ? body.state.id : 'ui-scene-test', revision: travel ? body.state.revision + 1 : submissions.length, status: 'active',
        domain: travel ? 'travel' : 'aid', goal: travel ? '查询进站引导' : '核对辅具配置' },
      answer, speech: answer, warnings: [], changes: [], missing: ['请确认实际条件'], next_steps: ['核对依据'],
      evidence: [{ source_id: 'ui-test-source', title: travel ? '12306重点旅客服务说明' : '厂商说明页',
        url: travel ? 'https://kyfw.12306.cn/otn/view/icentre_qxyyInfo.html' : 'https://www.zoomax.com/',
        quote: '用于验证界面中来源入口的固定回复。' }],
    };
    if (travel) {
      result.state.journey = { legs: body.travel_update.upserts };
      result.journey_view = { changed_leg_ids: body.travel_update.upserts.map(leg => leg.id), legs: body.travel_update.upserts.map(leg => ({ ...leg, result: { answer, evidence: result.evidence, missing: result.missing, next_steps: result.next_steps, warnings: [], evaluated_at: '2026-11-05T18:00:00+08:00', status: 'needs_info' } })) };
    }
    return route.fulfill({ json: result });
  });

  const layout = async (scene, width, height) => {
    const measurement = await page.evaluate(() => {
      const dock = document.querySelector('.interaction-dock').getBoundingClientRect();
      return {
        scene: document.body.dataset.scene, width: innerWidth, height: innerHeight,
        scrollWidth: document.documentElement.scrollWidth, dockTop: dock.top,
        targets: ['mic', 'upload', 'type-question'].map(id => {
          const el = document.getElementById(id), rect = el.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return { id, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom,
            reachable: el.contains(hit) };
        }),
      };
    });
    check(measurement.scene === scene, `scene did not switch to ${scene}`);
    check(measurement.scrollWidth <= width, `${scene} horizontal overflow at ${width}`);
    for (const target of measurement.targets) {
      check(target.width >= 48 && target.height >= 48, `${scene} ${target.id} smaller than 48px`);
      check(target.top >= 0 && target.bottom <= height && target.reachable,
        `${scene} ${target.id} obstructed or off-screen at ${width}`);
    }
    measurements.push(measurement);
  };
  const answerVisible = async () => {
    await byId('answer').waitFor();
    const label = await page.evaluate(() => `${document.body.dataset.scene} at ${innerWidth}×${innerHeight}`);
    check(await byId('answer-text').evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= document.querySelector('.interaction-dock').getBoundingClientRect().top;
    }), `${label} answer is hidden behind the dock`);
    const submitted = submissions.at(-1);
    check((await byId('question-echo').innerText()).trim() === submitted.text, 'user question bubble lost its text');
    await byId('answer-expand').click();
    await byId('evidence-summary').click();
    const source = byId('evidence-list').locator('a');
    await source.scrollIntoViewIfNeeded();
    check(await source.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }), `${label} source link is not reachable`);
  };

  for (const [width, height] of [[390, 844], [320, 568]]) {
    step = `${width}x${height}: look setup`;
    await page.setViewportSize({ width, height });
    await page.goto(entry);
    await layout('look', width, height);
    step = `${width}x${height}: look camera`;
    await byId('open-camera').click();
    await waitForCamera();
    step = `${width}x${height}: look realtime consent and quick description`;
    await byId('realtime-toggle').click();
    await byId('realtime-consent').waitFor();
    await byId('realtime-cancel').click();
    await byId('quick-describe').click();
    await byId('quick-result-text').filter({ hasText: '辅具说明页' }).waitFor();
    check(await byId('camera-video').evaluate(el => el.srcObject?.active), 'quick look stopped the camera');

    step = `${width}x${height}: aid setup`;
    await page.goto(entry);
    await byId('scene-aid').click();
    await layout('aid', width, height);
    step = `${width}x${height}: aid camera`;
    await byId('aid-start-camera').click();
    await waitForCamera();
    check(await byId('aid-check-config').isVisible(), 'camera has no configuration action');
    await byId('close-camera').click();
    step = `${width}x${height}: aid upload and answer`;
    await byId('photo-files').evaluate(input => input.addEventListener('click', event => {
      event.preventDefault();
      input.dataset.openRequested = 'true';
    }));
    await byId('aid-start-upload').click();
    check(await byId('photo-files').getAttribute('data-open-requested') === 'true', 'aid upload did not open its file input');
    await byId('photo-files').setInputFiles('docs/validation-pack/assets/m02.webp');
    await byId('status').filter({ hasText: /照片已添加|已添加/ }).waitFor();
    await byId('aid-check-config').click();
    await answerVisible();
    check(submissions.at(-1).images.length === 1, 'configuration action lost the uploaded image');

    for (const [example, pattern, mode] of [['24', /国内高铁.*24.*小时/, 'rail'], ['4', /国内航班.*现改成国航.*CA/, 'air']]) {
      step = `${width}x${height}: travel ${mode} draft`;
      await page.goto(entry);
      await byId('scene-travel').click();
      await layout('travel', width, height);
      const before = submissions.length;
      await byId(`travel-hours-${example}`).click();
      const draft = await byId('question').inputValue();
      check(pattern.test(draft), 'travel shortcut did not fill the selected railway/airline-change scenario');
      check(!/已购票|已有车票|已经买票/.test(draft), 'time shortcut invented ticket status');
      check(submissions.length === before, 'time shortcut submitted before the editable draft was confirmed');
      await byId('send').click();
      await byId('journey-confirm').waitFor();
      check(submissions.at(-1).action === 'travel_draft' && submissions.length === before + 1, 'sending a travel example must only prepare a draft');
      check(await byId('answer').isHidden(), 'unconfirmed travel draft must not appear as an answer');
      check(await byId('journey-1-mode').inputValue() === mode, 'draft selected the wrong transport mode');
      step = `${width}x${height}: travel ${mode} confirmation and source`;
      await byId('journey-confirm').click(); await byId('journey-results').waitFor();
      check(submissions.length === before + 2 && submissions.at(-1).travel_update, 'conditions must be explicitly confirmed before evaluation');
      await byId('journey-results').locator('summary').click();
      const source = byId('journey-results').locator('a'); await source.scrollIntoViewIfNeeded();
      check(await source.evaluate(el => { const rect = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)); }), 'travel source must remain reachable');
      check(submissions.at(-1).images.length === 0, 'travel reused an aid image');
    }
  }
  check(!errors.length, errors.join('\n'));
  return { measurements, submitted_questions: submissions.map(item => item.text), errors };
  } catch (error) { throw new Error(`[unified-scenes ${step}] ${error.message}`); }
}
