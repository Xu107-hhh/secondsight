(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TaskClient = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const PREFERENCES_KEY = 'secondsight_v2_preferences';
  const defaults = { font: 'normal', rate: 1, autoSpeak: true };
  const clone = value => JSON.parse(JSON.stringify(value));
  function preferences(value) {
    return {
      font: ['normal', 'large', 'largest'].includes(value?.font) ? value.font : defaults.font,
      rate: [0.8, 1, 1.2, 1.4].includes(Number(value?.rate)) ? Number(value.rate) : defaults.rate,
      autoSpeak: typeof value?.autoSpeak === 'boolean' ? value.autoSpeak : defaults.autoSpeak,
    };
  }
  function loadPreferences(storage) {
    try { return preferences(JSON.parse(storage?.getItem(PREFERENCES_KEY) || '{}')); }
    catch (_) { return { ...defaults }; }
  }
  function savePreferences(storage, value) {
    const safe = preferences(value);
    try { storage?.setItem(PREFERENCES_KEY, JSON.stringify(safe)); } catch (_) { /* Private browsing: preferences remain in memory. */ }
    return safe;
  }
  function splitSpeech(text, limit = 300) {
    const parts = []; let remaining = String(text || '');
    while (remaining.length) {
      if (remaining.length <= limit) { parts.push(remaining); break; }
      const head = remaining.slice(0, limit);
      const ends = [...head.matchAll(/[。！？!?；;\n]/g)];
      let cut = ends.length ? ends[ends.length - 1].index + 1 : limit;
      // Keep surrogate pairs together when a long sentence has no boundary.
      if (cut === limit && /[\uD800-\uDBFF]/.test(head[cut - 1])) cut--;
      parts.push(remaining.slice(0, cut)); remaining = remaining.slice(cut);
    }
    return parts;
  }
  function encodeWav(samples, inputRate) {
    const rate = 16000; const count = Math.round(samples.length * rate / inputRate);
    const bytes = new ArrayBuffer(44 + count * 2); const view = new DataView(bytes);
    const write = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
    write(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); write(8, 'WAVE'); write(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    write(36, 'data'); view.setUint32(40, count * 2, true);
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * inputRate / rate); const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * inputRate / rate)));
      let sum = 0; for (let j = start; j < end; j++) sum += samples[j];
      const sample = Math.max(-1, Math.min(1, sum / (end - start)));
      view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
    }
    return bytes;
  }
  function createTaskClient(api, { onChange = () => {} } = {}) {
    let generation = 0; let controller = null; let state = null; let result = null;
    let busy = false; let error = ''; let failed = null; let history = [];
    const snapshot = () => ({ state, result, busy, error, canRetry: Boolean(failed), history: [...history] });
    const emit = () => onChange(snapshot());
    function cancel() {
      generation++; controller?.abort(); controller = null; busy = false; emit();
    }
    async function run(payload) {
      cancel(); const token = generation; controller = new AbortController();
      busy = true; error = ''; failed = null; emit();
      try {
        const data = await api.turn(clone(payload), { signal: controller.signal });
        if (token !== generation) return null;
        state = clone(data.state); result = clone(data); busy = false; controller = null;
        if (payload.action === 'end') history = [];
        history.push({ text: payload.text, action: payload.action, result });
        emit(); return result;
      } catch (err) {
        if (token !== generation) return null;
        busy = false; controller = null;
        if (err.name !== 'AbortError') { error = err.message || '请求失败，请重试。'; failed = clone(payload); }
        emit(); return null;
      }
    }
    return {
      snapshot, cancel, inputChanged: cancel,
      token: () => generation, isCurrent: token => token === generation,
      newTask() { cancel(); state = null; result = null; error = ''; failed = null; history = []; emit(); },
      submit({ text = '', images = [], action = 'turn', reuse_aid = false, focus_image_id = null } = {}) {
        const payload = { state: clone(state), text, images: images.map(({ id, data_url, label }) => ({ id, data_url, label })), action, reuse_aid: reuse_aid === true };
        if (action === 'turn' && images.some(({ id }) => id === focus_image_id)) payload.focus_image_id = focus_image_id;
        return run(payload);
      },
      retry() { return failed ? run(clone(failed)) : Promise.resolve(null); },
    };
  }
  return { createTaskClient, loadPreferences, savePreferences, splitSpeech, encodeWav, PREFERENCES_KEY };
});
