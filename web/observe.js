/* One opt-in camera session, independent of the conversation. */
(() => {
  'use strict';
  const sampleInterval = 500;
  const sessionLength = 60000;
  const frameLimit = 5;

  function difference(a, b) {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / (a.length * 255);
  }

  function createObserver({ signature, capture, describe, onResult, onState, clock = globalThis }) {
    let state = 'idle';
    let interval, deadline, request, previous, candidate;
    let attempts = 0, muted = false;
    const descriptions = new Set();

    function cancelSampling() {
      clock.clearInterval(interval);
      request?.abort();
      request = null;
      candidate = null;
    }

    function stop(reason = 'stop') {
      if (state === 'idle') return;
      cancelSampling();
      clock.clearTimeout(deadline);
      state = 'idle';
      onState(state, reason);
    }

    async function sample() {
      if (state !== 'active' || request) return;
      const frame = signature();
      if (!frame) return;
      if (previous) {
        if (difference(frame, previous) < 0.12) { candidate = null; return; }
        if (!candidate || difference(frame, candidate) > 0.045) { candidate = frame; return; }
      }
      const image = capture();
      if (!image) return;
      const controller = new AbortController();
      request = controller;
      candidate = null;
      attempts++;
      try {
        const result = await describe(image, controller.signal);
        if (controller !== request) return;
        previous = frame;
        const key = result.text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '').toLowerCase();
        const duplicate = descriptions.has(key);
        descriptions.add(key);
        onResult({ result, image, duplicate, muted });
      } catch (error) {
        if (controller === request) stop(error.status === 429 ? 'rate' : 'error');
      } finally {
        if (controller === request) {
          request = null;
          if (attempts >= frameLimit) stop('limit');
        }
      }
    }

    function activate(reason) {
      state = 'active';
      onState(state, reason);
      interval = clock.setInterval(sample, sampleInterval);
      sample();
    }

    return {
      get state() { return state; },
      start() {
        if (state !== 'idle') return;
        attempts = 0; muted = false; previous = null; descriptions.clear();
        deadline = clock.setTimeout(() => stop('timeout'), sessionLength);
        activate('start');
      },
      pause() {
        if (state !== 'active') return;
        cancelSampling();
        state = 'paused';
        onState(state, 'pause');
      },
      resume() {
        if (state !== 'paused') return;
        if (attempts >= frameLimit) { stop('limit'); return; }
        activate('resume');
      },
      mute() { muted = true; },
      stop,
    };
  }

  const api = { createObserver };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.SceneObserver = api;
})();
