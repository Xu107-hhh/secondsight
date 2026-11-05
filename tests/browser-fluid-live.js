/* Actual cloud speech/vision, synthetic portrait video and cached synthesized input.
   Playwright CLI run-code fixture. No physical microphone or phone evidence. */
async page => {
  const result = { scope: 'Actual cloud with synthetic portrait media in Chromium; no acoustic/physical-phone claim',
    entry: page.url(), started: new Date().toISOString(), rounds: [], checks: [], errors: [], pageErrors: [] };
  page.on('pageerror', error => result.pageErrors.push(error.message));
  const check = (pass, name) => { result.checks.push({ name, pass: Boolean(pass) }); };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: true, font: 'normal', rate: 1 }));
    const p = window.fluidProbe = { events: [], requests: [], media: [], audio: [], audioElements: [], peers: [], sockets: [], scene: 2, sources: [] };
    const now = () => performance.now();
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, options = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      const item = { path, at: now(), method: options.method || 'GET' }; p.requests.push(item);
      if (options.body && /\/task\/turn|\/visual|\/tts/.test(path)) {
        try { const data = JSON.parse(options.body); item.text = data.text || data.question; item.kind = data.kind;
          item.images = data.images?.length; item.focus = data.focus_image_id; } catch (_) {}
      }
      try {
        const response = await originalFetch(input, options); item.status = response.status; item.headersAt = now();
        if (/\/task\/turn|\/visual/.test(path)) response.clone().json().then(data => { item.bodyAt = now(); item.answer = data.answer || data.text || data.detail; }).catch(() => {});
        return response;
      } catch (error) { item.error = error.name; item.failedAt = now(); throw error; }
    };
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(...args) {
        super(...args); const item = { url: args[0], openedAt: now(), sentBytes: 0, sentFrames: 0, finish: 0 }; p.sockets.push(item);
        const send = this.send.bind(this);
        this.send = data => { if (typeof data === 'string') item.finish += JSON.parse(data).type === 'finish' ? 1 : 0;
          else { item.sentBytes += data.byteLength; item.sentFrames++; item.firstPcmAt ||= now(); item.lastPcmAt = now(); } return send(data); };
        this.addEventListener('message', event => { try { const data = JSON.parse(event.data); p.events.push({ transport: 'asr', ...data, at: now() }); } catch (_) {} });
        this.addEventListener('close', event => { item.closedAt = now(); item.code = event.code; });
      }
    };
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      constructor(...args) {
        super(...args); const index = p.peers.length; p.peers.push(this);
        const watch = channel => {
          const send = channel.send.bind(channel);
          channel.send = raw => { try { const data = JSON.parse(raw); if (data.type === 'session.update') p.configuration = { turnDetection: data.session.turn_detection, instructions: data.session.instructions }; } catch (_) {} return send(raw); };
          channel.addEventListener('message', event => {
          try { const data = JSON.parse(event.data); p.events.push({ transport: 'realtime', peer: index, at: now(), type: data.type,
            itemId: data.item_id, responseId: data.response_id || data.response?.id, transcript: data.transcript,
            status: data.response?.status, delta: /transcript.delta|text.delta/.test(data.type) ? data.delta : undefined,
            error: data.type === 'error' ? data.error : undefined }); } catch (_) {}
          });
        };
        const create = this.createDataChannel.bind(this); this.createDataChannel = (...args) => { const channel = create(...args); watch(channel); return channel; };
        this.addEventListener('datachannel', event => watch(event.channel));
      }
    };
    const NativeAudio = window.Audio;
    window.Audio = function (...args) {
      const audio = new NativeAudio(...args);
      p.audioElements.push(audio);
      for (const type of ['playing', 'pause', 'ended']) audio.addEventListener(type, () => p.audio.push({ type, at: now(), kind: audio.srcObject ? 'native-realtime' : 'media', muted: audio.muted }));
      return audio;
    };
    window.Audio.prototype = NativeAudio.prototype;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) if (entry.name.startsWith('secondsight.')) p.events.push({ type: entry.name, at: entry.startTime, detail: entry.detail });
    }).observe({ type: 'mark', buffered: true });
    p.paint = index => {
      p.scene = index; const c = p.canvas.getContext('2d'); c.fillStyle = '#eee7d6'; c.fillRect(0, 0, 780, 1688);
      c.fillStyle = '#fff'; c.fillRect(70, 430, 640, 740); c.fillStyle = '#111'; c.textAlign = 'center'; c.font = 'bold 56px sans-serif';
      if (index < 2) {
        c.fillText('面包', 390, 610);
        if (index === 1) { c.font = '52px sans-serif'; c.fillText('保质期：12个月', 390, 780); c.fillText('生产日期：', 390, 910); c.fillText('2026年10月1日', 390, 1010); }
      } else {
        c.fillStyle = '#cc1828'; c.fillRect(240, 650, 250, 300); c.lineWidth = 30; c.strokeStyle = '#cc1828'; c.strokeRect(490, 710, 110, 160);
        c.fillStyle = '#111'; c.fillText('红色杯子', 390, 1080);
      }
    };
    navigator.mediaDevices.getUserMedia = async constraints => {
      p.context ||= new AudioContext(); await p.context.resume(); const tracks = [];
      if (constraints.audio) {
        p.destination = p.context.createMediaStreamDestination();
        const oscillator = p.context.createOscillator(), gain = p.context.createGain(); gain.gain.value = 0.000001;
        oscillator.connect(gain); gain.connect(p.destination); oscillator.start(); p.sources.push(oscillator);
        tracks.push(...p.destination.stream.getAudioTracks());
      }
      if (constraints.video) {
        p.canvas = document.createElement('canvas'); p.canvas.width = 780; p.canvas.height = 1688; p.paint(p.scene);
        tracks.push(...p.canvas.captureStream(5).getVideoTracks()); p.paintTimer = setInterval(() => p.paint(p.scene), 200);
      }
      p.media.push({ at: now(), audio: Boolean(constraints.audio), video: Boolean(constraints.video) });
      return new MediaStream(tracks);
    };
    p.sounds = [];
    p.playbackSince = since => {
      const answer = p.requests.find(request => request.at >= since && /\/task\/(turn|visual)$/.test(request.path) && request.answer);
      if (!answer) return false;
      const tts = p.requests.find(request => request.at >= answer.headersAt && request.path === '/speech/tts' && request.text === answer.answer && request.headersAt);
      return Boolean(tts && p.events.some(event => event.type === 'secondsight.voice.playing' && event.at >= tts.headersAt));
    };
    p.say = index => new Promise(resolve => { const source = p.context.createBufferSource(); source.buffer = p.sounds[index]; source.connect(p.destination);
      source.onended = resolve; source.start(); });
    p.snapshot = since => ({ at: now(), user: document.querySelector('#realtime-user')?.textContent,
      answer: document.querySelector('#realtime-answer')?.textContent, ordinaryAnswer: document.querySelector('#answer-text')?.textContent,
      status: document.querySelector('#status')?.textContent, chatCount: document.querySelectorAll('#desktop-chat .chat-turn').length,
      lastChat: document.querySelector('#desktop-chat .chat-turn:last-child')?.textContent, draft: document.querySelector('#question')?.value,
      editor: document.body.classList.contains('editor-open'), realtimeActive: !document.querySelector('#realtime-panel')?.hidden,
      peerCount: p.peers.length, peerStates: p.peers.map(peer => peer.connectionState),
      configuration: p.configuration, audioState: p.audioElements.map(audio => ({ paused: audio.paused, muted: audio.muted, attached: Boolean(audio.srcObject) })),
      events: p.events.filter(event => event.at >= since), audio: p.audio.filter(event => event.at >= since), requests: p.requests.filter(event => event.at >= since),
      sockets: p.sockets.map(socket => ({ ...socket })) });
  });
  let touch;
  try {
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#health-status')?.textContent.includes('服务连接正常'), null, { timeout: 20000 });
    await page.locator('#open-camera').click();
    const consent = page.locator('#camera-confirm'); if (await consent.isVisible()) await consent.click();
    await page.waitForFunction(() => document.querySelector('#camera-video')?.videoWidth > 0, null, { timeout: 12000 });
    result.fixtures = await page.evaluate(async () => {
      const p = window.fluidProbe, clips = [];
      for (const text of ['看一下这个产品的保质期。', '现在能看清了吗？', '这个杯子是什么颜色？']) {
        const response = await fetch('/tts?fmt=bin', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify({ text, rate: 1, quick: true }) });
        if (!response.ok) throw new Error(`Fixture TTS ${response.status}`);
        const buffer = await p.context.decodeAudioData(await response.arrayBuffer()); p.sounds.push(buffer); clips.push({ text, duration: buffer.duration });
      }
      return clips;
    });
    touch = await page.context().newCDPSession(page);
    const box = await page.locator('#mic').boundingBox(), point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const before = await page.evaluate(() => ({ at: performance.now(), rows: document.querySelectorAll('#desktop-chat .chat-turn').length }));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.locator('#status').filter({ hasText: '正在录音' }).waitFor({ timeout: 12000 });
    await page.evaluate(() => window.fluidProbe.say(2)); await page.waitForTimeout(200);
    const held = await page.evaluate(() => ({ at: performance.now(), sockets: window.fluidProbe.sockets.map(socket => ({ ...socket })) }));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(since => window.fluidProbe.playbackSince(since), before.at, { timeout: 50000 });
    const ordinary = await page.evaluate(since => window.fluidProbe.snapshot(since), before.at);
    result.rounds.push({ mode: 'ordinary-center-hold', before, held, ...ordinary });
    check(held.sockets.some(socket => socket.sentFrames > 0), 'ordinary sends PCM while held');
    check(ordinary.sockets.at(-1)?.finish === 1, 'ordinary submits exactly one finish');
    check(ordinary.chatCount === before.rows + 1 && !ordinary.editor && !ordinary.draft, 'ordinary stays in one conversation row');
    check(/红/.test(ordinary.lastChat || ordinary.ordinaryAnswer), 'ordinary current red cup answer');
    await page.waitForTimeout(1400);
    await page.locator('#realtime-toggle').click(); await page.locator('#realtime-confirm').click();
    await page.locator('#realtime-state').filter({ hasText: '已连接' }).waitFor({ timeout: 35000 });
    for (let index = 0; index < 3; index++) {
      await page.evaluate(index => window.fluidProbe.paint(index), index); await page.waitForTimeout(700);
      const start = await page.evaluate(() => ({ at: performance.now(), rows: document.querySelectorAll('#desktop-chat .chat-turn').length }));
      try {
        await page.evaluate(index => window.fluidProbe.say(index), index);
        await page.waitForFunction(since => window.fluidProbe.events.some(event => event.at >= since && event.type === 'conversation.item.input_audio_transcription.completed'), start.at, { timeout: 22000 });
        await page.waitForFunction(since => window.fluidProbe.playbackSince(since), start.at, { timeout: 35000 });
        const round = await page.evaluate(since => window.fluidProbe.snapshot(since), start.at); result.rounds.push({ mode: 'native-realtime-current-view', index, start, ...round });
        check(round.realtimeActive && round.peerCount === 1 && round.peerStates[0] === 'connected', `realtime ${index} keeps same connected peer`);
        check(round.chatCount === start.rows + 1 && !round.editor && !round.draft, `realtime ${index} uses one inline row`);
        check(index === 0 ? /没|未|没有|看不清|无法/.test(round.answer) && !/12个月|2026/.test(round.answer)
          : index === 1 ? /12\s*个?月/.test(round.answer) && /2026年10月1日/.test(round.answer) : /红/.test(round.answer), `realtime ${index} answers its current frame`);
        await page.waitForTimeout(1600);
      } catch (error) { result.errors.push({ phase: `realtime-${index}`, message: error.message }); result.rounds.push({ mode: 'native-realtime-current-view', index, start, ...(await page.evaluate(since => window.fluidProbe.snapshot(since), start.at)) }); break; }
    }
    check(await page.locator('#desktop-chat .chat-turn').count() === before.rows + 4, 'four questions produce exactly four conversation rows including delayed updates');
    // Opt in to one additional paid fixture and native response after the visual checks.
    if (new URL(page.url()).searchParams.get('qa_greeting') === '1') {
      const rowsBeforeGreeting = await page.locator('#desktop-chat .chat-turn').count();
      const start = await page.evaluate(async () => {
        const p = window.fluidProbe;
        const response = await fetch('/tts?fmt=bin', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify({ text: '你好，请简单介绍一下你自己。', rate: 1, quick: true }) });
        if (!response.ok) throw new Error(`Greeting fixture TTS ${response.status}`);
        const clip = await p.context.decodeAudioData(await response.arrayBuffer()); p.sounds.push(clip);
        const at = performance.now(); await p.say(p.sounds.length - 1); return at;
      });
      await page.waitForFunction(since => window.fluidProbe.audio.some(event => event.at >= since && event.type === 'playing' && event.kind === 'native-realtime' && !event.muted), start, { timeout: 25000 });
      await page.waitForFunction(since => window.fluidProbe.events.some(event => event.at >= since && event.type === 'conversation.item.input_audio_transcription.completed' && /介绍/.test(event.transcript)), start, { timeout: 25000 });
      await page.waitForTimeout(600);
      result.nativeGreeting = await page.evaluate(since => window.fluidProbe.snapshot(since), start);
      check(result.nativeGreeting.audio.some(event => event.type === 'playing' && event.kind === 'native-realtime' && !event.muted), 'nonvisual greeting uses native realtime audio');
      check(result.nativeGreeting.chatCount === rowsBeforeGreeting + 1, 'one spoken greeting creates one conversation row');
      check(/介绍/.test(result.nativeGreeting.user) && Boolean(result.nativeGreeting.answer.trim()), 'native greeting completes the full question');
      check(result.nativeGreeting.audioState.some(audio => !audio.paused && !audio.muted && audio.attached), 'native greeting is still playing before interruption');
    }
    await page.locator('#realtime-toggle').click();
    const stopped = await page.evaluate(() => performance.now()); await page.waitForTimeout(1600);
    const late = await page.evaluate(since => window.fluidProbe.snapshot(since), stopped); result.stopped = late;
    check(!late.realtimeActive && !late.events.some(event => event.type === 'secondsight.voice.playing') && !late.audio.some(event => event.type === 'playing'), 'no new playback starts observed for 1.6 seconds after stop');
    if (result.nativeGreeting) check(late.audioState.every(audio => audio.paused && audio.muted && !audio.attached), 'stopping during native audio pauses, mutes and detaches playback');
  } catch (error) {
    result.errors.push({ phase: 'setup-or-ordinary', message: error.message });
    result.failureSnapshot = await page.evaluate(() => window.fluidProbe?.snapshot(0)).catch(() => null);
  } finally {
    if (touch) { await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }).catch(() => {}); await touch.detach(); }
    result.probe = await page.evaluate(() => window.fluidProbe?.snapshot(0)).catch(() => null);
    if (await page.locator('#realtime-end').isVisible().catch(() => false)) await page.locator('#realtime-end').click().catch(() => {});
    await page.evaluate(() => { const p = window.fluidProbe; p?.sources.forEach(source => { try { source.stop(); } catch (_) {} }); clearInterval(p?.paintTimer); p?.context?.close(); }).catch(() => {});
  }
  result.finished = new Date().toISOString();
  result.pass = !result.errors.length && !result.pageErrors.length && result.checks.every(check => check.pass) && result.rounds.length === 4;
  return result;
}
