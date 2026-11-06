/* Exercise the app's real preview, JPEG capture and visual request with controlled
   scene changes. The speech events and API answer are fixtures, not a model test. */
async page => {
  const sent = [];
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: true } }));
  await page.route('**/task/visual', async route => {
    const { image, kind, question } = route.request().postDataJSON();
    // Decode the submitted JPEG, not the live video (it may already have changed).
    const pixel = await page.evaluate(async data => {
      const frame = new Image(); frame.src = data; await frame.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(frame, 0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    }, image.data_url);
    sent.push({ kind, question, pixel });
    await route.fulfill({ json: { has_content: true, text: '本次画面已收到。' } });
  });
  // Retain the application event handlers but supply identifiable camera pixels
  // and controllable VAD/ASR timing instead of opening a paid WebRTC session.
  await page.route('**/realtime.js*', route => route.fulfill({ contentType: 'application/javascript', body: `
    window.SecondSightRealtime = { createRealtime(options) {
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      let painted = 'red';
      const draw = color => { painted = color; const ctx = canvas.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0,0,640,480); };
      const probe = window.objectProbe = { options, draw };
      const client = { active: false, state: 'idle', stop() {}, interrupt() {}, async start() {
        draw('red'); probe.stream = canvas.captureStream(30);
        const timer = setInterval(() => draw(painted), 60);
        window.addEventListener('pagehide', () => clearInterval(timer), {once:true});
        options.onPreview(probe.stream); await document.querySelector('#camera-video').play();
        client.active = true; client.state = 'listening'; options.onState('listening', '已连接');
      } }; return client;
    } };
  ` }));
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({autoSpeak:false})));
  await page.setViewportSize({ width: 390, height: 844 }); await page.reload();
  await page.locator('#realtime-toggle').click(); await page.locator('#realtime-confirm').click();
  await page.waitForFunction(() => window.objectProbe?.stream?.active);
  const preview = async (color, channel) => {
    await page.evaluate(value => window.objectProbe.draw(value), color);
    await page.waitForFunction(i => {
      const video = document.querySelector('#camera-video');
      if (video.readyState < 2) return false;
      const ctx = document.createElement('canvas').getContext('2d'); ctx.drawImage(video,0,0,1,1);
      return ctx.getImageData(0,0,1,1).data[i] > 200;
    }, channel);
  };
  const event = (name, id) => page.evaluate(([name, itemId]) => objectProbe.options[name]({ itemId }), [name, id]);
  const ask = (id, question) => page.evaluate(([itemId, text]) =>
    objectProbe.options.onTranscript('user', text, true, { itemId }) === false, [id, question]);
  await preview('red', 0); await event('onSpeechStart', 'first');
  await preview('blue', 2); await event('onSpeechEnd', 'first');
  await preview('lime', 1); // Delay ASR until after the camera has moved again.
  if (!await ask('first','眼前这是什么东西？')) throw new Error('Object question escaped to Omni');
  await page.waitForFunction(() => document.querySelector('#realtime-answer').textContent === '本次画面已收到。');
  if (sent.length !== 1 || sent[0].pixel[2] < 200 || sent[0].kind !== 'question') throw new Error('Expected the blue end-of-speech frame: '+JSON.stringify(sent));
  await event('onSpeechStart', 'next'); await event('onSpeechEnd', 'next');
  if (!await ask('next','草莓呢？')) throw new Error('First capture was blue as expected. The strawberry follow-up escaped the current-frame check.');
  await page.waitForFunction(() => document.querySelector('#realtime-answer').textContent === '本次画面已收到。');
  if (sent.length !== 2 || sent[1].pixel[1] < 200) throw new Error('Follow-up did not send the new green frame: '+JSON.stringify(sent));
  return { scope: 'Mobile layout; real captured JPG pixels; simulated speech and model', sent };
}
