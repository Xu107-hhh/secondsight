/* Playwright CLI run-code fixture. Use Chromium mobile emulation with a camera
   and an audio fixture saying only「请读一下这张图里的屏幕尺寸和机身重量」。 */
async (page) => {
  const entry = page.url();
  const result = { entry, media: 'Chromium mobile emulation with camera/audio fixtures', steps: [], errors: [] };
  let app = page.mainFrame();
  const at = id => app.locator(`#${id}`);
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const post = path => page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === path, { timeout: 65000 });
  const currentCamera = () => at('camera-video').evaluate(video => video.srcObject?.getVideoTracks()[0]?.readyState === 'live'
    && video.srcObject.getVideoTracks()[0] === window.holdProbeTrack);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences',
      JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 })));
    await page.goto(entry);
    if (new URL(page.url()).hostname.endsWith('modelscope.cn')) {
      await page.frameLocator('iframe[src*=".ms.show"]').first().locator('#camera-home').waitFor({ timeout: 30000 });
      app = page.frames().find(frame => new URL(frame.url()).hostname.endsWith('.ms.show'));
    }
    await at('open-camera').click();
    await app.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
    await at('camera-video').evaluate(video => { window.holdProbeTrack = video.srcObject.getVideoTracks()[0]; });
    await app.evaluate(() => {
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        const stream = await getUserMedia(constraints);
        if (constraints.audio) window.holdProbeMic = stream.getAudioTracks()[0];
        return stream;
      };
    });
    const button = await at('mic').boundingBox();
    check(button, 'voice control is not visible');
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart',
      touchPoints: [{ x: button.x + button.width / 2, y: button.y + button.height / 2 }] });
    let holding = true;
    try {
      await at('status').filter({ hasText: /麦克风已就绪|正在录音|正在听/ }).waitFor({ timeout: 7000 });
      check(await currentCamera(), 'rear camera stopped when voice recording started');
      check(await app.evaluate(() => window.holdProbeMic?.readyState === 'live'), 'microphone was not live during the hold');
      check(!await at('record-clock').count(), 'recording clock still rendered');
      result.steps.push({ phase: 'held', status: await at('status').innerText(), camera_track_live: true });
      await page.waitForTimeout(5400);
      const asr = post('/asr');
      const turn = post('/task/turn');
      const released = Date.now();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      holding = false;
      check(await currentCamera(), 'rear camera stopped at release');
      await app.waitForFunction(() => window.holdProbeMic?.readyState === 'ended', undefined, { timeout: 2000 });
      result.steps.push({ phase: 'released', microphone_stopped: true, camera_track_live: true });
      const asrResponse = await asr;
      result.steps.push({ phase: 'transcribed', http: asrResponse.status(), ms: Date.now() - released,
        ...await asrResponse.json() });
      check(asrResponse.ok(), 'speech transcription failed');
      const response = await turn;
      const sent = response.request().postDataJSON();
      const body = await response.json();
      result.steps.push({ phase: 'automatic_answer', http: response.status(), ms: Date.now() - released,
        input: sent.text, images: sent.images.length, focus: sent.focus_image_id, answer: body.answer || body.detail });
      check(response.ok(), 'automatic answer failed');
      check(sent.images.length === 1 && sent.focus_image_id === sent.images[0].id,
        'voice question did not use one focused release frame');
      check(/1050|1[,.]050/.test(body.answer), 'answer missed the captured manual weight');
      check(await currentCamera(), 'rear camera stopped while answering');
    } finally {
      if (holding) await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await touch.detach();
    }
    await at('stop').click();
    check(await at('camera-video').evaluate(video => !video.srcObject && window.holdProbeTrack.readyState === 'ended'),
      'global stop did not release the camera');
    result.steps.push({ phase: 'stopped', camera_track_released: true });
  } catch (error) {
    result.errors.push(error.message);
  }
  return result;
}
