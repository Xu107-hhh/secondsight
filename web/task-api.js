/* Same-origin transport. Fetch is injectable so cancellation is testable. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TaskAPI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // The inline provider receives base64: 6 MiB WAV becomes 8 MiB, below its 10 MB request limit.
  const MAX_ASR_BYTES = 6 * 1024 * 1024;
  const WAV_HEADER_BYTES = 44;
  const WAV_FRAME_BYTES = 2;
  const asciiSafeJSON = value => JSON.stringify(value).replace(/[\u0080-\uFFFF]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  function createTaskAPI({ fetch: fetcher = globalThis.fetch.bind(globalThis), timeoutMs = 65000 } = {}) {
    async function request(url, options = {}, signal, binary = false) {
      const controller = new AbortController();
      let timedOut = false;
      const abort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      try {
        const res = await fetcher(url, { ...options, signal: controller.signal });
        if (!res.ok) {
          if (url === '/task/visual') {
            const message = {
              413: '照片太大，请重拍或换一张。',
              422: '无法读取这张照片，请重拍或换一张。',
              429: '识别次数已达上限，请稍后再试。',
              503: '联网识别暂不可用，请稍后再试。',
              504: '识别超时，请检查网络后重试。',
            }[res.status] || '识别失败，请稍后重试。';
            throw Object.assign(new Error(message), { status: res.status });
          }
          if (url === '/local-ocr') {
            if ([400, 413, 415, 422].includes(res.status)) throw new Error('本机识别无法读取这张照片，请重拍或换一张再试。');
            if (res.status === 429) throw new Error('本机读字正忙或已达次数上限，请稍后重试。');
            throw new Error('本机识别暂时不可用，请稍后重试。');
          }
          if (url === '/asr') {
            const invalid = [400, 413, 415, 422].includes(res.status);
            const message = invalid
              ? res.status === 413 ? '录音太大，请缩短录音或直接输入文字；当前对话仍保留。' : '录音没有有效声音或无法读取。请等“正在录音”后说话，再重新录音；当前对话仍保留。'
              : ({
                429: '语音识别服务繁忙，请稍后点击重新识别或输入文字。',
                502: '语音识别服务连接失败，请点击重新识别或输入文字。',
                503: '语音识别服务暂不可用，请稍后点击重新识别或输入文字。',
                504: '语音识别服务响应超时，请点击重新识别或输入文字。',
              }[res.status] || '语音识别暂时失败，请点击重新识别或输入文字。');
            throw Object.assign(new Error(message), { status: res.status, retryable: !invalid });
          }
          if (url === '/task/turn' && res.status === 502 && res.headers?.get?.('X-Task-Error') === 'unverified_answer') {
            throw new Error('这次回答没能核实。可以重试这条消息，或换个说法再问。');
          }
          const messages = {
            400: '请求信息不完整，请检查文字或照片后再试。',
            413: '照片或录音太大，请减少照片或缩短录音后再试。',
            422: '任务信息无法读取，请新建任务后重试。',
            429: '服务繁忙，请稍后点击重试。',
            502: '服务暂时无法回答，请稍后重试。',
            503: '服务暂未就绪，请稍后重试或联系提供此页面的人。',
            504: '服务响应超时，请点击重试。',
          };
          throw new Error(messages[res.status] || '请求失败，请检查网络后重试。');
        }
        return binary ? await res.blob() : await res.json();
      } catch (error) {
        if (timedOut) throw Object.assign(new Error(url === '/asr' ? '语音识别等待超时，请点击重新识别或输入文字。' : '请求超时，请检查网络后点击重试。'), { retryable: true });
        if (controller.signal.aborted) throw new DOMException('请求已停止', 'AbortError');
        if (error instanceof TypeError) throw Object.assign(new Error(url === '/asr' ? '语音识别服务连接失败，请检查网络后点击重新识别或输入文字。' : '网络连接失败，请检查网络后点击重试。'), { retryable: true });
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    }
    const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: asciiSafeJSON(body) });
    async function transcribePart(wav, signal) {
      if (signal?.aborted) throw new DOMException('请求已停止', 'AbortError');
      const data = await request('/asr', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav }, signal);
      if (signal?.aborted) throw new DOMException('请求已停止', 'AbortError');
      if (typeof data?.text !== 'string' || !data.text.trim()) throw Object.assign(new Error('没有听清，请靠近麦克风重录，或直接输入文字。'), { retryable: false });
      return data.text;
    }
    return {
      health: ({ signal } = {}) => request('/task/health', {}, signal),
      async travelSources({ signal } = {}) {
        const data = await request('/travel/sources', {}, signal);
        if (!Array.isArray(data?.modes) || data.modes.some(mode => typeof mode.mode !== 'string' || !Array.isArray(mode.sources))) throw new Error('来源目录格式无法读取，请重新加载。');
        return data;
      },
      async localOCR(dataUrl, { signal } = {}) {
        const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
        if (!match) throw new Error('无法读取照片，请重拍或换一张再试。');
        const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
        const body = new FormData();
        body.append('image', new Blob([bytes], { type: match[1] }), `photo.${match[1].split('/')[1]}`);
        const data = await request('/local-ocr', { method: 'POST', body }, signal);
        if (typeof data?.text !== 'string' || !['ok', 'no_text'].includes(data.status) || Boolean(data.text.trim()) !== (data.status === 'ok')) {
          throw new Error('识别结果无法读取，请重试。');
        }
        return data;
      },
      async turn(body, { signal } = {}) {
        const data = await request('/task/turn', json(body), signal);
        if (!data || !data.state || typeof data.state !== 'object' || Array.isArray(data.state) || typeof data.answer !== 'string' || typeof data.speech !== 'string' || ['evidence', 'missing', 'next_steps', 'changes', 'warnings'].some(key => !Array.isArray(data[key]))) {
          throw new Error('回答格式无法读取，请点击重试。');
        }
        return data;
      },
      async visual(kind, image, { signal, question } = {}) {
        if (signal?.aborted) throw new DOMException('请求已停止', 'AbortError');
        const data = await request('/task/visual', json({ kind, image, ...(question ? { question: question.slice(0, 400) } : {}) }), signal);
        if (signal?.aborted) throw new DOMException('请求已停止', 'AbortError');
        if (typeof data?.text !== 'string' || typeof data.has_content !== 'boolean' || Boolean(data.text.trim()) !== data.has_content) {
          throw new Error('识别结果无法读取，请重试。');
        }
        return data;
      },
      async transcribe(wav, { signal } = {}) {
        if (wav.size <= MAX_ASR_BYTES) return transcribePart(wav, signal);

        // encodeWav produces a 44-byte header followed by mono, 16 kHz PCM16 samples.
        const header = await wav.slice(0, WAV_HEADER_BYTES).arrayBuffer();
        const info = new DataView(header);
        const tag = offset => String.fromCharCode(...new Uint8Array(header, offset, 4));
        const pcmBytes = wav.size - WAV_HEADER_BYTES;
        if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data'
          || info.getUint32(16, true) !== 16 || info.getUint16(20, true) !== 1 || info.getUint16(22, true) !== 1
          || info.getUint32(24, true) !== 16000 || info.getUint16(32, true) !== WAV_FRAME_BYTES
          || info.getUint16(34, true) !== 16 || info.getUint32(40, true) !== pcmBytes || pcmBytes % WAV_FRAME_BYTES) {
          throw new Error('长录音格式无法分段，请重新录音或直接输入文字。');
        }
        const maxFrames = Math.floor((MAX_ASR_BYTES - WAV_HEADER_BYTES) / WAV_FRAME_BYTES);
        const frames = pcmBytes / WAV_FRAME_BYTES;
        // Balanced parts avoid leaving a tiny tail that ASR would reject as too short.
        const partBytes = Math.ceil(frames / Math.ceil(frames / maxFrames)) * WAV_FRAME_BYTES;
        const transcripts = [];
        for (let start = WAV_HEADER_BYTES; start < wav.size; start += partBytes) {
          const samples = wav.slice(start, start + partBytes);
          const partHeader = new DataView(header.slice(0));
          partHeader.setUint32(4, WAV_HEADER_BYTES - 8 + samples.size, true);
          partHeader.setUint32(40, samples.size, true);
          const part = new Blob([partHeader.buffer, samples], { type: 'audio/wav' });
          try {
            transcripts.push((await transcribePart(part, signal)).trim());
          } catch (error) {
            if (error.name === 'AbortError') throw error;
            throw Object.assign(new Error(`长录音未完整转写。${error.message}`), { retryable: error.retryable, status: error.status });
          }
        }
        return transcripts.join(' ');
      },
      async synthesize(text, rate, { signal, quick } = {}) {
        const body = quick === true ? { text, rate, quick: true } : { text, rate };
        const blob = await request('/tts?fmt=bin', { ...json(body), headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' } }, signal, true);
        if (!blob.size) throw new Error('语音为空，请点击重听。');
        return blob;
      },
    };
  }
  return { createTaskAPI, asciiSafeJSON };
});
