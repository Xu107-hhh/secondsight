/* Playwright CLI run-code fixture. Use a desktop-pointer browser with fake camera
   and microphone media. API/RTC replies are fixtures: no live model calls. */
async (page) => {
  page.setDefaultTimeout(15000);
  const entry = page.url(), errors = [], measurements = [], submissions = [];
  const byId = id => page.locator(`#${id}`);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  let releaseWaiting, waitingReceived;
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: true } }));
  await page.route('**/realtime/session', route => route.fulfill({ contentType: 'application/sdp', body: 'v=0\r\no=mock\r\n' }));
  await page.route('**/task/visual', route => route.fulfill({ json: {
    text: route.request().postDataJSON().kind === 'read' ? '测试原文：Snow 12，所选套餐待确认。' : '测试描述：桌面上有一本说明书。',
    has_content: true,
  } }));
  await page.route('**/task/turn', async route => {
    const body = route.request().postDataJSON(); submissions.push(body);
    if (body.text === '等待取消测试') await new Promise(resolve => { releaseWaiting = resolve; waitingReceived?.(); });
    try {
      await route.fulfill({ json: {
        state: { id: 'desktop-layout', revision: submissions.length, status: 'active', domain: 'aid', goal: '布局测试' },
        answer: body.text === '等待取消测试' ? '不应出现的迟到回答' : '测试回答：先核对已选配置，再询问卖家是否含朗读功能。'.repeat(6),
        speech: '布局测试回答。', missing: [], next_steps: [], changes: [], warnings: [],
        evidence: [{ source_id: 'layout-fixture', title: '测试依据', url: 'https://www.zoomax.com/', quote: '这是界面测试的固定依据。' }],
      } });
    } catch (error) { if (body.text !== '等待取消测试') throw error; }
  });
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
    window.desktopPeer = null;
    window.RTCPeerConnection = class {
      constructor() { this.iceGatheringState = 'complete'; this.connectionState = 'new'; window.desktopPeer = this; }
      addTrack(track) {
        return { track, async replaceTrack(value) { this.track = value; },
          async getStats() { return new Map([['audio', { type: 'outbound-rtp', kind: 'audio', packetsSent: 1 }]]); } };
      }
      createDataChannel() {
        this.channel = { readyState: 'open', close() { this.readyState = 'closed'; }, send: raw => {
          if (JSON.parse(raw).type === 'session.update') setTimeout(() => this.emit({ type: 'session.updated' }), 0);
        } }; return this.channel;
      }
      emit(event) { this.channel.onmessage?.({ data: JSON.stringify(event) }); }
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=mock\r\n' }; }
      async setLocalDescription(value) { this.localDescription = value; }
      async setRemoteDescription() { setTimeout(() => this.emit({ type: 'session.created' }), 0); }
      close() { this.connectionState = 'closed'; }
    };
  });
  const ready = async () => {
    await page.goto(entry);
    await byId('health-status').filter({ hasText: '服务连接正常' }).waitFor({ state: 'attached' });
  };
  const noOverflow = async label => check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: horizontal overflow`);
  const reachable = async id => {
    const el = byId(id);
    await el.scrollIntoViewIfNeeded();
    check(await el.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.width >= 48 && box.height >= 48 && node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), `${id}: too small or covered`);
  };
  const desktopColumns = async scene => {
    check(await byId('desktop-materials').isVisible(), `${scene}: materials area hidden`);
    check(await byId('question').isVisible(), `${scene}: desktop input needs an extra click`);
    const result = await page.evaluate(() => {
      const left = document.getElementById('answer-panel').getBoundingClientRect();
      const composer = document.getElementById('composer').getBoundingClientRect();
      const right = document.getElementById('desktop-materials').getBoundingClientRect();
      return { width: innerWidth, height: innerHeight, conversation: { x: left.x, right: left.right, width: left.width },
        composer: { x: composer.x, width: composer.width }, materials: { x: right.x, width: right.width }, scene: document.body.dataset.scene };
    });
    check(result.conversation.width > result.materials.width && result.materials.width > 200 && result.materials.x >= result.conversation.right,
      `${scene} at ${result.width}: conversation should be the wider left column`);
    check(Math.abs(result.conversation.x - result.composer.x) < 1 && Math.abs(result.conversation.width - result.composer.width) < 1,
      `${scene}: input is not aligned with its conversation`);
    measurements.push(result); await noOverflow(scene);
  };

  for (const [width, height] of [[1440, 900], [1280, 720], [900, 700]]) {
    await page.setViewportSize({ width, height }); await ready();
    check(!await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches), 'Use a desktop-pointer browser config for this fixture');
    check(await page.locator('.brand').isVisible() && await page.locator('.brand-tagline').isVisible(), 'desktop identity is missing');
    for (const scene of ['look', 'aid', 'travel']) {
      await byId(`scene-${scene}`).click(); await desktopColumns(scene);
      for (const id of ['scene-look', 'scene-aid', 'scene-travel', 'composer-mic']) await reachable(id);
      check(await byId('send').isHidden(), `${scene}: empty input should show microphone instead of send`);
      check(await byId('question').getAttribute('placeholder') === '请输入消息…', `${scene}: inconsistent input placeholder`);
      check(await page.locator('#desktop-examples .desktop-example:visible').count() === 2, `${scene}: examples should match the selected scene`);
      if (scene === 'aid') { await reachable('aid-start-camera'); await reachable('aid-start-upload'); }
      if (scene === 'travel') await reachable('travel-start');
    }
    await byId('scene-look').click(); await byId('open-camera').click();
    await page.waitForFunction(() => document.getElementById('camera-video').videoWidth > 0);
    check(await byId('camera-surface').evaluate(el => el.parentElement.id === 'camera-home'), 'desktop camera opened outside the inline stage');
    for (const [button, expected] of [['quick-describe', '测试描述'], ['quick-read', '测试原文']]) {
      await byId(button).click();
      await byId('quick-result-text').filter({ hasText: expected }).waitFor();
      check(await byId('quick-result').isVisible(), `${button}: desktop result hidden`);
      await reachable('quick-follow-up'); await reachable('quick-replay');
      check(await byId('camera-video').evaluate(el => el.srcObject?.getVideoTracks()[0]?.readyState === 'live'), `${button}: camera stopped`);
    }
    await byId('quick-follow-up').click();
    const draft = `请保留这张图的追问 ${width}`;
    await byId('question').fill(draft);
    check(await byId('composer-mic').isHidden() && await byId('send').isVisible(), 'text did not replace microphone with send');
    for (const nextWidth of [390, 780, 781, width]) {
      await page.setViewportSize({ width: nextWidth, height });
      check(await byId('question').inputValue() === draft, `draft lost at ${nextWidth}px`);
      await noOverflow(`draft ${nextWidth}px`);
    }
    await byId('send').click(); await byId('answer-text').filter({ hasText: '测试回答' }).waitFor();
    check(submissions.at(-1).images.length > 0, 'follow-up lost its captured frame during resize');
    check(await byId('answer').isVisible(), 'desktop answer hidden');
    if (await byId('answer-expand').isVisible() && await byId('answer-expand').getAttribute('aria-expanded') === 'false') await byId('answer-expand').click();
    await byId('evidence-summary').click();
    const source = byId('evidence-list').locator('a');
    await source.scrollIntoViewIfNeeded();
    check(await source.isVisible(), 'source hidden after expanding evidence');
    await reachable('relisten');

    await byId('open-settings').click(); await byId('font-size').selectOption('largest'); await byId('close-settings').click();
    await noOverflow(`largest ${width}`); await reachable('composer-mic');
    await byId('question').fill('大字下仍能继续提问');
    await page.evaluate(() => document.documentElement.style.setProperty('--font-scale', 2));
    await noOverflow(`200% text ${width}`); await reachable('send'); await reachable('scene-travel');
    await source.scrollIntoViewIfNeeded();
    check(await source.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), `200% text ${width}: evidence link covered`);
    measurements.push({ width, largest_text: true, double_text: true });

    await ready();
    const waiting = new Promise(resolve => { waitingReceived = resolve; });
    await byId('question').fill('等待取消测试'); await byId('send').click();
    await waiting;
    await reachable('stop'); await byId('stop').click();
    releaseWaiting(); waitingReceived = null;
    check(await byId('question').inputValue() === '等待取消测试', 'cancel lost draft');

    await ready();
    await byId('realtime-toggle').click(); await byId('realtime-confirm').click();
    await byId('realtime-state').filter({ hasText: '已连接' }).waitFor();
    await page.evaluate(() => {
      desktopPeer.emit({ type: 'input_audio_buffer.speech_started', item_id: 'desktop' });
      desktopPeer.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'desktop' });
      desktopPeer.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'desktop', transcript: '眼前是什么？' });
      desktopPeer.emit({ type: 'response.created', response: { id: 'desktop-response' } });
      desktopPeer.emit({ type: 'response.audio_transcript.delta', response_id: 'desktop-response', delta: '桌面上有一本说明书。' });
    });
    await noOverflow(`realtime ${width}`); await reachable('realtime-interrupt'); await reachable('realtime-end');
    check(await byId('realtime-answer').isVisible(), 'realtime subtitles hidden');
    await byId('realtime-interrupt').click(); await byId('realtime-end').click();
    check(await byId('realtime-panel').isHidden(), 'realtime panel remained after ending');
  }
  await page.setViewportSize({ width: 1440, height: 900 }); await ready();
  await byId('scene-aid').click();
  const callsBeforeExample = submissions.length;
  await byId('example-aid-device').click();
  await page.locator('#photos .photo-item').waitFor();
  check((await byId('question').inputValue()).includes('Snow 12'), 'example did not populate its editable question');
  check(submissions.length === callsBeforeExample, 'example submitted a model request without confirmation');
  check(await byId('materials-panel').evaluate(el => el.open), 'desktop materials are collapsed after loading an example');
  await reachable('read-local'); await reachable('send');
  await byId('question').fill('');
  check(await byId('composer-mic').isVisible() && await byId('send').isHidden(), 'clearing the draft did not restore the microphone');
  check(await page.locator('#photos .photo-item').count() === 1, 'clearing text removed its attachment');
  measurements.push({ desktop_example: 'aid-device', attachment_preserved: true, automatic_submission: false });
  check(!errors.length, errors.join('\n'));
  return { measurements, submitted_questions: submissions.map(body => body.text), errors,
    scope: 'Desktop layout and mocked task/realtime flow; not real model, physical speech or TalkBack acceptance.' };
}
