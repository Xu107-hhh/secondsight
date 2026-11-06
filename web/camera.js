/* Camera selection uses permission-exposed labels, never guesses opaque device IDs. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightCamera = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const front = /\b(?:front|user)\b|前置|前摄|自拍/i;
  const rear = /\b(?:back|rear|environment)\b|后置|后摄/i;
  const stop = stream => stream.getTracks().forEach(track => track.stop());
  const cancelled = () => new DOMException('Camera request was cancelled', 'AbortError');
  const denied = error => ['NotAllowedError', 'SecurityError'].includes(error.name);

  function videoConstraints(supported = globalThis.navigator?.mediaDevices?.getSupportedConstraints?.() || {}) {
    return { facingMode: { ideal: 'environment' }, ...(supported.resizeMode ? { resizeMode: { ideal: 'none' } } : {}) };
  }
  function rank(label) {
    if (!rear.test(label) || front.test(label) || /ultra|\btele(?:photo)?\b|超广|长焦|望远/i.test(label)) return 0;
    if (/\b(?:main|primary|default)\b|主摄|主相机|默认/i.test(label)) return 3;
    if (/\bwide(?:[ -]?angle)?\b|广角/i.test(label)) return 2;
    // This Android label identifies the logical rear camera on the verified
    // phone. The deviceId sent below still comes from enumerateDevices().
    return /^camera2\s+0\b.*\b(?:back|rear)\b/i.test(label) ? 1 : 0;
  }
  async function acquireCamera({
    getUserMedia = constraints => globalThis.navigator.mediaDevices.getUserMedia(constraints),
    enumerateDevices = () => globalThis.navigator?.mediaDevices?.enumerateDevices?.() || [],
    getSupportedConstraints = () => globalThis.navigator?.mediaDevices?.getSupportedConstraints?.() || {},
    isCurrent = () => true,
  } = {}) {
    if (!isCurrent()) throw cancelled();
    const video = videoConstraints(getSupportedConstraints());
    const request = deviceId => ({ audio: false, video: { ...video, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) } });
    const guard = stream => {
      if (!isCurrent()) { stop(stream); throw cancelled(); }
      return stream;
    };
    const obtain = async deviceId => {
      try { return guard(await getUserMedia(request(deviceId))); }
      catch (error) {
        // Preserve a denial even after view cancellation: the app uses it to
        // suppress automatic permission retries until an explicit user action.
        if (!isCurrent() && !denied(error)) throw cancelled();
        throw error;
      }
    };
    const initial = await obtain();
    let devices;
    try { devices = await enumerateDevices(); }
    catch (_) { return guard(initial); }
    guard(initial);
    const currentId = initial.getVideoTracks()[0]?.getSettings?.().deviceId;
    const candidates = devices.filter(device => device.kind === 'videoinput' && device.deviceId && rank(device.label || ''));
    const bestRank = Math.max(0, ...candidates.map(device => rank(device.label)));
    const preferred = candidates.filter(device => rank(device.label) === bestRank);
    if (preferred.some(device => device.deviceId === currentId) || preferred.length !== 1) return initial;
    const chosen = preferred[0];
    stop(initial);
    try {
      const next = await obtain(chosen.deviceId);
      const track = next.getVideoTracks()[0], settings = track?.getSettings?.() || {};
      if ((!settings.facingMode || settings.facingMode === 'environment') && !front.test(track?.label || '')
          && (!settings.deviceId || settings.deviceId === chosen.deviceId)) return next;
      stop(next);
    } catch (error) {
      if (!isCurrent() || denied(error)) throw error;
    }
    // A camera may disappear or reject an exact device request. Restore the
    // original known camera once; do not repeat selection or permission loops.
    return obtain(currentId);
  }
  async function resetZoom(stream, isCurrent = () => true) {
    const track = stream.getVideoTracks?.()[0];
    try {
      const range = track?.getCapabilities?.().zoom;
      if (!isCurrent() || !(range?.min <= 1 && range.max >= 1) || !(track.getSettings?.().zoom > 1)) return;
      const { zoom, advanced = [], ...base } = track.getConstraints?.() || {};
      const preserved = advanced.map(({ zoom, ...constraints }) => constraints).filter(value => Object.keys(value).length);
      await track.applyConstraints?.({ ...base, advanced: [...preserved, { zoom: 1 }] });
    } catch (_) { /* Optional zoom control must not disable the preview. */ }
  }
  async function configurePreview(stream, isCurrent = () => true) {
    if (!isCurrent()) return;
    await resetZoom(stream, isCurrent);
    if (!isCurrent()) return;
    const track = stream.getVideoTracks?.()[0];
    const observed = () => track?.getSettings?.() || {};
    const size = ({ width, height }) => Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
      ? [Math.min(width, height), Math.max(width, height)] : null;
    try {
      const before = observed(), dimensions = size(before);
      const capabilities = track?.getCapabilities?.() || {};
      const original = track?.getConstraints?.() || {};
      const quality = {};
      if (dimensions && dimensions[0] < 720 && dimensions[1] < 1280) {
        quality.width = { ideal: 1280 }; quality.height = { ideal: 960 };
      }
      if (Array.isArray(capabilities.focusMode) && capabilities.focusMode.includes('continuous') && before.focusMode !== 'continuous') {
        quality.focusMode = { ideal: 'continuous' };
      }
      if (!Object.keys(quality).length) return before;
      if (!isCurrent()) return;
      await track.applyConstraints?.({ ...original, ...quality });
      if (!isCurrent()) return;
      const after = observed(), actual = size(after);
      if (dimensions && actual && Math.abs(dimensions[0] / dimensions[1] - actual[0] / actual[1]) > 0.03) {
        if (!isCurrent()) return;
        await track.applyConstraints?.(original);
        if (!isCurrent()) return;
        return observed();
      }
      return after;
    } catch (_) {
      if (!isCurrent()) return;
      try { return observed(); } catch (_) { /* Optional controls cannot disable capture. */ }
    }
  }
  return { acquireCamera, resetZoom, configurePreview, videoConstraints };
});
