(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TaskClient = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const PREFERENCES_KEY = 'secondsight_v2_preferences';
  const defaults = { font: 'normal', rate: 1, autoSpeak: true };
  const clone = value => JSON.parse(JSON.stringify(value));
  let turnSequence = 0;
  const nextTurnId = () => globalThis.crypto?.randomUUID?.() || `turn-${Date.now()}-${++turnSequence}-${Math.random().toString(36).slice(2)}`;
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
  function splitSpeechForPlayback(text) {
    const value = String(text || '');
    const first = /^[\s\S]{1,69}?[。！？!?；;\n]/.exec(value)?.[0] || splitSpeech(value, 70)[0];
    return first ? [first, ...splitSpeech(value.slice(first.length))] : [];
  }
  function createSpeechQueue({ parts, synthesize, signal, cache = new Map() }) {
    const pending = new Map();
    function get(index) {
      if (signal.aborted) return Promise.reject(new DOMException('停止朗读', 'AbortError'));
      const text = parts[index];
      if (text === undefined) return Promise.resolve(null);
      if (cache.has(text)) return Promise.resolve(cache.get(text));
      if (!pending.has(index)) {
        const promise = Promise.resolve().then(() => {
          if (signal.aborted) throw new DOMException('停止朗读', 'AbortError');
          return synthesize(text, signal);
        }).then(blob => {
          if (signal.aborted) throw new DOMException('停止朗读', 'AbortError');
          cache.set(text, blob); return blob;
        });
        // Prefetch may finish after a stop or fail before the player reaches it.
        promise.catch(() => {});
        pending.set(index, promise);
      }
      return pending.get(index);
    }
    return { get, prefetch: index => { get(index).catch(() => {}); } };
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
    let busy = false; let error = ''; let failed = null; let history = []; let travelDraft = null;
    let localExchanges = []; let unansweredUserTurns = [];
    function rememberUserTurn({ text, turn_id = nextTurnId() }) {
      if (text?.trim() && !unansweredUserTurns.some(turn => turn.turn_id === turn_id)) {
        unansweredUserTurns = [...unansweredUserTurns, { turn_id, text: text.slice(0, 6000) }].slice(-6);
      }
      return turn_id;
    }
    function consumeUnanswered(payload) {
      const accepted = new Set([payload.turn_id, ...(payload.unanswered_user_turns || []).map(turn => turn.turn_id)]);
      unansweredUserTurns = unansweredUserTurns.filter(turn => !accepted.has(turn.turn_id));
    }
    function rememberExchange({ question, answer, image, id = nextTurnId(), user_turn_id }) {
      if (!question?.trim() || !answer?.trim() || localExchanges.some(pair => pair.id === id)) return;
      const frame = image?.id ? `【历史画面 ${image.id}；记录时间 ${new Date().toISOString()}；仅对应这张图，不代表新画面】` : '';
      localExchanges = [...localExchanges, { id, user: (frame + question).slice(0, 1000), assistant: answer.slice(0, 1000) }].slice(-3);
      if (user_turn_id) consumeUnanswered({ turn_id: user_turn_id });
    }
    function dialoguePayload(payload, turn_id = nextTurnId()) {
      const unanswered_user_turns = clone(unansweredUserTurns.filter(turn => turn.turn_id !== turn_id));
      if (payload.action === 'turn') rememberUserTurn({ text: payload.text, turn_id });
      return { ...payload, dialogue_version: 1, turn_id, unanswered_user_turns,
        conversation_context: localExchanges.flatMap(pair => [{ role: 'user', text: pair.user }, { role: 'assistant', text: pair.assistant }]) };
    }
    const snapshot = () => ({ state, result, busy, error, travelDraft, canRetry: Boolean(failed), retryAction: failed?.action || null, history: [...history] });
    const emit = () => onChange(snapshot());
    function cancel() {
      generation++; controller?.abort(); controller = null; busy = false; travelDraft = null; emit();
    }
    async function run(payload) {
      cancel(); const token = generation; controller = new AbortController();
      busy = true; error = ''; failed = null; emit();
      try {
        const data = await api.turn(clone(payload), { signal: controller.signal });
        if (token !== generation) return null;
        if (payload.action === 'travel_draft' || data.travel_draft) {
          const draft = data.travel_draft;
          if (!draft || draft.task_id !== data.state.id || draft.base_revision !== data.state.revision
            || (state && (draft.task_id !== state.id || draft.base_revision !== state.revision))) {
            throw new Error('行程草稿已失效，请重新补充行程。');
          }
          state = clone(data.state); travelDraft = clone(draft); busy = false; controller = null;
          consumeUnanswered(payload);
          emit(); return clone(data);
        }
        state = clone(data.state); result = clone(data); busy = false; controller = null;
        const text = String(data.message?.text ?? data.answer ?? '');
        result.message = Object.freeze({ id: data.message?.id || data.message_id || payload.turn_id, text });
        result.answer = text; result.speech = text;
        consumeUnanswered(payload);
        if (data.state?.dialogue) localExchanges = localExchanges.filter(pair => !(payload.conversation_context || []).some((entry, index, entries) =>
          entry.role === 'user' && entry.text === pair.user && entries[index + 1]?.text === pair.assistant));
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
      snapshot, cancel, inputChanged: cancel, rememberExchange, rememberUserTurn,
      saveSession: () => ({ state, result, error, failed, history, travelDraft, localExchanges: clone(localExchanges), unansweredUserTurns: clone(unansweredUserTurns) }),
      restoreSession(saved) {
        cancel();
        state = saved?.state ?? null; result = saved?.result ?? null;
        error = saved?.error ?? ''; failed = saved?.failed ?? null;
        history = saved?.history ?? []; travelDraft = saved?.travelDraft ?? null;
        localExchanges = clone(saved?.localExchanges ?? []);
        unansweredUserTurns = clone(saved?.unansweredUserTurns ?? []);
        emit();
      },
      token: () => generation, isCurrent: token => token === generation,
      newTask() { cancel(); state = null; result = null; error = ''; failed = null; history = []; localExchanges = []; unansweredUserTurns = []; emit(); },
      setTravelDraft({ upserts = [], remove_ids = [], missing = [], summary = '请确认行程条件。' } = {}) {
        if (!state || busy) return false;
        error = ''; failed = null;
        travelDraft = { task_id: state.id, base_revision: state.revision, upserts: clone(upserts), remove_ids: [...remove_ids], missing: [...missing], summary };
        emit(); return true;
      },
      confirmTravelDraft({ upserts = [], remove_ids = [] } = {}) {
        if (!travelDraft || busy || travelDraft.task_id !== state?.id || travelDraft.base_revision !== state?.revision) return Promise.resolve(null);
        const travel_update = { task_id: state.id, base_revision: state.revision, upserts: clone(upserts), remove_ids: [...remove_ids] };
        return run(dialoguePayload({ state: clone(state), text: '', images: [], action: 'turn', reuse_aid: false, travel_update }));
      },
      submit({ text = '', images = [], action = 'turn', reuse_aid = false, focus_image_id = null, scene, shopping_entry, travel_update, travel_info, turn_id } = {}) {
        const payload = { state: clone(state), text, images: images.map(({ id, data_url, label }) => ({ id, data_url, label })), action, reuse_aid: reuse_aid === true };
        if (scene !== undefined) payload.scene = scene;
        if (shopping_entry !== undefined) payload.shopping_entry = shopping_entry;
        if (travel_update) payload.travel_update = clone(travel_update);
        if (action === 'travel_info' && travel_info) payload.travel_info = clone(travel_info);
        if (action === 'turn' && images.some(({ id }) => id === focus_image_id)) payload.focus_image_id = focus_image_id;
        return run(dialoguePayload(payload, turn_id));
      },
      retry() { return failed ? run(clone(failed)) : Promise.resolve(null); },
    };
  }
  return { createTaskClient, loadPreferences, savePreferences, splitSpeech, splitSpeechForPlayback, createSpeechQueue, encodeWav, PREFERENCES_KEY };
});
