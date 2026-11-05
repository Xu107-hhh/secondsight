/* Real cloud, controlled synthetic video/audio. Not acoustic or phone validation. */
async page => {
  const roundCount = new URL(page.url()).searchParams.get('qa_rounds') === '3' ? 3 : 20;
  const delayedAsr = new URL(page.url()).searchParams.get('qa_delay_asr') === '1';
  await page.addInitScript(delayedAsr => {
    const probe = window.sequenceProbe = { events: [], audio: [], errors: [] };
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      constructor(...args) {
        super(...args);
        const watch = channel => channel.addEventListener('message', e => {
          try {
            const event = JSON.parse(e.data);
            probe.events.push({ type: event.type, at: performance.now(), transcript: event.transcript,
              status: event.response?.status,
              delta: event.type === 'response.audio_transcript.delta' ? event.delta : undefined,
              error: event.error?.code });
            if (delayedAsr && event.type === 'conversation.item.input_audio_transcription.completed') {
              e.stopImmediatePropagation();
              setTimeout(() => channel.onmessage?.({data:e.data}), 1800);
            }
          } catch (_) {}
        }, true);
        this.addEventListener('datachannel', e => watch(e.channel));
        const create = this.createDataChannel.bind(this);
        this.createDataChannel = (...args) => { const channel = create(...args); watch(channel); return channel; };
      }
    };
    const NativeAudio = window.Audio;
    window.Audio = function(...args) {
      const audio = new NativeAudio(...args);
      for (const type of ['playing', 'pause']) audio.addEventListener(type, () => probe.audio.push({ type, at: performance.now() }));
      return audio;
    };
    navigator.mediaDevices.getUserMedia = async constraints => {
      probe.context ||= new AudioContext(); await probe.context.resume();
      const tracks = [];
      if (constraints.audio) {
        probe.destination = probe.context.createMediaStreamDestination();
        const oscillator = probe.context.createOscillator(), gain = probe.context.createGain();
        gain.gain.value = 0.00001;
        oscillator.connect(gain); gain.connect(probe.destination); oscillator.start();
        tracks.push(...probe.destination.stream.getAudioTracks());
      }
      if (constraints.video) {
        probe.canvas = document.createElement('canvas'); probe.canvas.width = 640; probe.canvas.height = 480;
        probe.paint = index => {
          probe.frame = index;
          const ctx = probe.canvas.getContext('2d'); ctx.fillStyle = '#f3f0e8'; ctx.fillRect(0,0,640,480);
          ctx.fillStyle = ['#c22d37','#2760ba','#26794e'][index % 3];
          ctx.fillRect(190,110,220,220);
          if (index % 3 === 0) { ctx.lineWidth=20; ctx.strokeStyle=ctx.fillStyle; ctx.strokeRect(410,160,70,110); }
          ctx.fillStyle='#111'; ctx.textAlign='center'; ctx.font='40px sans-serif';
          ctx.fillText(['红色杯子','蓝色盒子','绿色书本'][index % 3],320,410);
        };
        probe.paint(0); tracks.push(...probe.canvas.captureStream(2).getVideoTracks());
        setInterval(() => probe.paint(probe.frame), 500);
      }
      return new MediaStream(tracks);
    };
  }, delayedAsr);
  await page.reload();
  if (new URL(page.url()).hostname.endsWith('modelscope.cn')) {
    await page.frameLocator('iframe[src*=".ms.show"]').first().locator('#realtime-toggle').waitFor({ timeout: 45000 });
    page = page.frames().find(frame => new URL(frame.url()).hostname.endsWith('.ms.show'));
  }
  await page.waitForFunction(() => document.querySelector('#health-status')?.textContent === '服务连接正常。', null, { timeout: 30000 });
  await page.locator('#realtime-toggle').click(); await page.locator('#realtime-confirm').click();
  await page.locator('#realtime-state').filter({ hasText: '已连接' }).waitFor({ timeout: 30000 });
  await page.evaluate(async () => {
    const p = window.sequenceProbe;
    p.sounds = [];
    for (const text of ['眼前是什么？只说物品和颜色。', '等一下，现在是什么颜色？']) {
      const response = await fetch('/tts?fmt=bin', {method:'POST',headers:{'Content-Type':'application/json',Accept:'audio/mpeg'},body:JSON.stringify({text,rate:1,quick:true})});
      if (!response.ok) throw new Error('Fixture TTS failed');
      p.sounds.push(await p.context.decodeAudioData(await response.arrayBuffer()));
    }
    p.say = index => { const source=p.context.createBufferSource();source.buffer=p.sounds[index];source.connect(p.destination);source.start(); };
  });
  const rounds = [];
  for (let index = 0; index < roundCount; index++) {
    const start = await page.evaluate(i => {
      const p=window.sequenceProbe;p.paint(i);
      return {event:p.events.length,audio:p.audio.length,at:performance.now()};
    },index);
    await page.waitForTimeout(700);
    await page.evaluate(() => window.sequenceProbe.say(0));
    const interrupted = roundCount === 3 ? index === 1 : [3,8,13].includes(index);
    let terminalFrom = start.event;
    try {
      await page.waitForFunction(n => window.sequenceProbe.events.slice(n).some(e=>e.type==='response.created'),start.event,{timeout:12000});
      if (interrupted) {
        await page.waitForTimeout(200);
        terminalFrom = await page.evaluate(() => window.sequenceProbe.events.length);
        await page.evaluate(() => window.sequenceProbe.say(1));
        await page.waitForFunction(n=>window.sequenceProbe.events.slice(n).filter(e=>e.type==='response.created').length>=2,start.event,{timeout:12000});
      }
      await page.waitForFunction(n => window.sequenceProbe.events.slice(n).some(e=>e.type==='response.done' && e.status==='completed'),terminalFrom,{timeout:12000});
      await page.waitForTimeout(900);
    } catch (_) { rounds.push({index:index+1,failure:'Response deadline',interrupted}); }
    rounds.push(await page.evaluate(({start,index,interrupted})=>({index:index+1,expected:['红色杯子','蓝色盒子','绿色书本'][index%3],interrupted,
      events:window.sequenceProbe.events.slice(start.event),audio:window.sequenceProbe.audio.slice(start.audio),
      user:document.querySelector('#realtime-user').textContent,answer:document.querySelector('#realtime-answer').textContent}),{start,index,interrupted}));
  }
  await page.locator('#realtime-end').click();
  const before = await page.evaluate(()=>window.sequenceProbe.audio.filter(e=>e.type==='playing').length);
  await page.waitForTimeout(1500);
  return {environment:'Controlled synthetic camera/microphone and real WebRTC; playback timing is not acoustic timing',delayedAsr,rounds,
    stopped:await page.evaluate(n=>({panelHidden:document.querySelector('#realtime-panel').hidden,latePlaying:window.sequenceProbe.audio.filter(e=>e.type==='playing').length-n}),before)};
}
