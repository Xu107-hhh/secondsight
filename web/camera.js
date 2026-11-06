/* Camera selection uses permission-exposed labels, never guesses opaque device IDs. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SecondSightCamera = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const front = /\b(?:front|user)\b|前置|前摄|自拍/i;
  const rear = /\b(?:back|rear|environment)\b|后置|后摄/i;
  const tele = /\btele(?:photo)?\b|长焦|望远/i;
  const ultra = /ultra|超广/i;
  const main = /\b(?:main|primary)\b|主摄|主相机/i;
  const camera2Number = label => /\bcamera2\s+(\d{1,2})(?![\d.])/i.exec(label)?.[1];
  const androidLens = label => camera2Number(label) || /(?:\bcamera|相机|摄像头)[\s(:#_-]*(\d{1,2})(?![\d.])/i.exec(label)?.[1];
  const measuredPhone = () => /\bPMW110\b/i.test(globalThis.navigator?.userAgent || '');
  const verifiedMain = new WeakSet();
  const stop = stream => stream.getTracks().forEach(track => track.stop());
  const cancelled = () => new DOMException('Camera request was cancelled', 'AbortError');
  const denied = error => ['NotAllowedError', 'SecurityError'].includes(error.name);

  function videoConstraints(supported = globalThis.navigator?.mediaDevices?.getSupportedConstraints?.() || {}) {
    return { facingMode: { ideal: 'environment' }, ...(supported.resizeMode ? { resizeMode: { ideal: 'none' } } : {}) };
  }
  function rank(label, numberedRear) {
    if (!rear.test(label) || front.test(label) || ultra.test(label) || tele.test(label)) return 0;
    if (main.test(label)) return 3;
    if (/\bwide(?:[ -]?angle)?\b|广角/i.test(label)) return 2;
    // This Android label identifies the logical rear camera on the verified
    // phone. The deviceId sent below still comes from enumerateDevices().
    return (camera2Number(label) === '0' || (numberedRear && androidLens(label) === '0')) ? 1 : 0;
  }
  function labelRole(label, facing) {
    if (front.test(label) || (facing && facing !== 'environment') || (!rear.test(label) && facing !== 'environment')) return 'unconfirmed';
    if (tele.test(label)) return 'tele';
    if (ultra.test(label)) return 'unconfirmed';
    if (main.test(label)) return 'main';
    // Only this phone's numbered lenses have been matched to Android camera-service records.
    if (measuredPhone()) {
      const number = androidLens(label);
      if (number === '4') return 'tele';
      if (number === '0') return 'main';
    }
    return 'unconfirmed';
  }
  function lensStatus(stream) {
    const track = stream?.getVideoTracks?.()[0];
    if (!track || track.readyState === 'ended') return 'unconfirmed';
    const role = labelRole(track.label || '', track.getSettings?.().facingMode);
    return role === 'unconfirmed' && verifiedMain.has(stream) ? 'main' : role;
  }
  function matchesPreferred(stream, chosen) {
    const track = stream.getVideoTracks()[0], settings = track?.getSettings?.() || {};
    const label = track?.label || '', actual = androidLens(label), requested = androidLens(chosen.label);
    if (!track || (settings.facingMode && settings.facingMode !== 'environment') || front.test(label)
        || tele.test(label) || ultra.test(label) || labelRole(label, settings.facingMode) === 'tele'
        || (settings.deviceId && settings.deviceId !== chosen.deviceId) || (actual && requested && actual !== requested)) return false;
    // The enumeration label is evidence only when the selected track actually reports that ID.
    if (settings.deviceId === chosen.deviceId && labelRole(chosen.label, 'environment') === 'main') verifiedMain.add(stream);
    return true;
  }
  async function withinLensBudget(promise) {
    let timer;
    try {
      return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500); })]);
    } finally { clearTimeout(timer); }
  }
  async function acquireCamera({
    getUserMedia = constraints => globalThis.navigator.mediaDevices.getUserMedia(constraints),
    enumerateDevices = () => globalThis.navigator?.mediaDevices?.enumerateDevices?.() || [],
    getSupportedConstraints = () => globalThis.navigator?.mediaDevices?.getSupportedConstraints?.() || {},
    isCurrent = () => true,
  } = {}) {
    if (!isCurrent()) throw cancelled();
    const video = videoConstraints(getSupportedConstraints());
    const request = (deviceId, exactOnly) => ({ audio: false, video: { ...(exactOnly ? {} : video), ...(deviceId ? { deviceId: { exact: deviceId } } : {}) } });
    const guard = stream => {
      if (!isCurrent()) { stop(stream); throw cancelled(); }
      return stream;
    };
    const obtain = async (deviceId, exactOnly = false) => {
      if (!isCurrent()) throw cancelled();
      try { return guard(await getUserMedia(request(deviceId, exactOnly))); }
      catch (error) {
        // Preserve a denial even after view cancellation: the app uses it to
        // suppress automatic permission retries until an explicit user action.
        if (!isCurrent() && !denied(error)) throw cancelled();
        throw error;
      }
    };
    const findPreferred = async () => {
      let devices;
      try { devices = await enumerateDevices(); } catch (_) { return null; }
      const cameras = devices.filter(device => device.kind === 'videoinput' && device.deviceId);
      // Quark exposed "Camera N" labels here. Restrict the numeric hint to
      // the measured phone or its observed set; camera positions in the list vary.
      const rearNumbers = cameras.filter(d => rear.test(d.label) && !front.test(d.label)).map(d => androidLens(d.label));
      const numberedRear = measuredPhone() || (cameras.length === 5 && [ '0', '2', '3', '4' ].every(n => rearNumbers.includes(n))
        && cameras.some(d => front.test(d.label) && androidLens(d.label) === '1'));
      const score = d => rank(d.label || '', numberedRear);
      const bestRank = Math.max(0, ...cameras.map(score));
      const preferred = cameras.filter(d => bestRank > 0 && score(d) === bestRank);
      return preferred.length === 1 ? preferred[0] : null;
    };

    // Previously granted sites can see lens labels while idle. Opening the
    // default lens first can stall device listing on multi-camera phones.
    let idleChoice = null;
    let chosen = await withinLensBudget(findPreferred().then(device => (idleChoice = device)));
    let currentId;
    if (!chosen) {
      const initial = await obtain();
      // First-time grants expose labels only now; an idle query that missed
      // its deadline might also have completed while the permission UI was up.
      chosen = idleChoice || await withinLensBudget(findPreferred()) || idleChoice;
      guard(initial);
      currentId = initial.getVideoTracks()[0]?.getSettings?.().deviceId;
      if (!chosen || (chosen.deviceId === currentId && matchesPreferred(initial, chosen))) return initial;
      stop(initial);
    }
    try {
      // This is the exact-only request that twice yielded HAL0 + a decoded frame in Quark.
      const next = await obtain(chosen.deviceId, androidLens(chosen.label) === '0' && !camera2Number(chosen.label));
      if (matchesPreferred(next, chosen)) return next;
      stop(next);
    } catch (error) {
      if (!isCurrent() || denied(error)) throw error;
    }
    // Restore the previously opened camera if known, otherwise request the
    // browser's rear default once. Never retry a denied permission.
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
  return { acquireCamera, lensStatus, resetZoom, configurePreview, videoConstraints };
});
