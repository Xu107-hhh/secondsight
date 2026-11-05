/* Real cloud, controlled synthetic video/audio. Not acoustic or phone validation. */
async page => {
  const browserPage = page;
  const roundCount = new URL(page.url()).searchParams.get('qa_rounds') === '3' ? 3 : 20;
  const delayedAsr = new URL(page.url()).searchParams.get('qa_delay_asr') === '1';
  await page.addInitScript(delayedAsr => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({autoSpeak:true,font:'normal',rate:1}));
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
              error: event.type === 'error' ? event : undefined });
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
    if (window.speechSynthesis) {
      const speak = speechSynthesis.speak.bind(speechSynthesis);
      speechSynthesis.speak = utterance => {
        utterance.addEventListener('start', () => probe.audio.push({type:'playing',kind:'local-speech',at:performance.now()}));
        utterance.addEventListener('end', () => probe.audio.push({type:'ended',kind:'local-speech',at:performance.now()}));
        speak(utterance);
      };
    }
    window.Audio = function(...args) {
      const audio = new NativeAudio(...args);
      for (const type of ['playing', 'pause']) audio.addEventListener(type, () => probe.audio.push({ type, at: performance.now(), kind: audio.srcObject ? 'realtime' : 'speech' }));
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
    for (const text of ['看一下这个产品的保质期。', '现在能看清了吗？', '这个杯子是什么颜色？']) {
      const response = await fetch('/tts?fmt=bin', {method:'POST',headers:{'Content-Type':'application/json',Accept:'audio/mpeg'},body:JSON.stringify({text,rate:1,quick:true})});
      if (!response.ok) throw new Error('Fixture TTS failed');
      p.sounds.push(await p.context.decodeAudioData(await response.arrayBuffer()));
    }
    p.say = index => { const source=p.context.createBufferSource();source.buffer=p.sounds[index];source.connect(p.destination);source.start(); };
  });
  await browserPage.setViewportSize({width:390,height:844});
  await page.evaluate(() => {
    const p = window.sequenceProbe;
    p.paint = index => {
      p.frame=index; const c=p.canvas.getContext('2d'); c.fillStyle='#f7f1df';c.fillRect(0,0,640,480);
      c.fillStyle='#111'; c.textAlign='left';c.font='36px sans-serif';c.fillText('面包',40,90);
      if (index===1) {c.fillText('保质期：12个月',40,180);c.fillText('生产日期：2026年10月1日',40,270);}
      if (index===2) { c.fillStyle='#ce2525';c.fillRect(190,100,200,230);c.lineWidth=20;c.strokeStyle='#ce2525';c.strokeRect(390,150,70,100); }
    };p.paint(0);
  });
  const rounds=[];
  for (let i=0;i<3;i++) {
    await page.evaluate(i=>window.sequenceProbe.paint(i),i);await page.waitForTimeout(650);
    const start=await page.evaluate(()=>({at:performance.now(),events:window.sequenceProbe.events.length,audio:window.sequenceProbe.audio.length}));
    await page.evaluate(i=>window.sequenceProbe.say(i),i);
    await page.waitForFunction(n=>window.sequenceProbe.events.slice(n).some(e=>e.type==='conversation.item.input_audio_transcription.completed'),start.events,{timeout:25000});
    if(i<2) await page.waitForFunction(()=>/没有读到|保质期.*12/.test(document.querySelector('#realtime-answer').textContent),null,{timeout:25000});
    else await page.waitForFunction(()=>/红/.test(document.querySelector('#realtime-answer').textContent),null,{timeout:25000});
    await page.waitForFunction(n=>window.sequenceProbe.audio.slice(n).some(e=>e.type==='playing'),start.audio,{timeout:20000});
    rounds.push(await page.evaluate(({i,start})=>({i,answer:document.querySelector('#realtime-answer').textContent,chat:document.querySelector('#desktop-chat .chat-turn:last-child')?.textContent,chatCount:document.querySelectorAll('#desktop-chat .chat-turn').length,active:!document.querySelector('#realtime-panel').hidden,draft:document.querySelector('#question').value,photos:document.querySelectorAll('#photos .photo-item').length,elapsed_ms:performance.now()-start.at,audio:window.sequenceProbe.audio.slice(start.audio),events:window.sequenceProbe.events.slice(start.events)}),{i,start}));
    await browserPage.screenshot({path:`output/playwright/rc7-realtime-${i}.png`});
  }
  await page.locator('#realtime-toggle').click();
  const before=await page.evaluate(()=>window.sequenceProbe.audio.filter(e=>e.type==='playing').length);await page.waitForTimeout(1400);
  return {scope:'Synthetic media with actual cloud/WebRTC, not physical phone acoustics',rounds,stopped:await page.evaluate(n=>({hidden:document.querySelector('#realtime-panel').hidden,latePlaying:window.sequenceProbe.audio.filter(e=>e.type==='playing').length-n}),before)};
}
