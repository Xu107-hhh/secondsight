/* Same-origin transport. Fetch is injectable so cancellation is testable. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TaskAPI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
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
          if (url === '/local-ocr') {
            if ([400, 413, 415, 422].includes(res.status)) throw new Error('本机识别无法读取这张照片，请重拍或换一张再试。');
            if (res.status === 429) throw new Error('本机读字正忙或已达次数上限，请稍后重试。');
            throw new Error('本机识别暂时不可用，请稍后重试。');
          }
          if (url === '/asr' && [400, 422].includes(res.status)) {
            throw new Error('录音没有有效声音或无法读取。请等“正在录音”后说话，再重新录音；当前对话仍保留。');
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
        if (timedOut) throw new Error('请求超时，请检查网络后点击重试。');
        if (controller.signal.aborted) throw new DOMException('请求已停止', 'AbortError');
        if (error instanceof TypeError) throw new Error('网络连接失败，请检查网络后点击重试。');
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    }
    const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: asciiSafeJSON(body) });
    return {
      health: ({ signal } = {}) => request('/task/health', {}, signal),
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
      async transcribe(wav, { signal } = {}) {
        const data = await request('/asr', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav }, signal);
        if (typeof data?.text !== 'string' || !data.text.trim()) throw new Error('没有听清，请靠近麦克风重录，或直接输入文字。');
        return data.text;
      },
      async synthesize(text, rate, { signal } = {}) {
        const blob = await request('/tts?fmt=bin', { ...json({ text, rate }), headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' } }, signal, true);
        if (!blob.size) throw new Error('语音为空，请点击重听。');
        return blob;
      },
    };
  }
  return { createTaskAPI, asciiSafeJSON };
});
