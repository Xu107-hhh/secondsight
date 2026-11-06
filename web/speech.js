/* Same-origin streaming PCM speech. No provider credentials or voice fallback. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightSpeech = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const abortError = () => Object.assign(new Error('语音操作已取消。'), { name: 'AbortError' });
  function pending() {
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    // Capture may fail before the caller releases the mic and awaits finish().
    promise.catch(() => {});
    return { promise, resolve, reject };
  }
  function createPcmEncoder(sampleRate) {
    const ratio = sampleRate / 16000; let sum = 0, weight = 0;
    const encode = values => {
      const buffer = new ArrayBuffer(values.length * 2), view = new DataView(buffer);
      values.forEach((value, i) => { value = Math.max(-1, Math.min(1, value)); view.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true); });
      return buffer;
    };
    return {
      push(samples) {
        const values = [];
        // Weighted intervals preserve fractional 44.1 kHz boundaries between frames.
        for (const sample of samples) {
          let remaining = 1;
          while (remaining > 1e-9) {
            const take = Math.min(remaining, ratio - weight);
            sum += sample * take; weight += take; remaining -= take;
            if (weight >= ratio - 1e-9) { values.push(sum / weight); sum = 0; weight = 0; }
          }
        }
        return encode(values);
      },
      flush() { const values = weight > 1e-9 ? [sum / weight] : []; sum = 0; weight = 0; return encode(values); },
    };
  }
  function createSpeechLeveler(sampleRate) {
    // Fixed 20ms frames make the result independent of HTTP packet boundaries.
    const frame = new Float32Array(Math.round(sampleRate * 0.02));
    const targetRms = 10 ** (-22 / 20), ceiling = 0.85;
    let filled = 0, energy = 0, voicedSamples = 0, gain = null;
    function level(samples) {
      let power = 0, peak = 0;
      for (const sample of samples) { power += sample * sample; peak = Math.max(peak, Math.abs(sample)); }
      // Leave silence and background below -50dBFS unchanged.
      if (!samples.length || power / samples.length < 0.00001) return samples;
      energy += power; voicedSamples += samples.length;
      const desired = Math.min(4, targetRms / Math.sqrt(energy / voicedSamples));
      const safeGain = ceiling / peak;
      const start = Math.min(gain ?? desired, safeGain);
      const smoothing = 1 - Math.exp(-samples.length / (sampleRate * 0.1));
      const end = Math.min(start + (desired - start) * smoothing, safeGain);
      for (let i = 0; i < samples.length; i++) {
        samples[i] *= start + (end - start) * (i + 1) / samples.length;
      }
      gain = end;
      return samples;
    }
    return {
      push(samples) {
        const output = new Float32Array(Math.floor((filled + samples.length) / frame.length) * frame.length);
        let offset = 0, written = 0;
        while (offset < samples.length) {
          const count = Math.min(frame.length - filled, samples.length - offset);
          frame.set(samples.subarray(offset, offset + count), filled); filled += count; offset += count;
          if (filled === frame.length) {
            output.set(level(frame), written); written += frame.length; filled = 0;
          }
        }
        return output;
      },
      flush() {
        const tail = frame.slice(0, filled); filled = 0;
        return level(tail);
      },
    };
  }
  function createSpeech(options = {}) {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    const audioContext = options.createAudioContext || (() => new AudioContextClass());
    const gum = options.getUserMedia || (constraints => navigator.mediaDevices.getUserMedia(constraints));
    const socket = options.createWebSocket || (url => new WebSocket(url));
    const worklet = options.createWorkletNode || ((context, name) => new AudioWorkletNode(context, name));
    const request = options.fetch || ((...args) => fetch(...args));
    const clock = options.clock || globalThis;
    const supported = Boolean((options.createAudioContext || (AudioContextClass && 'audioWorklet' in AudioContextClass.prototype))
      && (options.createWorkletNode || globalThis.AudioWorkletNode) && (options.createWebSocket || globalThis.WebSocket)
      && (options.getUserMedia || globalThis.navigator?.mediaDevices?.getUserMedia));
    let outputContext; const playbackStops = new Set();
    function preparePlayback() {
      try {
        if (!outputContext || outputContext.state === 'closed') outputContext = audioContext();
        Promise.resolve(outputContext.resume()).catch(() => {});
        return true;
      } catch (_) { return false; }
    }
    function dispose() {
      for (const stop of playbackStops) stop();
      if (outputContext) Promise.resolve(outputContext.close()).catch(() => {});
      outputContext = null;
    }

    function startRecording({ signal, onPartial } = {}) {
      const ready = pending(), result = pending(), timers = new Set();
      let context, stream, input, capture, ws, encoder, ended = false, finishing = false, flushed = false, sentFinish = false, connected = false, captureReady = false;
      let bytes = 0, queuedBytes = 0; const queue = [];
      const later = (fn, ms) => { const id = clock.setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
      const clear = id => { clock.clearTimeout(id); timers.delete(id); };
      let setupTimer, finishTimer;
      const stopCapture = () => {
        stream?.getTracks().forEach(track => track.stop());
        if (capture) { capture.port.onmessage = null; capture.disconnect(); }
        input?.disconnect();
        if (context && context.state !== 'closed') { Promise.resolve(context.close()).catch(() => {}); context = null; }
      };
      const settle = (error, text = '') => {
        if (ended) return;
        ended = true; for (const timer of timers) clock.clearTimeout(timer); timers.clear();
        signal?.removeEventListener('abort', cancel); stopCapture(); queue.length = 0;
        ws?.close();
        if (error) { ready.reject(error); result.reject(error); }
        else { ready.resolve(); result.resolve(text); }
      };
      const fail = message => settle(message instanceof Error ? message : new Error(message));
      const cancel = () => settle(abortError());
      function sendAudio(buffer) {
        if (ended || !buffer.byteLength) return;
        bytes += buffer.byteLength;
        if (bytes > 1920000) { fail('录音已超过一分钟，请分段提问。'); return; }
        if (!connected) {
          queuedBytes += buffer.byteLength;
          if (queuedBytes > 256000) { fail('语音连接较慢，录音缓冲已满，请检查网络后重试。'); return; }
          queue.push(buffer); return;
        }
        if (ws.bufferedAmount + buffer.byteLength > 256000) { fail('网络较慢，无法继续发送语音，请重试。'); return; }
        try { for (let offset = 0; offset < buffer.byteLength; offset += 64000) ws.send(buffer.slice(offset, offset + 64000)); }
        catch (_) { fail('语音连接已中断，请重试。'); }
      }
      function submit() {
        if (ended || !connected || !flushed || sentFinish) return;
        sentFinish = true;
        try { ws.send(JSON.stringify({ type: 'finish' })); }
        catch (_) { fail('语音连接已中断，请重试。'); }
      }
      const handle = { ready: ready.promise, done: result.promise, finish() {
        if (ended || finishing) return result.promise;
        finishing = true;
        if (!capture) { settle(null); return result.promise; }
        finishTimer = later(() => fail('语音识别超时，请重试。'), 20000);
        capture.port.postMessage({ type: 'finish' });
        return result.promise;
      }, cancel };
      if (signal?.aborted) { cancel(); return handle; }
      signal?.addEventListener('abort', cancel, { once: true });
      if (!supported) { fail('此浏览器暂不支持流式录音，请使用兼容录音或文字提问。'); return handle; }
      setupTimer = later(() => fail('语音连接超时，请检查网络后重试。'), 15000);
      try {
        // Create and resume during the originating gesture, before permission awaits.
        context = audioContext(); const resumed = context.resume();
        Promise.resolve(resumed).catch(error => { if (!ended) fail(error); });
        const url = new URL('/speech/asr', (options.location || globalThis.location).href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = socket(url.href);
        ws.onmessage = event => {
          if (ended) return;
          let message; try { message = JSON.parse(event.data); } catch (_) { fail('语音服务返回了无效结果，请重试。'); return; }
          if (message.type === 'ready' && !connected) {
            connected = true; if (captureReady) clear(setupTimer);
            // These bytes were already counted while captured, so flush directly.
            try { for (const buffer of queue) ws.send(buffer); } catch (_) { fail('语音连接已中断，请重试。'); return; }
            queue.length = 0; queuedBytes = 0; submit();
          } else if (message.type === 'partial') onPartial?.(String(message.text || ''));
          else if (message.type === 'final') {
            if (!sentFinish) { fail('语音识别提前结束，请重试。'); return; }
            clear(finishTimer); settle(null, String(message.text || '').trim());
          } else if (message.type === 'error') fail(message.message || '语音识别暂不可用，请重试。');
        };
        ws.onerror = () => { if (!ended) fail('语音连接失败，请检查网络后重试。'); };
        ws.onclose = () => { if (!ended) fail('语音连接已中断，请重试。'); };
        (async () => {
          try {
            const granted = await gum({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
            if (ended) { granted.getTracks().forEach(track => track.stop()); return; }
            stream = granted;
            await context.audioWorklet.addModule('/pcm-capture.js');
            if (ended) return;
            encoder = createPcmEncoder(context.sampleRate); input = context.createMediaStreamSource(stream);
            capture = worklet(context, 'secondsight-pcm-capture');
            capture.port.onmessage = event => {
              if (ended || flushed) return;
              if (event.data?.type === 'samples') sendAudio(encoder.push(event.data.samples));
              else if (event.data?.type === 'flushed') {
                sendAudio(encoder.flush()); flushed = true; stopCapture(); submit();
              }
            };
            capture.onprocessorerror = () => fail('录音处理已中断，请重试。');
            stream.getTracks().forEach(track => track.addEventListener?.('ended', () => { if (!ended && !finishing) fail('麦克风已断开，请重试。'); }, { once: true }));
            input.connect(capture); capture.connect(context.destination);
            await resumed; if (ended || finishing) return;
            captureReady = true; if (connected) clear(setupTimer); ready.resolve();
            later(() => { if (!finishing) fail('录音已超过一分钟，请分段提问。'); }, 60000);
          } catch (error) { if (!ended) fail(['NotAllowedError', 'SecurityError'].includes(error.name) ? '麦克风权限未开启，请允许后重试。' : '麦克风无法使用，请检查设备后重试。'); }
        })();
      } catch (_) { fail('流式录音无法启动，请检查浏览器权限后重试。'); }
      return handle;
    }

    function prepare(text, { signal } = {}) {
      const response = request('/speech/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal });
      // A queued request can fail before playback reaches the next part.
      response.catch(() => {});
      return response;
    }
    function speak(text, { signal, rate = 1, onStart, preparedResponse } = {}) {
      const result = pending(), controller = new AbortController(), sources = new Set(), timers = new Set();
      let context, reader, ended = false, receivedEnd = false, started = false, carry = null, nextTime = 0, wake, totalBytes = 0, idleTimer;
      const later = (fn, ms) => { const id = clock.setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
      const clearIdle = () => { clock.clearTimeout(idleTimer); timers.delete(idleTimer); };
      const waitForNetwork = () => { clearIdle(); idleTimer = later(() => settle(new Error('语音服务响应超时，请重播。')), 20000); };
      function settle(error) {
        if (ended) return;
        ended = true; controller.abort(); signal?.removeEventListener('abort', cancel); playbackStops.delete(cancel);
        for (const timer of timers) clock.clearTimeout(timer); timers.clear();
        for (const source of sources) { source.onended = null; try { source.stop(); } catch (_) {} source.disconnect(); } sources.clear();
        wake?.(); reader?.cancel().catch(() => {});
        if (context && context !== outputContext) Promise.resolve(context.close()).catch(() => {});
        if (error) result.reject(error); else result.resolve();
      }
      const cancel = () => settle(abortError());
      const checkComplete = () => { if (receivedEnd && !sources.size) settle(); };
      function markStart(at) {
        if (ended || started) return;
        if (context.state === 'running' && context.currentTime >= at) { started = true; onStart?.(); }
        else later(() => markStart(at), 20);
      }
      function schedule(samples, sampleRate) {
        if (!samples.length) return;
        const buffer = context.createBuffer(1, samples.length, sampleRate);
        buffer.getChannelData(0).set(samples);
        const source = context.createBufferSource(); source.buffer = buffer;
        source.playbackRate.value = Number.isFinite(rate) ? Math.min(2, Math.max(0.5, rate)) : 1;
        source.connect(context.destination); sources.add(source);
        const at = Math.max(context.currentTime + 0.02, nextTime); nextTime = at + buffer.duration / source.playbackRate.value;
        source.onended = () => { sources.delete(source); source.disconnect(); wake?.(); wake = null; checkComplete(); };
        source.start(at); if (!started && sources.size === 1) markStart(at);
      }
      if (signal?.aborted) { cancel(); return result.promise; }
      signal?.addEventListener('abort', cancel, { once: true });
      playbackStops.add(cancel);
      later(() => settle(new Error('语音播放超时，请重试。')), 90000);
      try {
        context = outputContext && outputContext.state !== 'closed' ? outputContext : audioContext(); const resumed = context.resume();
        Promise.resolve(resumed).catch(() => settle(new Error('语音播放未获允许，请点按重播。')));
        later(() => { if (!ended && context.state !== 'running') settle(new Error('语音播放未获允许，请点按重播。')); }, 1500);
        (async () => {
          try {
            waitForNetwork();
            const response = await (preparedResponse || prepare(text, { signal: controller.signal }));
            if (ended) { if (response.body) await response.body.getReader().cancel(); return; }
            clearIdle();
            if (!response.ok) {
              const message = {
                403: '语音连接验证失败，请刷新页面后重听。',
                429: '语音体验次数已达本小时上限，请稍后重听。',
                504: '语音服务响应超时，请稍后重听。',
              }[response.status] || '语音服务暂不可用，请稍后重听。';
              throw Object.assign(new Error(message), { status: response.status });
            }
            if (!response.body) throw new Error('语音服务暂不可用，请稍后重播。');
            const sampleRate = Number(response.headers.get('X-Audio-Sample-Rate'));
            if (sampleRate !== 24000 || !/^application\/octet-stream\b/i.test(response.headers.get('Content-Type') || '')) throw new Error('语音格式不受支持，请稍后重播。');
            const leveler = createSpeechLeveler(sampleRate);
            reader = response.body.getReader();
            while (!ended) {
              waitForNetwork();
              const packet = await reader.read(); if (ended) return;
              clearIdle();
              if (packet.done) break;
              let bytes = packet.value; totalBytes += bytes.byteLength;
              if (totalBytes > 5760000) throw new Error('语音内容过长，请分段重播。');
              if (carry !== null) { const joined = new Uint8Array(bytes.byteLength + 1); joined[0] = carry; joined.set(bytes, 1); bytes = joined; carry = null; }
              if (bytes.byteLength % 2) { carry = bytes[bytes.byteLength - 1]; bytes = bytes.subarray(0, -1); }
              for (let offset = 0; offset < bytes.byteLength && !ended; offset += 9600) {
                while (!ended && nextTime - context.currentTime > 2) await new Promise(resolve => { wake = resolve; });
                if (!ended) {
                  const part = bytes.subarray(offset, offset + 9600);
                  const data = new DataView(part.buffer, part.byteOffset, part.byteLength);
                  const samples = new Float32Array(part.byteLength / 2);
                  for (let i = 0; i < samples.length; i++) samples[i] = data.getInt16(i * 2, true) / 32768;
                  schedule(leveler.push(samples), sampleRate);
                }
              }
            }
            if (ended) return;
            if (carry !== null || !totalBytes) throw new Error('语音内容不完整，请重播。');
            schedule(leveler.flush(), sampleRate);
            receivedEnd = true; checkComplete();
          } catch (error) {
            if (!ended) settle(error instanceof TypeError ? new Error('语音连接中断，请检查网络后重听。') : error);
          }
        })();
      } catch (_) { settle(new Error('此浏览器无法播放在线语音，请使用文字回答。')); }
      return result.promise;
    }
    return { startRecording, speak, prepare, supported, preparePlayback, dispose };
  }
  return { createSpeech, createPcmEncoder, createSpeechLeveler };
});
