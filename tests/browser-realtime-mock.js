/* Playwright CLI fixture. Real browser media permissions + fake WebRTC peer/server;
   this exercises UI lifecycles and layout, not vendor connectivity or a real phone. */
async (page) => {
  const entry = page.url(), errors = [], measurements = [];
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/realtime/health', route => route.fulfill({ json: { ok: true, configured: true, model: 'qwen3.8-omni-flash-realtime' } }));
  await page.route('**/realtime/session', route => route.fulfill({ contentType: 'application/sdp', body: 'v=0\r\no=mock\r\n' }));
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
    window.realtimeProbe = { peers: [], sent: [], replacements: [], media: [] };
    const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const media = await getMedia(constraints); window.realtimeProbe.media.push(media); return media;
    };
    window.RTCPeerConnection = class {
      constructor() { this.iceGatheringState = 'complete'; this.connectionState = 'new'; this.senders = []; window.realtimeProbe.peers.push(this); }
      addTrack(track) {
        const sender = { track, async replaceTrack(value) { this.track = value; window.realtimeProbe.replacements.push(value?.kind || null); }, async getStats() { return new Map([['a', { type: 'outbound-rtp', kind: 'audio', packetsSent: 1 }]]); } };
        this.senders.push(sender); return sender;
      }
      createDataChannel(name) {
        if (name !== 'oai-events') throw new Error('Unexpected channel');
        this.channel = { readyState: 'open', close() { this.readyState = 'closed'; }, send: raw => {
          const event = JSON.parse(raw); window.realtimeProbe.sent.push(event);
          if (event.type === 'session.update') setTimeout(() => this.emit({ type: 'session.updated' }), 10);
        } }; return this.channel;
      }
      emit(event) { this.channel.onmessage?.({ data: JSON.stringify(event) }); }
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=mock\r\n' }; }
      async setLocalDescription(value) { this.localDescription = value; }
      async setRemoteDescription() { setTimeout(() => this.emit({ type: 'session.created' }), 10); }
      close() { this.connectionState = 'closed'; }
    };
  });
  const start = async () => {
    await page.locator('#realtime-toggle').click();
    check(await page.locator('#realtime-consent').isVisible(), 'consent did not open');
    await page.locator('#realtime-confirm').click();
    await page.locator('#realtime-state').filter({ hasText: '已连接' }).waitFor();
  };
  for (const [width, height] of [[320, 568], [390, 844]]) {
    await page.setViewportSize({ width, height }); await page.goto(entry);
    check(await page.locator('#more-observe').textContent() === '自动观察 / 画面变化提醒', 'observer is mislabelled');
    await start();
    check(await page.evaluate(() => JSON.stringify(realtimeProbe.replacements) === '[null,null,"audio","video"]'), 'media gate/order failed');
    await page.evaluate(() => {
      const peer = realtimeProbe.peers.at(-1);
      peer.emit({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
      peer.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'one' });
      peer.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'one', transcript: '请把文字朗读给我听。' });
      peer.emit({ type: 'response.created', response: { id: 'old' } });
      peer.emit({ type: 'response.audio_transcript.delta', response_id: 'old', delta: '画面里有一份商品说明。' });
    });
    await page.locator('#realtime-interrupt').click();
    await page.evaluate(() => realtimeProbe.peers.at(-1).emit({ type: 'response.audio_transcript.delta', response_id: 'old', delta: '这句应被丢弃' }));
    check(!(await page.locator('#realtime-answer').textContent()).includes('丢弃'), 'late cancelled subtitle appeared');
    const layout = await page.locator('#realtime-panel').evaluate(panel => ({ width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth,
      buttons: [...panel.querySelectorAll('button')].filter(el => el.getClientRects().length).map(el => {
        const box = el.getBoundingClientRect(); return { id: el.id, width: box.width, height: box.height, top: box.top, bottom: box.bottom,
          reachable: el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
      }) }));
    check(!layout.overflow, 'horizontal overflow');
    for (const button of layout.buttons) check(button.width >= 48 && button.height >= 48 && button.top >= 0 && button.bottom <= height && button.reachable, `unreachable button: ${button.id}`);
    measurements.push(layout);
    await page.screenshot({ path: `output/playwright/realtime-mock-${width}.png` });
    await page.locator('#realtime-end').click();
    check(await page.evaluate(() => realtimeProbe.media.at(-1).getAudioTracks().every(t => t.readyState === 'ended')), 'microphone not released');
    check(await page.locator('#camera-video').evaluate(video => video.srcObject?.getVideoTracks()[0]?.readyState === 'live'), 'normal end lost camera');
    await page.locator('#close-camera').click();
    check(await page.evaluate(() => realtimeProbe.media.at(-1).getTracks().every(t => t.readyState === 'ended')), 'camera not released');
  }
  await page.goto(entry); await start();
  await page.evaluate(() => {
    const peer = realtimeProbe.peers.at(-1);
    peer.emit({ type: 'input_audio_buffer.speech_started', item_id: 'spec' });
    peer.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'spec' });
    peer.emit({ type: 'response.created', response: { id: 'unchecked' } });
    peer.emit({ type: 'response.audio_transcript.delta', response_id: 'unchecked', delta: '重量是105克。' });
  });
  check(await page.locator('#realtime-answer').textContent() === '', 'unchecked answer escaped before ASR');
  await page.evaluate(() => realtimeProbe.peers.at(-1).emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'spec', transcript: '请读屏幕尺寸和机身重量。' }));
  check(await page.locator('#realtime-panel').isHidden(), 'precise specs did not leave realtime');
  check((await page.locator('#question').inputValue()).includes('请读屏幕尺寸和机身重量。'), 'handoff lost the original question');
  check(await page.locator('#photos .photo-item').count() === 1, 'handoff lost the captured frame');
  check(await page.evaluate(() => realtimeProbe.peers.at(-1).connectionState === 'closed'), 'handoff left the old peer open');
  await page.goto(entry); await start();
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  check(await page.locator('#realtime-panel').isHidden(), 'offline retained session');
  check(await page.evaluate(() => realtimeProbe.media.at(-1).getTracks().every(t => t.readyState === 'ended')), 'offline leaked media');
  await page.goto(entry); await page.locator('#scene-travel').click(); await start();
  check(await page.evaluate(() => realtimeProbe.media.at(-1).getVideoTracks().length === 0), 'travel requested camera');
  await page.locator('#scene-aid').click();
  check(await page.locator('#realtime-panel').isHidden(), 'scene switch retained session');
  check(await page.locator('#aid-add-photo').isHidden() && await page.locator('#travel-follow-up').isHidden(), 'duplicate shortcut visible');
  check(await page.locator('#aid-compare').isHidden(), 'compare available without two products');
  check(errors.length === 0, errors.join('\n'));
  return { kind: 'mock protocol / Chromium media emulation', measurements, errors };
}
