/* Playwright CLI run-code fixture. Open the local app with fake camera media.
   Model replies are fixed here so this checks UI actions and focus independently. */
async (page) => {
  const entry = page.url();
  const byId = id => page.locator(`#${id}`);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const submissions = [];
  const measurements = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences',
    JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 })));
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/visual', route => route.fulfill({ json: {
    text: '画面里是一张辅具说明页，可以读文字或继续问这张图。', has_content: true,
  } }));
  await page.route('**/task/turn', route => {
    const body = route.request().postDataJSON();
    submissions.push(body);
    const travel = /高铁|发车|进站|旅客/.test(body.text);
    const answer = travel
      ? /4\s*小时/.test(body.text) ? '请到实际乘车站现场提出进站引导申请，办理以铁路核验为准。'
        : '可通过铁路12306线上申请重点旅客服务，办理以铁路核验为准。'
      : '照片中的型号为 Snow 12。所选套餐与朗读激活状态还需确认，可以请卖家演示。';
    return route.fulfill({ json: {
      state: { id: 'ui-scene-test', revision: submissions.length, status: 'active',
        domain: travel ? 'travel' : 'aid', goal: travel ? '查询进站引导' : '核对辅具配置' },
      answer, speech: answer, warnings: [], changes: [], missing: ['请确认实际条件'], next_steps: ['核对依据'],
      evidence: [{ source_id: 'ui-test-source', title: travel ? '12306重点旅客服务说明' : '厂商说明页',
        url: travel ? 'https://kyfw.12306.cn/otn/view/icentre_qxyyInfo.html' : 'https://www.zoomax.com/',
        quote: '用于验证界面中来源入口的固定回复。' }],
    } });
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
    await page.setViewportSize({ width, height });
    await page.goto(entry);
    await layout('look', width, height);
    await byId('open-camera').click();
    await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
    await byId('realtime-toggle').click();
    await byId('realtime-consent').waitFor();
    await byId('realtime-cancel').click();
    await byId('quick-describe').click();
    await byId('quick-result-text').filter({ hasText: '辅具说明页' }).waitFor();
    check(await byId('camera-video').evaluate(el => el.srcObject?.active), 'quick look stopped the camera');

    await page.goto(entry);
    await byId('scene-aid').click();
    await layout('aid', width, height);
    await byId('aid-start-camera').click();
    await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
    check(await byId('aid-check-config').isVisible(), 'camera has no configuration action');
    await byId('close-camera').click();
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

    for (const hours of [24, 4]) {
      await page.goto(entry);
      await byId('scene-travel').click();
      await layout('travel', width, height);
      const before = submissions.length;
      await byId(`travel-hours-${hours}`).click();
      const draft = await byId('question').inputValue();
      check(draft.includes(String(hours)), 'time shortcut did not fill the selected time');
      check(!/已购票|已有车票|已经买票/.test(draft), 'time shortcut invented ticket status');
      check(submissions.length === before, 'time shortcut submitted before the editable draft was confirmed');
      await byId('send').click();
      await answerVisible();
      check(submissions.at(-1).images.length === 0, 'travel reused an aid image');
    }
  }
  check(!errors.length, errors.join('\n'));
  return { measurements, submitted_questions: submissions.map(item => item.text), errors };
}
