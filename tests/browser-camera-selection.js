/* Actual app + camera.js, synthetic rear cameras and mocked visual response only. */
async page => {
  const result = { scope: 'Chromium synthetic camera-selection integration; physical phone FOV pending', errors: [], checks: [] };
  for (const [quality, reopened, quark] of [[false, false, false], [true, false, false], [true, true, false], [true, true, true]]) {
    const name = quark ? 'quark-rear-alias-direct-exact-only' : reopened ? 'reopened-direct-main-when-list-stalls-with-tele-open' : quality ? 'primary-hd-drawable-frame-and-focus' : 'main-rear-selected-from-reversed-labels';
    const context = await page.context().browser().newContext({ viewport: { width: 364, height: 702 } });
    const target = await context.newPage(); target.setDefaultTimeout(6000);
    target.on('pageerror', error => result.errors.push(error.message));
    let captured = null, visualCalls = 0, unexpectedCalls = 0;
    await target.addInitScript(({quality, reopened, quark}) => {
      localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false }));
      const qa = window.selectionQA = { calls: [], streams: [], stopped: [], storageWrites: [], applyCalls: [] };
      const originalSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) { qa.storageWrites.push(key); return originalSet.call(this, key, value); };
      const ids = { 0: 'opaque-blue-k9a', 1: 'opaque-front-u2q', 2: 'opaque-other-v8p', 3: 'opaque-other-b6t', 4: 'opaque-red-7zq' };
      const label = index => quark ? `${index === 1 ? 'Front' : 'Back'} Camera ${index}` : `camera2 ${index}, facing ${index === 1 ? 'front' : 'back'}`;
      navigator.mediaDevices.getSupportedConstraints = () => ({ resizeMode: true });
      navigator.mediaDevices.enumerateDevices = async () => {
        if (!reopened && !qa.calls.length) return []; // First visit, labels not yet visible.
        if (reopened && qa.calls.length && !qa.calls[0].video.deviceId) return new Promise(() => {});
        return [1, 4, 3, 2, 0].map(index => ({ kind: 'videoinput', deviceId: ids[index], groupId: 'opaque-group', label: label(index) }));
      };
      navigator.mediaDevices.getUserMedia = async constraints => {
        qa.calls.push(constraints);
        if (constraints.audio !== false) throw new Error('This fixture permits camera only');
        const id = constraints.video.deviceId?.exact || ids[4];
        const index = Number(Object.entries(ids).find(([, opaque]) => opaque === id)?.[0]);
        const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 640;
        const draw = () => { const pen = canvas.getContext('2d'); pen.fillStyle = index === 0 ? '#2462ff' : '#f14435'; pen.fillRect(0, 0, canvas.width, canvas.height); }; draw();
        const stream = canvas.captureStream(10);
        const redraw = setInterval(draw, 100);
        for (const track of stream.getTracks()) {
          let focusMode = 'manual', currentConstraints = constraints.video;
          Object.defineProperty(track, 'label', { value: label(index) });
          track.getSettings = () => ({ deviceId: id, width: canvas.width, height: canvas.height, focusMode, zoom: 1, facingMode: 'environment', resizeMode: 'none' });
          track.getCapabilities = () => ({ zoom: { min: 1, max: 8, step: .1 }, ...(quality ? { width: { min: 480, max: 1920 }, height: { min: 640, max: 1920 }, focusMode: ['manual', 'continuous'] } : {}) });
          track.getConstraints = () => currentConstraints;
          if (quality) track.applyConstraints = async next => {
            qa.applyCalls.push({ selectedIndex: index, constraints: next }); currentConstraints = next;
            if (next.width && next.height) { canvas.width = 960; canvas.height = 1280; draw(); track.requestFrame?.(); }
            if ((typeof next.focusMode === 'string' ? next.focusMode : next.focusMode?.ideal) === 'continuous') focusMode = 'continuous';
          };
          const originalStop = track.stop.bind(track); track.stop = () => { clearInterval(redraw); qa.stopped.push(id); originalStop(); };
        }
        qa.streams.push(stream); return stream;
      };
    }, {quality, reopened, quark});
    await target.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
    await target.route('**/task/visual', route => {
      visualCalls++; captured = route.request().postDataJSON();
      return route.fulfill({ json: { has_content: true, text: '这是合成的蓝色主摄画面。' } });
    });
    for (const pattern of ['**/task/turn', '**/speech/**', '**/asr', '**/realtime/session']) await target.route(pattern, route => { unexpectedCalls++; return route.fulfill({ status: 503, json: { detail: 'Fixture blocks external inference' } }); });
    const check = (ok, message) => { if (!ok) throw new Error(message); };
    try {
      await target.goto(new URL('/', page.url()).href);
      await target.waitForFunction(({quality, quark}) => document.getElementById('camera-video').videoWidth === (quality ? 960 : 480) && document.getElementById('camera-video').srcObject?.getVideoTracks()[0]?.label === (quark ? 'Back Camera 0' : 'camera2 0, facing back'), {quality, quark}, { timeout: 6000 });
      const state = await target.evaluate(() => ({ calls: selectionQA.calls, stopped: selectionQA.stopped,
        previewLabel: document.getElementById('camera-video').srcObject.getVideoTracks()[0].label,
        oldEnded: selectionQA.streams[0].getVideoTracks()[0].readyState === 'ended',
        geometry: document.getElementById('camera-video').getBoundingClientRect().toJSON(),
        fit: getComputedStyle(document.getElementById('camera-video')).objectFit, transform: getComputedStyle(document.getElementById('camera-video')).transform,
        settings: document.getElementById('camera-video').srcObject.getVideoTracks()[0].getSettings(),
        configuredOnlyFinal: selectionQA.applyCalls.every(call => call.selectedIndex === 0) }));
      check(state.calls.length === (reopened ? 1 : 2) && state.calls.every(call => call.audio === false), 'Unexpected number of camera-only acquisitions');
      check(state.calls.at(-1).video.deviceId?.exact === 'opaque-blue-k9a', 'Select the logical main camera by its enumerated opaque ID');
      if (quark) check(Object.keys(state.calls[0].video).join(',') === 'deviceId', 'Use the same exact-only request as the real Quark test');
      if (!reopened) check(!state.calls[0].video.deviceId && state.oldEnded && state.stopped.includes('opaque-red-7zq'), 'Release the initial tele stream after first permission');
      check(state.transform === 'none', 'Quality must not mirror the preview');
      if (quality) check(state.settings.width === 960 && state.settings.height === 1280 && state.settings.focusMode === 'continuous' && state.configuredOnlyFinal, 'HD/focus must apply to the final primary stream only');
      check(state.fit === 'cover' && Math.abs(state.geometry.x) < 1 && Math.abs(state.geometry.y) < 1 && Math.abs(state.geometry.width - 364) < 2 && Math.abs(state.geometry.height - 702) < 2, 'Production fullscreen geometry must remain unchanged');
      check(visualCalls === 0 && unexpectedCalls === 0, 'Automatic selection must not trigger AI or audio');
      await target.locator('#quick-describe').click();
      await target.locator('.chat-answer-text').filter({ hasText: '合成的蓝色主摄画面' }).waitFor();
      check(visualCalls === 1 && captured?.kind === 'describe', 'Quick describe must submit one current frame');
      const payload = await target.evaluate(data => new Promise((resolve, reject) => {
        const image = new Image(); image.onerror = reject; image.onload = () => {
          const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
          const pen = canvas.getContext('2d'); pen.drawImage(image, 0, 0);
          resolve({ width: canvas.width, height: canvas.height, pixel: Array.from(pen.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data) });
        }; image.src = data;
      }), captured.image.data_url);
      check(payload.pixel[2] > 180 && payload.pixel[0] < 80, 'Submitted image must come from blue primary camera, not red tele');
      check(Math.max(payload.width, payload.height) <= 960 && payload.height === (quality ? 960 : 640), 'AI payload must use the final resolution within the 960-side bound');
      check(await target.evaluate(() => selectionQA.storageWrites.length === 0), 'Selection must not write a profile or persist device IDs');
      check(unexpectedCalls === 0 && result.errors.length === 0, 'Unexpected endpoint or page errors');
      result.checks.push({ name, passed: true, acquisitions: state.calls.length, selectedLabel: state.previewLabel,
        defaultStopped: state.oldEnded, viewport: { width: 364, height: 702 }, source: { width: state.settings.width, height: state.settings.height }, focusMode: state.settings.focusMode, geometry: state.geometry, payload, visualCalls, profileWrites: 0 });
    } catch (error) { result.checks.push({ name, passed: false, error: String(error), state: await target.evaluate(() => ({ calls: selectionQA.calls.length, applied: selectionQA.applyCalls, video: [document.getElementById('camera-video').videoWidth, document.getElementById('camera-video').videoHeight], actual: document.getElementById('camera-video').srcObject?.getVideoTracks()[0]?.getSettings() })) }); }
    finally { await context.close(); }
  }
  result.passed = result.errors.length === 0 && result.checks.every(check => check.passed);
  return result;
}
