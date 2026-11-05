/* Independent-browser smoke with synthetic microphone/camera and real WebRTC.
   Records event TYPES and public transcripts, never SDP, credentials, or session IDs.
   Run via playwright-cli run-code --filename tests/browser-realtime-live.js. */
async page => {
  const report = { environment: 'Chromium synthetic media, real upstream WebRTC', events: [], failures: [] };
  await page.addInitScript(() => {
    window.realtimeProbe = { events: [], errors: [], audio: [] };
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      constructor(...args) {
        super(...args);
        const watch = channel => channel.addEventListener('message', event => {
          try {
            const data = JSON.parse(event.data);
            window.realtimeProbe.events.push({ type: data.type, time: performance.now(),
              text: data.transcript || (data.type === 'response.audio_transcript.done' ? data.text : undefined),
              error: data.type === 'error' ? { code: data.error?.code, message: String(data.error?.message || '').slice(0, 180) } : undefined });
          } catch (_) {}
        });
        this.addEventListener('datachannel', e => watch(e.channel));
        const create = this.createDataChannel.bind(this);
        this.createDataChannel = (...params) => { const channel = create(...params); watch(channel); return channel; };
      }
    };
    const NativeAudio = window.Audio;
    window.Audio = function(...args) {
      const audio = new NativeAudio(...args);
      audio.addEventListener('playing', () => window.realtimeProbe.audio.push({ type: 'playing', kind: audio.srcObject ? 'realtime' : 'speech', time: performance.now() }));
      audio.addEventListener('pause', () => window.realtimeProbe.audio.push({ type: 'pause', time: performance.now() }));
      return audio;
    };
  });
  await page.reload();
  if (new URL(page.url()).hostname.endsWith('modelscope.cn')) {
    await page.frameLocator('iframe[src*=".ms.show"]').first().locator('#realtime-toggle').waitFor({ timeout: 45000 });
    page = page.frames().find(frame => new URL(frame.url()).hostname.endsWith('.ms.show'));
  }
  await page.waitForFunction(() => document.querySelector('#health-status')?.textContent === '服务连接正常。', null, { timeout: 30000 });
  await page.locator('#realtime-toggle').click();
  await page.locator('#realtime-confirm').click();
  try {
    await page.waitForFunction(() => (window.realtimeProbe.events.some(e => e.type === 'response.done') && window.realtimeProbe.audio.some(e => e.type === 'playing')) ||
      window.realtimeProbe.events.some(e => e.type === 'error') ||
      (document.querySelector('#realtime-panel').hidden && document.querySelector('#question').value.includes('核对资料')) ||
      document.querySelector('#status').textContent.includes('连接超时'), null, { timeout: 45000 });
  } catch (_) { report.failures.push('No completed model response before observation deadline'); }
  report.probe = await page.evaluate(() => window.realtimeProbe);
  report.ui = await page.evaluate(() => ({ state: document.querySelector('#realtime-state').textContent,
    status: document.querySelector('#status').textContent, answer: document.querySelector('#realtime-answer').textContent,
    user: document.querySelector('#realtime-user').textContent, draft: document.querySelector('#question').value,
    photoCount: document.querySelectorAll('#photos img').length }));
  if (await page.locator('#realtime-end').isVisible()) await page.locator('#realtime-end').click();
  const before = await page.evaluate(() => window.realtimeProbe.audio.filter(e => e.type === 'playing' && e.kind === 'realtime').length);
  await page.waitForTimeout(1500);
  report.ended = await page.evaluate(() => ({ panelHidden: document.querySelector('#realtime-panel').hidden,
    latePlaying: window.realtimeProbe.audio.filter(e => e.type === 'playing' && e.kind === 'realtime').length,
    cameraLive: document.querySelector('#camera-video').srcObject?.getVideoTracks().some(t => t.readyState === 'live') || false }));
  report.ended.latePlaying -= before;
  return report;
}
