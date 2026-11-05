/* Run against each local build using Playwright CLI run-code. The same canvas,
   vision replies and synthetic audio are used to isolate observation behavior. */
async (page) => {
  const started = Date.now();
  const timeline = [];
  const record = (event, detail = {}, time = Date.now()) => timeline.push({ event, ms: time - started, ...detail });
  const observeUploads = [];
  const uploadWaiters = new Map();
  const captions = ['红色杯子', '蓝色盒子', '绿色书本', '紫色背包'];
  const find = id => page.locator(`#${id}`);
  const expect = (condition, message) => { if (!condition) throw new Error(message); };
  let scene = 0;
  const wav = Buffer.alloc(44 + 1600);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 0; i < 800; i++) wav.writeInt16LE(Math.round(1400 * Math.sin(i * Math.PI / 10)), 44 + 2 * i);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    if (window.timelineProbeInstalled) return;
    window.timelineProbeInstalled = true;
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: true }));
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!constraints.video) return original(constraints);
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 840;
      const ctx = canvas.getContext('2d');
      window.drawTimelineScene = (index, drift = false) => {
        ctx.fillStyle = drift ? '#f47736' : ['#ee7332', '#3064e6', '#14d25f', '#8215aa'][index];
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#13151a';
        ctx.fillRect(drift ? 145 : 140, 155, 340, 520);
        ctx.fillStyle = 'white'; ctx.font = 'bold 96px sans-serif';
        ctx.fillText(['CUP', 'BOX', 'BOOK', 'BAG'][index], 155, 440);
      };
      window.drawTimelineScene(0);
      return canvas.captureStream(24);
    };
    if (window.speechSynthesis) window.speechSynthesis.getVoices = () => [];
    const Audio = window.Audio;
    window.timelinePlaying = [];
    window.Audio = function (...args) {
      const audio = new Audio(...args);
      audio.addEventListener('playing', () => window.timelinePlaying.push({
        time: Date.now(), text: document.querySelector('#quick-result-text').textContent,
      }), { once: true });
      return audio;
    };
  });
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/visual', async route => {
    const submitted = scene;
    observeUploads.push(submitted); record('upload', { scene: submitted });
    uploadWaiters.get(submitted)?.();
    await new Promise(resolve => setTimeout(resolve, submitted % 2 ? 2000 : 140));
    try {
      await route.fulfill({ json: { text: captions[submitted], has_content: true } });
      record('visual_response', { scene: submitted });
    } catch (_) { record('visual_cancelled', { scene: submitted }); }
  });
  await page.route('**/tts*', async route => {
    record('tts_requested', { text: route.request().postDataJSON().text });
    try { await route.fulfill({ contentType: 'audio/wav', body: wav }); } catch (_) { /* user stopped */ }
  });
  await page.reload();
  await find('open-camera').click();
  await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
  if (await find('more').isVisible()) {
    await find('more').click(); await find('more-observe').click();
  } else await find('observe-toggle').click();
  await find('observe-confirm').click();
  record('enabled');
  await find('status').filter({ hasText: /观察|识别/ }).waitFor();
  record('first_feedback', { text: await find('status').innerText() });
  await page.waitForFunction(() => window.timelinePlaying.length > 0);
  await page.waitForTimeout(15000);
  expect(observeUploads.length === 1, `静止画面上传了 ${observeUploads.length} 帧`);
  record('still_15s', { frames: observeUploads.length });
  await page.evaluate(() => window.drawTimelineScene(0, true));
  await page.waitForTimeout(1200);
  expect(observeUploads.length === 1, '同一物品轻微移动触发了上传');
  record('small_drift', { frames: observeUploads.length });

  const setScene = async index => {
    scene = index;
    await page.evaluate(value => window.drawTimelineScene(value), index);
    const time = Date.now(); record('scene_stable', { scene: index, text: captions[index] }, time);
    return time;
  };
  const nextUpload = index => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`场景 ${index} 未上传`)), 5000);
    uploadWaiters.set(index, () => { clearTimeout(timeout); uploadWaiters.delete(index); resolve(); });
  });
  const blueUpload = nextUpload(1); await setScene(1); await blueUpload;
  const greenStart = await setScene(2);
  await page.waitForFunction(text => window.timelinePlaying.some(item => item.text === text), captions[2], { timeout: 7000 });
  const lastUpload = nextUpload(3); await setScene(3); await lastUpload;
  await find('observe-stop').click();
  const stopTime = Date.now(); record('stopped', {}, stopTime);
  await page.waitForTimeout(2300);
  const playing = await page.evaluate(() => window.timelinePlaying);
  for (const { time, text } of playing) record('audio_playing', { text }, time);
  const hit = playing.find(item => item.text === captions[2]);
  return {
    entry: page.url(), fixture: '同一组合成画面、固定识别延迟与测试音，用于评价观察调度。模型语义和真机听感另验。',
    summary: {
      fixed_scene_uploads: 1, observed_uploads: observeUploads,
      stale_scene_playbacks: playing.filter(item => item.time >= greenStart && item.text === captions[1]).length,
      missed_stable_scene: !hit || hit.time - greenStart >= 5000,
      stable_scene_to_playing_ms: hit ? hit.time - greenStart : null,
      late_playbacks_after_stop: playing.filter(item => item.time >= stopTime).length,
    },
    timeline: timeline.sort((a, b) => a.ms - b.ms),
  };
}
