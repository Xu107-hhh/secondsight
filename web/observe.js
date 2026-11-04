/* One opt-in camera session, independent of the conversation. */
(() => {
  'use strict';
  const sampleInterval = 500;
  const sessionLength = 60000;
  const frameLimit = 5;
  const sceneThreshold = 0.12;
  const stableThreshold = 0.045;
  const signatureSide = 24;

  function difference(a, b, shift = 0) {
    if (!a.length || a.length !== b.length) return 1;
    const start = Math.max(0, -shift);
    const end = Math.min(a.length, b.length - shift);
    let meanShift = 0;
    for (let i = start; i < end; i++) meanShift += a[i] - b[i + shift];
    // Compensate for small changes in exposure, while keeping major changes visible.
    const exposure = Math.max(-24, Math.min(24, meanShift / (end - start)));
    let sum = 0;
    for (let i = start; i < end; i++) sum += Math.abs(a[i] - b[i + shift] - exposure);
    return sum / ((end - start) * 255);
  }

  function sceneChanged(a, b) {
    if (difference(a, b) < sceneThreshold) return false;
    if (a.length !== signatureSide ** 2 * 3 || a.length !== b.length) return true;
    // Align by one sampled pixel in either direction to tolerate small hand drift.
    for (let row = -1; row <= 1; row++) {
      for (let col = -1; col <= 1; col++) {
        if ((row || col) && difference(a, b, (row * signatureSide + col) * 3) < sceneThreshold) return false;
      }
    }
    return true;
  }

  function createObserver({ signature, capture, describe, onResult, onState, clock = globalThis }) {
    let state = 'idle';
    let interval, deadline, request, previous, candidate, delivered, lastDescription;
    let attempts = 0, muted = false;

    function cancelSampling() {
      clock.clearInterval(interval);
      request?.abort();
      request = null;
      candidate = null;
    }

    function stop(reason = 'stop') {
      if (reason !== 'limit') delivered = null;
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
      if (previous && !sceneChanged(frame, previous)) { candidate = null; return; }
      if (previous || candidate) {
        if (!candidate || difference(frame, candidate) > stableThreshold) { candidate = frame; return; }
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
        const latest = signature();
        if (!latest || sceneChanged(frame, latest)) { candidate = latest; return; }
        previous = frame;
        const key = result.text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '').toLowerCase();
        const duplicate = key === lastDescription;
        lastDescription = key;
        if (!duplicate) delivered = frame;
        const stillCurrent = () => {
          const current = delivered === frame && signature();
          return Boolean(current && !sceneChanged(frame, current));
        };
        onResult({ result, image, duplicate, muted, stillCurrent });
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
        attempts = 0; muted = false; previous = null; delivered = null; lastDescription = null;
        deadline = clock.setTimeout(() => stop('timeout'), sessionLength);
        activate('start');
      },
      pause() {
        if (state !== 'active') return;
        cancelSampling();
        delivered = null;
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
