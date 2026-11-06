/* Bidirectional WebRTC. Media stays detached until the server accepts session configuration. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightRealtime = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // Retry the same configuration on the existing channel after 2.8s and 7.8s total.
  const configRetryDelays = [2800, 5000];
  const connectionErrors = {
    upstream_auth: '实时服务未通过权限验证，请检查连接配置；可以先使用拍照或点按录音。',
    upstream_busy: '实时服务暂时繁忙，请稍后重试或使用拍照、点按录音。',
    upstream_rejected: '实时服务未能建立会话，请稍后重试或使用拍照、点按录音。',
    invalid_answer: '实时服务返回的连接信息无效，请重新连接。',
    upstream_connect_timeout: '暂时无法连到实时服务，请检查网络后重试；可以先使用拍照或点按录音。',
    upstream_timeout: '实时服务响应超时，请稍后重试或使用拍照、点按录音。',
    upstream_network: '实时服务网络连接失败，请检查网络后重试；可以先使用拍照或点按录音。',
  };
  function connectionFailure(response) {
    const code = response.headers?.get?.('X-Realtime-Error');
    if (Object.hasOwn(connectionErrors, code)) return connectionErrors[code];
    if (response.status === 429) return '本小时实时连接次数已达上限，请稍后再试；可以继续拍照或点按录音。';
    if (response.status === 503) return '实时服务尚未就绪，请检查连接配置；可以先使用拍照或点按录音。';
    if (response.status === 504) return connectionErrors.upstream_timeout;
    if (response.status === 403) return '请刷新当前页面后重新连接。';
    return '实时连接没有成功，请稍后重试或使用点按录音。';
  }
  function canvasVideo(video, camera, drawVideo) {
    const settings = camera.getVideoTracks()[0].getSettings();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    if (!context || !canvas.captureStream) throw new Error('此浏览器暂不支持实时画面，请使用拍照提问。');
    const draw = () => {
      if (drawVideo && video.readyState >= 2) { drawVideo(canvas, 960); return; }
      const width = video.videoWidth || settings.width || 640, height = video.videoHeight || settings.height || 480;
      const scale = Math.min(1, 640 / Math.max(width, height));
      const targetWidth = Math.round(width * scale), targetHeight = Math.round(height * scale);
      if (canvas.width !== targetWidth) canvas.width = targetWidth;
      if (canvas.height !== targetHeight) canvas.height = targetHeight;
      if (video.readyState >= 2) context.drawImage(video, 0, 0, canvas.width, canvas.height);
    };
    draw();
    const stream = canvas.captureStream(1), track = stream.getVideoTracks()[0];
    track.enabled = false;
    const timer = setInterval(draw, 1000);
    return { track, stream, stop() { clearInterval(timer); stream.getTracks().forEach(t => t.stop()); } };
  }
  function createRealtime(options = {}) {
    const gum = options.getUserMedia || (constraints => navigator.mediaDevices.getUserMedia(constraints));
    const request = options.fetch || ((...args) => fetch(...args));
    const clock = options.clock || globalThis;
    let generation = 0, active = null, state = 'idle';
    const notify = (next, message = '') => { state = next; options.onState?.(next, message); };
    const current = session => active === session && session.generation === generation;
    const mark = (session, name) => {
      if (!current(session) || session.marks.has(name)) return;
      session.marks.add(name);
      const perTurn = ['speech_end', 'first_text', 'first_audio', 'interrupted'].includes(name);
      const since = perTurn ? session.turn.stoppedAt || session.turn.startedAt || session.started : session.started;
      options.onTiming?.(name, Date.now() - since, perTurn ? { turn_id: session.turn.itemId || null } : {});
    };
    function send(session, event) {
      if (!current(session) || session.channel?.readyState !== 'open') return false;
      const eventId = `ss_${session.generation}_${++session.events}`;
      session.channel.send(JSON.stringify({ event_id: eventId, ...event }));
      if (event.type === 'response.cancel') {
        session.cancelEvents.add(eventId);
        if (session.cancelEvents.size > 64) session.cancelEvents.delete(session.cancelEvents.values().next().value);
      }
      return eventId;
    }
    function silence(session) {
      session.audio.muted = true; session.audio.pause(); session.audio.srcObject = null;
    }
    function stop({ keepCamera = false, message = '' } = {}) {
      const session = active; generation++; active = null;
      if (!session) return;
      session.controller.abort();
      for (const timer of session.timers) clock.clearTimeout(timer);
      session.timers.clear(); session.wake?.();
      silence(session); session.remote = null;
      session.videoSource?.stop();
      session.local?.getAudioTracks().forEach(track => track.stop());
      if (!keepCamera) session.camera?.getVideoTracks().forEach(track => track.stop());
      session.channel?.close(); session.peer?.close();
      if (!session.transcriptionOnly || session.camera) options.onClose?.({ cameraStream: keepCamera ? session.camera : null });
      notify('idle', message);
    }
    function fail(session, message) { if (current(session)) stop({ message }); }
    function later(session, fn, delay) {
      const id = clock.setTimeout(() => { if (session.timers.delete(id) && current(session)) fn(); }, delay);
      session.timers.add(id); return id;
    }
    function clearTimer(session, name) {
      clock.clearTimeout(session[name]); session.timers.delete(session[name]); session[name] = null;
    }
    function sendConfiguration(session, settings, attempt = 0) {
      if (!current(session) || session.configured) return;
      const eventId = send(session, { type: 'session.update', session: settings });
      if (eventId) session.updateSent = eventId;
      if (attempt < configRetryDelays.length) {
        session.configRetryTimer = later(session, () => sendConfiguration(session, settings, attempt + 1), configRetryDelays[attempt]);
      }
    }
    const pause = (session, delay) => new Promise(resolve => {
      session.wake = resolve;
      later(session, () => { session.wake = null; resolve(); }, delay);
    });
    function interrupt() {
      const session = active;
      if (!session || !session.configured) return;
      session.deferredResponse = null;
      clearTimer(session, 'responseTimer');
      silence(session);
      if (session.responseId) session.cancelled.add(session.responseId);
      if (session.responding) send(session, { type: 'response.cancel' });
      session.responding = false; session.responseId = null; session.text = '';
      notify('listening', '我在听，可以继续说。');
      mark(session, 'interrupted');
    }
    function resumeDeferred(session) {
      const deferred = session.deferredResponse;
      if (!current(session) || !deferred?.done || !session.transcriptReady || session.userSpeaking || deferred.turn !== session.turn || session.turn.delivered) return;
      const resume = () => {
        session.responseTimer = null;
        if (session.deferredResponse !== deferred || session.turn !== deferred.turn || session.turn.delivered || session.userSpeaking) return;
        session.deferredResponse = null;
        const eventId = send(session, { type: 'response.create' });
        if (eventId) {
          session.pendingResponseTurns.push(session.turn);
          session.createEvents.set(eventId, session.turn);
          if (session.createEvents.size > 64) session.createEvents.delete(session.createEvents.keys().next().value);
        }
      };
      // A newer VAD response may already be queued behind the cancelled one.
      // Give its creation a chance to arrive before requesting a replacement.
      if (session.pendingResponseTurns.includes(session.turn)) {
        if (!session.responseTimer) session.responseTimer = later(session, resume, 250);
      } else resume();
    }
    function rejectInput(session) {
      // A late response.created has no input turn ID. Close this generation so
      // an untranscribed answer cannot be mistaken for the next approved turn.
      if (current(session)) stop({ keepCamera: true,
        message: '这次没有听清，实时互动已暂停。请重新连接，或使用点按录音和文字提问。' });
    }
    async function play(session) {
      if (session.transcriptionOnly) return;
      if (!current(session) || !session.transcriptReady || session.userSpeaking || !session.remote || !session.responseId || session.cancelled.has(session.responseId)) return;
      session.audio.srcObject = session.remote; session.audio.muted = false;
      try {
        await session.audio.play();
        if (!current(session)) silence(session);
        else mark(session, 'first_audio');
      } catch (_) { if (current(session)) options.onPlaybackBlocked?.(); }
    }
    async function enableMedia(session) {
      if (!current(session) || session.configured || !session.updateSent) return;
      session.configured = true;
      clearTimer(session, 'configRetryTimer');
      try {
        session.audioTrack.enabled = true;
        await session.audioSender.replaceTrack(session.audioTrack);
        if (!current(session)) return;
        // An attached sender is not proof of RTP transmission. Confirm audio packets first.
        if (session.videoSource) {
          let sentAudio = false;
          for (let attempt = 0; attempt < 50 && current(session); attempt++) {
            const stats = await session.audioSender.getStats();
            if (!current(session)) return;
            stats.forEach(report => { if (report.type === 'outbound-rtp' && (report.kind === 'audio' || report.mediaType === 'audio') && report.packetsSent > 0) sentAudio = true; });
            if (sentAudio) break;
            await pause(session, 40);
          }
          if (!current(session)) return;
          if (!sentAudio) throw new Error('实时语音没有连通，请检查网络后重试。');
          session.videoSource.track.enabled = true;
          await session.videoSender.replaceTrack(session.videoSource.track);
          if (!current(session)) return;
        }
        clock.clearTimeout(session.setupTimer); session.timers.delete(session.setupTimer);
        mark(session, 'media_ready'); notify('listening', '已连接，直接说话即可。说话可以打断回答。');
      } catch (error) { fail(session, /[\u3400-\u9fff]/.test(error.message || '') ? error.message : '连接中断，请重试或使用点按录音。'); }
    }
    function message(session, raw, channel) {
      if (!current(session)) return;
      let event; try { event = JSON.parse(raw); } catch (_) { return; }
      const type = event.type;
      if (session.transcriptionOnly && type?.startsWith('response.')) return;
      if (type === 'session.created') {
        if (session.marks.has('session_created')) return;
        session.channel = channel;
        sendConfiguration(session, {
          modalities: ['text', 'audio'], input_audio_format: 'pcm', output_audio_format: 'pcm',
          audio: { output: { voice: 'Serena' } },
          input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
          instructions: session.instructions,
          turn_detection: { type: 'semantic_vad', prefix_padding_ms: 500, silence_duration_ms: session.transcriptionOnly ? 1200 : 800, threshold: 0.5, interrupt_response: true, create_response: !session.transcriptionOnly },
        });
        mark(session, 'session_created'); return;
      }
      if (type === 'session.updated') { enableMedia(session); return; }
      if (type === 'error') {
        // An automatic response may win the race with our fallback request.
        // A correlated request failure only retires that request, not the peer
        // or the already running VAD response. No provider error text is shown.
        const requestedTurn = session.createEvents.get(event.error?.event_id);
        if (requestedTurn) {
          session.createEvents.delete(event.error.event_id);
          const pending = session.pendingResponseTurns.lastIndexOf(requestedTurn);
          if (pending !== -1) session.pendingResponseTurns.splice(pending, 1);
          if (requestedTurn === session.turn && !session.turn.delivered) notify('listening', '这次未能完成回答，请再说一次，或使用文字提问。');
          return;
        }
        // Server VAD may have already cancelled the same response when our cancel arrives.
        // Only a known harmless error for our own cancel is safe to ignore, even
        // when a newer response has started. Unrelated errors remain actionable.
        if (['response_cancel_not_active', 'no_active_response'].includes(event.error?.code)
            && session.cancelEvents.delete(event.error?.event_id)) return;
        fail(session, '实时连接暂时不可用，请重试或使用点按录音。'); return;
      }
      if (!session.configured) return;
      if (type === 'input_audio_buffer.speech_started') {
        if (event.item_id && session.seenInputs.has(event.item_id)) return;
        if (event.item_id) session.seenInputs.add(event.item_id);
        clearTimer(session, 'transcriptTimer');
        session.inputItemId = event.item_id || null; session.transcriptReady = false;
        session.turn = { itemId: session.inputItemId, startedAt: Date.now() };
        for (const name of ['speech_end', 'first_text', 'first_audio', 'interrupted']) session.marks.delete(name);
        session.userSpeaking = true; interrupt(); options.onSpeechStart?.({ itemId: session.inputItemId }); return;
      }
      if (type === 'input_audio_buffer.speech_stopped') {
        if (session.inputItemId && event.item_id !== session.inputItemId) return;
        if (session.turn.stopped) return;
        session.turn.stopped = true; session.turn.stoppedAt = Date.now();
        // Retain every committed input, including superseded inputs whose ASR
        // has not arrived. Their first response must not inherit a newer gate.
        if (!session.transcriptionOnly && !session.turn.responseSeen && !session.pendingResponseTurns.includes(session.turn)) session.pendingResponseTurns.push(session.turn);
        session.userSpeaking = false; options.onSpeechEnd?.({ itemId: session.inputItemId });
        if (!session.turn.transcribed && !session.transcriptTimer) session.transcriptTimer = later(session, () => rejectInput(session), 10000);
        notify('thinking', '听到了，正在回答…'); mark(session, 'speech_end'); return;
      }
      if (type === 'conversation.item.input_audio_transcription.failed') {
        if (session.inputItemId && event.item_id !== session.inputItemId) return;
        rejectInput(session); return;
      }
      if (type === 'conversation.item.input_audio_transcription.completed') {
        if (session.inputItemId && event.item_id !== session.inputItemId) return;
        if (session.turn.transcribed) return;
        clearTimer(session, 'transcriptTimer');
        const text = String(event.transcript || '');
        if (!text.trim()) { rejectInput(session); return; }
        // Returning false synchronously hands this turn to the app's evidence flow.
        // Do not release any remote audio or provisional answer before that decision.
        const turn = session.turn;
        turn.transcribed = true;
        const claimed = options.onTranscript?.('user', text, true, { itemId: event.item_id || null }) === false;
        if (!current(session)) return;
        if (session.turn !== turn) return;
        if (claimed) {
          turn.external = true;
          // Keep an unresolved VAD response attached to this turn even if its
          // response.created arrives after the next question's transcription.
          if (!session.transcriptionOnly && !turn.responseSeen && !session.pendingResponseTurns.includes(turn)) session.pendingResponseTurns.push(turn);
          session.transcriptReady = false;
          interrupt(); return;
        }
        session.transcriptReady = true;
        resumeDeferred(session);
        if (session.responseId) {
          if (session.responding) notify('speaking', '正在回答，直接开口即可打断。');
          if (session.text) { mark(session, 'first_text'); options.onTranscript?.('assistant', session.text, Boolean(session.textComplete)); }
          play(session);
        }
        return;
      }
      if (type === 'response.created') {
        const id = event.response?.id;
        if (!id || session.seenResponses.has(id)) return;
        session.seenResponses.add(id);
        clearTimer(session, 'responseTimer');
        // Qwen omits the input item ID here. Ownership follows VAD generation
        // order on the ordered DataChannel; arbitrary cross-turn reordering
        // cannot be correlated by the documented response event schema.
        const turn = session.pendingResponseTurns.shift() || session.turn;
        turn.responseSeen = true;
        if (turn !== session.turn || turn.external || turn.delivered) {
          silence(session); session.cancelled.add(id);
          send(session, { type: 'response.cancel' });
          session.responding = false; session.responseId = null; session.text = '';
          // VAD can skip an interrupted response. If that makes the next answer
          // ambiguous, cancel it and regenerate for the approved current turn
          // after its matching done instead of releasing the ambiguous answer.
          session.deferredResponse = session.turn.external || session.turn.delivered ? null : { id, turn: session.turn, done: false };
          if (session.turn.delivered) notify('listening', '可以继续问，说话即可打断。');
          return;
        }
        session.deferredResponse = null;
        session.responseId = id; session.responding = true; session.text = ''; session.textComplete = false;
        if (session.userSpeaking) { interrupt(); return; }
        if (!session.transcriptReady) {
          // RTP cannot be replayed after a late transcript. Cancel now and request
          // a fresh response only after both intent approval and cancellation finish.
          silence(session); session.cancelled.add(id);
          session.deferredResponse = { id, turn: session.turn, done: false };
          send(session, { type: 'response.cancel' });
          session.responding = false; session.responseId = null;
          return;
        }
        if (session.transcriptReady) { turn.delivered = true; notify('speaking', '正在回答，直接开口即可打断。'); play(session); }
        return;
      }
      const responseId = event.response_id || event.response?.id;
      if (type === 'response.done' && session.deferredResponse?.id === responseId) {
        session.deferredResponse.done = true; resumeDeferred(session); return;
      }
      if (!session.responseId || session.cancelled.has(responseId) || (responseId && responseId !== session.responseId)) return;
      if (['response.audio_transcript.delta', 'response.text.delta'].includes(type)) {
        session.text += event.delta || '';
        if (session.transcriptReady) { mark(session, 'first_text'); options.onTranscript?.('assistant', session.text, false); }
      } else if (['response.audio_transcript.done', 'response.text.done'].includes(type)) {
        session.text = event.transcript || event.text || session.text; session.textComplete = true;
        if (session.transcriptReady) options.onTranscript?.('assistant', session.text, true);
      } else if (type === 'response.done') {
        session.responding = false;
        if (['failed', 'incomplete'].includes(event.response?.status)) {
          interrupt(); notify('listening', '这次未能完成回答，请再说一次，或使用文字提问。'); return;
        }
        notify('listening', '可以继续问，说话即可打断。');
      }
    }
    async function start({ cameraStream = null, video, withVideo = true, instructions = '', transcriptionOnly = false } = {}) {
      stop({ keepCamera: true });
      const session = { generation: ++generation, started: Date.now(), marks: new Set(), timers: new Set(), events: 0,
        controller: new AbortController(), camera: cameraStream, cancelled: new Set(), cancelEvents: new Set(), instructions, transcriptionOnly,
        turn: {}, pendingResponseTurns: [], seenResponses: new Set(), seenInputs: new Set(), createEvents: new Map(),
        audio: options.createAudio ? options.createAudio() : new Audio() };
      active = session; session.audio.autoplay = true; session.audio.muted = true;
      session.audio.setAttribute?.('playsinline', '');
      notify('connecting', '正在连接，请允许使用麦克风和相机…');
      mark(session, 'start');
      try {
        if (withVideo && !session.camera && options.acquireCamera) {
          try {
            const selected = await options.acquireCamera(() => current(session));
            if (!current(session)) { selected.getTracks().forEach(track => track.stop()); return false; }
            session.camera = selected;
          } catch (error) {
            if (!session.transcriptionOnly) throw error;
            // Shopping can continue by voice or uploaded material without a camera.
            if (!current(session)) return false;
          }
        }
        const local = await gum({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: withVideo && !session.camera && !session.transcriptionOnly ? { facingMode: { ideal: 'environment' } } : false });
        if (!current(session)) { local.getTracks().forEach(track => track.stop()); return false; }
        session.local = local; session.camera ||= local.getVideoTracks().length ? local : null;
        session.audioTrack = local.getAudioTracks()[0];
        if (!session.audioTrack) throw new Error('没有找到麦克风，请使用点按录音或文字提问。');
        session.audioTrack.enabled = false;
        for (const track of [...local.getTracks(), ...(session.camera?.getVideoTracks() || [])]) {
          track.addEventListener?.('ended', () => fail(session, '麦克风或相机已断开，请重新连接。'), { once: true });
        }
        mark(session, 'permission_ready');
        // A person reading the permission prompt is not a network timeout.
        session.setupTimer = later(session, () => fail(session, session.updateSent && !session.configured
          ? '实时设置还未得到确认，请重新开启实时互动，或按住说话提问。'
          : session.marks.has('sdp_ready')
          ? '服务已响应，但实时音视频通道未连通。请检查网络后重试，也可以继续拍照或点按录音。'
          : '实时连接超时，请检查网络后重试，也可以继续拍照或点按录音。'), 25000);
        notify('connecting', '权限已开启，正在连接实时服务…');
        if (session.camera) {
          options.onPreview?.(session.camera);
          if (video) { video.srcObject = session.camera; await video.play?.(); }
          if (!current(session)) return false;
        }
        const health = await request('/realtime/health', { signal: session.controller.signal });
        if (!current(session)) return false;
        const info = health.ok ? await health.json() : null;
        if (!current(session)) return false;
        if (!info?.ok || !info?.configured) throw new Error('实时服务尚未配置就绪，可以继续拍照或点按录音。');
        const peer = options.createPeer ? options.createPeer() : new RTCPeerConnection({ iceServers: [] });
        session.peer = peer;
        peer.onconnectionstatechange = () => {
          if (!current(session)) return;
          if (peer.connectionState === 'disconnected') {
            if (session.disconnectTimer) return;
            session.beforeDisconnect = state;
            notify('reconnecting', '网络暂时中断，正在恢复连接…');
            session.disconnectTimer = later(session, () => fail(session, '网络未能恢复，请重新连接或使用点按录音。'), 6000);
          } else if (peer.connectionState === 'connected') {
            const recovering = Boolean(session.disconnectTimer);
            clearTimer(session, 'disconnectTimer');
            if (recovering && state === 'reconnecting') notify(session.beforeDisconnect, '连接已恢复，可以继续互动。');
          } else if (['failed', 'closed'].includes(peer.connectionState)) fail(session, '实时连接已断开，请检查网络后重试。');
        };
        peer.ontrack = event => { if (!current(session)) return; session.remote = event.streams[0] || new MediaStream([event.track]); play(session); };
        const attach = channel => {
          channel.onmessage = event => message(session, event.data, channel);
          channel.onclose = () => fail(session, '实时连接已结束，可以重新连接。');
        };
        session.channel = peer.createDataChannel('oai-events'); attach(session.channel);
        peer.ondatachannel = event => { if (current(session)) attach(event.channel); else event.channel.close(); };
        session.audioSender = peer.addTrack(session.audioTrack, local);
        await session.audioSender.replaceTrack(null);
        if (!current(session)) return false;
        if (session.camera && withVideo && !session.transcriptionOnly) {
          session.videoSource = (options.createVideo || canvasVideo)(video, session.camera, options.drawVideo);
          session.videoSource.track.enabled = false;
          session.videoSender = peer.addTrack(session.videoSource.track, session.videoSource.stream);
          await session.videoSender.replaceTrack(null);
          if (!current(session)) return false;
        }
        const offer = await peer.createOffer(); if (!current(session)) return false;
        await peer.setLocalDescription(offer); if (!current(session)) return false;
        while (peer.iceGatheringState !== 'complete' && current(session)) await pause(session, 50);
        if (!current(session)) return false;
        const response = await request('/realtime/session', { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: peer.localDescription.sdp, signal: session.controller.signal });
        if (!current(session)) return false;
        if (!response.ok) throw new Error(connectionFailure(response));
        const answer = await response.text(); if (!current(session)) return false;
        await peer.setRemoteDescription({ type: 'answer', sdp: String(answer).trim().replace(/\r?\n/g, '\r\n') + '\r\n' });
        mark(session, 'sdp_ready');
        if (current(session) && !session.configured) notify('connecting', '正在建立实时音视频通道…');
        return current(session);
      } catch (error) {
        if (current(session)) fail(session, ['NotAllowedError', 'SecurityError'].includes(error.name)
          ? '相机或麦克风权限未开启。请在网站权限中允许后重试，也可以拍照或输入文字。'
          : ['NotFoundError', 'NotReadableError'].includes(error.name) ? '相机或麦克风无法使用，请检查设备后重试。'
            : /[\u3400-\u9fff]/.test(error.message || '') ? error.message : '实时连接失败，请重试或使用点按录音。');
        return false;
      }
    }
    return { start, stop, interrupt, resumeAudio() { if (active) play(active); }, get state() { return state; }, get active() { return Boolean(active); } };
  }
  return { createRealtime };
});
