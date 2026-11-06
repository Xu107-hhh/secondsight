const { test } = require('node:test');
const assert = require('node:assert/strict');
const { acquireCamera, resetZoom, configurePreview, videoConstraints } = require('../web/camera.js');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const device = (deviceId, label) => ({ kind: 'videoinput', deviceId, label });
function stream(deviceId = 'current', facingMode = 'environment', label = '') {
  const track = { label, stopped: false, getSettings: () => ({ deviceId, facingMode }), stop() { this.stopped = true; } };
  return { track, getTracks: () => [track], getVideoTracks: () => [track] };
}

test('camera policy requests rear without dimensions and uses resizeMode only when supported', () => {
  assert.deepEqual(videoConstraints({}), { facingMode: { ideal: 'environment' } });
  assert.deepEqual(videoConstraints({ resizeMode: true }), { facingMode: { ideal: 'environment' }, resizeMode: { ideal: 'none' } });
});

test('camera permission precedes enumeration and explicit main rear excludes tele, ultra and front', async () => {
  const first = stream('tele'), main = stream('opaque-main'); let enumerated = false; const calls = [];
  const selected = await acquireCamera({
    getSupportedConstraints: () => ({ resizeMode: true }),
    getUserMedia: async constraints => {
      calls.push(constraints);
      if (calls.length === 1) { assert.equal(enumerated, false); return first; }
      assert.equal(first.track.stopped, true); return main;
    },
    enumerateDevices: async () => { enumerated = true; return [device('front', 'Front primary camera'), device('ultra', 'Back ultra wide camera'), device('tele', 'Back telephoto camera'), device('opaque-main', 'Back main camera')]; },
  });
  assert.equal(selected, main); assert.equal(calls.length, 2);
  assert.equal(calls[1].video.deviceId.exact, 'opaque-main');
  for (const call of calls) { assert.equal(call.audio, false); assert.equal(call.video.resizeMode.ideal, 'none'); }
});

test('known Android camera2 rear-zero label selects its opaque id rather than numeric device id', async () => {
  const first = stream('opaque-tele'), main = stream('opaque-logical'); const calls = [];
  const selected = await acquireCamera({
    getUserMedia: async constraints => { calls.push(constraints); return calls.length === 1 ? first : main; },
    enumerateDevices: async () => [device('0', 'camera2 4, facing back'), device('opaque-logical', 'camera2 0, facing back')],
  });
  assert.equal(selected, main); assert.equal(calls[1].video.deviceId.exact, 'opaque-logical');
});

test('verified reverse Android camera order selects logical rear zero by label in either order', async () => {
  const devices = [device('opaque-one', 'camera2 1, facing front'), device('opaque-four', 'camera2 4, facing back'),
    device('opaque-three', 'camera2 3, facing back'), device('opaque-two', 'camera2 2, facing back'), device('opaque-zero', 'camera2 0, facing back')];
  for (const order of [devices, [...devices].reverse()]) {
    const first = stream('opaque-four'), main = stream('opaque-zero'); const calls = [];
    const selected = await acquireCamera({ getUserMedia: async constraints => { calls.push(constraints); return calls.length === 1 ? first : main; },
      enumerateDevices: async () => order });
    assert.equal(selected, main); assert.equal(calls[1].video.deviceId.exact, 'opaque-zero');
  }
});

test('unrecognized and ambiguous rear labels retain the initial camera without guessing an id', async () => {
  for (const devices of [
    [device('0', 'Back camera'), device('other', 'camera2 10, facing back')],
    [device('one', 'Back main camera'), device('two', 'Back primary camera')],
    [device('ultra', 'Back ultrawide camera'), device('tele', 'Rear tele camera')],
    [device('opaque', '')],
  ]) {
    const first = stream(); let opens = 0;
    assert.equal(await acquireCamera({ getUserMedia: async () => { opens++; return first; }, enumerateDevices: async () => devices }), first);
    assert.equal(opens, 1); assert.equal(first.track.stopped, false);
  }
});

test('already selected recognized camera remains live even when another label has the same rank', async () => {
  const first = stream('chosen'); let opens = 0;
  const selected = await acquireCamera({ getUserMedia: async () => { opens++; return first; },
    enumerateDevices: async () => [device('chosen', 'Rear main camera'), device('other', 'Rear primary camera')] });
  assert.equal(selected, first); assert.equal(opens, 1); assert.equal(first.track.stopped, false);
});

test('a unique rear wide camera is preferred over an explicit telephoto camera', async () => {
  const first = stream('tele'), wide = stream('wide'); let opens = 0;
  const selected = await acquireCamera({ getUserMedia: async () => ++opens === 1 ? first : wide,
    enumerateDevices: async () => [device('tele', 'Rear telephoto'), device('wide', 'Rear wide camera')] });
  assert.equal(selected, wide); assert.equal(first.track.stopped, true);
});

test('enumeration failure keeps the acquired camera and permission denial never enumerates', async () => {
  const first = stream();
  assert.equal(await acquireCamera({ getUserMedia: async () => first, enumerateDevices: async () => { throw new Error('unavailable'); } }), first);
  assert.equal(first.track.stopped, false);
  let enumerations = 0;
  await assert.rejects(acquireCamera({ getUserMedia: async () => { throw new DOMException('Denied', 'NotAllowedError'); },
    enumerateDevices: async () => { enumerations++; return []; } }), { name: 'NotAllowedError' });
  assert.equal(enumerations, 0);
});

test('preferred acquisition failure retries original known camera once without another ranking cycle', async () => {
  const first = stream('old'), restored = stream('old'); const calls = []; let enumerations = 0;
  const selected = await acquireCamera({ getUserMedia: async constraints => {
    calls.push(constraints);
    if (calls.length === 1) return first;
    assert.equal(first.track.stopped, true);
    if (calls.length === 2) throw new DOMException('Gone', 'OverconstrainedError');
    return restored;
  }, enumerateDevices: async () => { enumerations++; return [device('main', 'Rear main camera')]; } });
  assert.equal(selected, restored); assert.equal(calls.length, 3); assert.equal(enumerations, 1);
  assert.equal(calls[2].video.deviceId.exact, 'old');
});

test('preferred stream with contradictory front facing or device identity is stopped before fallback', async () => {
  for (const invalid of [stream('main', 'user'), stream('other'), stream('main', 'environment', 'Front camera')]) {
    const first = stream('old'), restored = stream('old'); let opens = 0;
    const selected = await acquireCamera({ getUserMedia: async () => [first, invalid, restored][opens++],
      enumerateDevices: async () => [device('main', 'Rear main camera')] });
    assert.equal(selected, restored); assert.equal(opens, 3); assert.equal(invalid.track.stopped, true);
  }
});

test('cancellation during initial permission stops the late stream without enumerating', async () => {
  const pending = deferred(), first = stream(); let current = true, enumerations = 0;
  const work = acquireCamera({ getUserMedia: () => pending.promise, isCurrent: () => current,
    enumerateDevices: async () => { enumerations++; return []; } });
  current = false; pending.resolve(first);
  await assert.rejects(work, { name: 'AbortError' }); assert.equal(first.track.stopped, true); assert.equal(enumerations, 0);
});

test('cancellation during enumeration stops the initial stream without selecting another camera', async () => {
  const pending = deferred(), started = deferred(), first = stream(); let current = true, opens = 0;
  const work = acquireCamera({ getUserMedia: async () => { opens++; return first; }, isCurrent: () => current,
    enumerateDevices: () => { started.resolve(); return pending.promise; } });
  await started.promise; current = false; pending.resolve([device('main', 'Rear main camera')]);
  await assert.rejects(work, { name: 'AbortError' }); assert.equal(first.track.stopped, true); assert.equal(opens, 1);
});

test('cancellation during preferred acquisition stops late streams and cannot initiate fallback', async () => {
  for (const reject of [false, true]) {
    const pending = deferred(), started = deferred(), first = stream('old'), main = stream('main'); let current = true, opens = 0;
    const work = acquireCamera({ getUserMedia: () => { opens++; if (opens === 1) return Promise.resolve(first); started.resolve(); return pending.promise; },
      enumerateDevices: async () => [device('main', 'Rear main camera')], isCurrent: () => current });
    await started.promise; current = false;
    if (reject) pending.reject(new Error('Gone')); else pending.resolve(main);
    await assert.rejects(work, { name: 'AbortError' }); assert.equal(first.track.stopped, true); assert.equal(opens, 2);
    if (!reject) assert.equal(main.track.stopped, true);
  }
});

test('cancellation during fallback stops late streams and normalizes late rejection without retry', async () => {
  for (const reject of [false, true]) {
    const pending = deferred(), started = deferred(), first = stream('old'), restored = stream('old'); let current = true, opens = 0;
    const work = acquireCamera({ getUserMedia: async () => {
      opens++;
      if (opens === 1) return first;
      if (opens === 2) throw new DOMException('Unavailable', 'NotFoundError');
      started.resolve(); return pending.promise;
    }, enumerateDevices: async () => [device('main', 'Rear main camera')], isCurrent: () => current });
    await started.promise; current = false;
    if (reject) pending.reject(new Error('Gone')); else pending.resolve(restored);
    await assert.rejects(work, { name: 'AbortError' }); assert.equal(first.track.stopped, true); assert.equal(opens, 3);
    if (!reject) assert.equal(restored.track.stopped, true);
  }
});

test('late permission denials remain typed so the app can suppress automatic permission retries', async () => {
  for (const stage of ['initial', 'preferred', 'fallback']) {
    const pending = deferred(), started = deferred(); let current = true, opens = 0;
    const work = acquireCamera({ getUserMedia: async () => {
      opens++;
      if (stage === 'initial' || stage === 'preferred' && opens === 2 || opens === 3) { started.resolve(); return pending.promise; }
      if (opens === 2) throw new Error('Preferred device unavailable');
      return stream('old');
    }, enumerateDevices: async () => [device('main', 'Rear main camera')], isCurrent: () => current });
    await started.promise; current = false; pending.reject(new DOMException('Denied', 'NotAllowedError'));
    await assert.rejects(work, { name: 'NotAllowedError' });
    assert.equal(opens, { initial: 1, preferred: 2, fallback: 3 }[stage]);
  }
});

test('preferred camera permission denial stops selection without attempting another permission request', async () => {
  const first = stream('old'); let opens = 0;
  await assert.rejects(acquireCamera({ getUserMedia: async () => {
    if (++opens === 1) return first;
    throw new DOMException('Denied', 'SecurityError');
  }, enumerateDevices: async () => [device('main', 'Rear main camera')] }), { name: 'SecurityError' });
  assert.equal(opens, 2); assert.equal(first.track.stopped, true);
});

test('zoom reset preserves capture constraints and replaces only previous zoom requests', async () => {
  const capture = { facingMode: { ideal: 'environment' }, resizeMode: { ideal: 'none' }, zoom: { ideal: 2 },
    advanced: [{ width: 1280, zoom: 2 }, { torch: false }] };
  let applied;
  const first = stream(); Object.assign(first.track, { getSettings: () => ({ zoom: 2 }), getCapabilities: () => ({ zoom: { min: 1, max: 5 } }),
    getConstraints: () => capture, applyConstraints: async constraints => { applied = constraints; } });
  await resetZoom(first);
  assert.deepEqual(applied, { facingMode: capture.facingMode, resizeMode: capture.resizeMode,
    advanced: [{ width: 1280 }, { torch: false }, { zoom: 1 }] });
  assert.equal(capture.advanced[0].zoom, 2);
});

test('unsupported or cancelled zoom resets do not block capture or alter constraints', async () => {
  for (const options of [{ zoom: undefined, current: true }, { zoom: 1, current: true }, { zoom: 2, current: false }]) {
    const first = stream(); let applied = 0;
    Object.assign(first.track, { getSettings: () => ({ zoom: options.zoom }), getCapabilities: () => ({ zoom: { min: 1, max: 5 } }), applyConstraints: async () => { applied++; } });
    await resetZoom(first, () => options.current); assert.equal(applied, 0);
  }
  const first = stream(); Object.assign(first.track, { getSettings: () => ({ zoom: 2 }), getCapabilities: () => ({ zoom: { min: 1, max: 5 } }),
    applyConstraints: async () => { throw new Error('Optional control unavailable'); } });
  await resetZoom(first); assert.equal(first.track.stopped, false);
});

function qualityStream(settings, capabilities = {}, constraints = {}, apply) {
  const media = stream(); let actual = { ...settings }, requested = constraints;
  media.calls = [];
  media.update = values => { actual = { ...actual, ...values }; };
  Object.assign(media.track, { getSettings: () => ({ ...actual }), getCapabilities: () => capabilities,
    getConstraints: () => requested, applyConstraints: async value => {
      media.calls.push(value); if (apply) await apply(value, media); requested = value;
    } });
  return media;
}

test('preview quality upgrades only known low resolution and preserves camera selection constraints', async () => {
  for (const settings of [{ width: 480, height: 640 }, { width: 640, height: 480 }]) {
    const constraints = { deviceId: { exact: 'opaque-main' }, facingMode: { ideal: 'environment' },
      resizeMode: { ideal: 'none' }, advanced: [{ torch: false }] };
    const media = qualityStream(settings, {}, constraints, (_value, source) => source.update({ width: 960, height: 1280 }));
    const actual = await configurePreview(media);
    assert.deepEqual(media.calls, [{ ...constraints, width: { ideal: 1280 }, height: { ideal: 960 } }]);
    assert.equal(media.calls[0].frameRate, undefined);
    assert.equal(actual.width, 960); assert.equal(actual.height, 1280); assert.equal(media.track.stopped, false);
  }
});

test('preview quality leaves HD, one-HD-edge and unknown dimensions unrequested', async () => {
  for (const settings of [{ width: 1280, height: 720 }, { width: 960, height: 1280 }, { width: 3840, height: 2160 },
    { width: 640, height: 1280 }, { width: 960, height: 720 }, { width: 0, height: 640 }, { width: 480 }, {}]) {
    const media = qualityStream(settings);
    assert.deepEqual(await configurePreview(media), settings); assert.equal(media.calls.length, 0);
  }
});

test('preview quality requests continuous focus only when the track exposes support', async () => {
  for (const [focusMode, capability, expected] of [
    ['manual', ['manual', 'continuous'], true], ['continuous', ['continuous'], false],
    ['manual', ['manual'], false], ['manual', undefined, false],
  ]) {
    const media = qualityStream({ width: 1280, height: 960, focusMode }, { focusMode: capability }, {},
      (_value, source) => source.update({ focusMode: 'continuous' }));
    const actual = await configurePreview(media);
    assert.equal(media.calls.length, Number(expected));
    if (expected) {
      assert.deepEqual(media.calls[0], { focusMode: { ideal: 'continuous' } });
      assert.equal(actual.focusMode, 'continuous');
    }
  }
});

test('preview quality reports actual ignored dimensions and focus without claiming improvement', async () => {
  const settings = { width: 480, height: 640, focusMode: 'manual' };
  const media = qualityStream(settings, { focusMode: ['manual', 'continuous'] });
  assert.deepEqual(await configurePreview(media), settings); assert.equal(media.calls.length, 1);
  assert.equal(media.calls[0].focusMode.ideal, 'continuous');
});

test('preview quality restores original constraints when returned aspect changes beyond tolerance', async () => {
  const constraints = { deviceId: { exact: 'main' }, resizeMode: { ideal: 'none' }, advanced: [{ torch: false }] };
  const media = qualityStream({ width: 480, height: 640 }, {}, constraints, (value, source) => {
    source.update(value.width ? { width: 1280, height: 720 } : { width: 480, height: 640 });
  });
  const actual = await configurePreview(media);
  assert.equal(media.calls.length, 2); assert.deepEqual(media.calls[1], constraints);
  assert.equal(actual.width, 480); assert.equal(actual.height, 640);
});

test('preview quality accepts orientation flips and small native aspect rounding', async () => {
  for (const output of [{ width: 1280, height: 960 }, { width: 960, height: 1280 }, { width: 960, height: 1300 }]) {
    const media = qualityStream({ width: 480, height: 640 }, {}, {}, (_value, source) => source.update(output));
    assert.deepEqual(await configurePreview(media), output); assert.equal(media.calls.length, 1);
  }
});

test('preview quality cancellation prevents new controls and stale aspect rollback', async () => {
  const inactive = qualityStream({ width: 480, height: 640, zoom: 2 }, { zoom: { min: 1, max: 4 }, focusMode: ['continuous'] });
  assert.equal(await configurePreview(inactive, () => false), undefined); assert.equal(inactive.calls.length, 0);
  const pending = deferred(), started = deferred(); let current = true;
  const media = qualityStream({ width: 480, height: 640 }, {}, {}, async (_value, source) => {
    started.resolve(); await pending.promise; source.update({ width: 1280, height: 720 });
  });
  const work = configurePreview(media, () => current);
  await started.promise; current = false; pending.resolve();
  assert.equal(await work, undefined); assert.equal(media.calls.length, 1); assert.equal(media.track.stopped, false);
});

test('preview quality preserves zoom reset before optional quality and tolerates control failures', async () => {
  const constraints = { facingMode: { ideal: 'environment' }, resizeMode: { ideal: 'none' } };
  const media = qualityStream({ width: 480, height: 640, zoom: 2 }, { zoom: { min: 1, max: 4 } }, constraints,
    (value, source) => source.update(value.width ? { width: 960, height: 1280 } : { zoom: 1 }));
  await configurePreview(media); assert.equal(media.calls.length, 2);
  assert.deepEqual(media.calls[1].advanced, [{ zoom: 1 }]); assert.equal(media.calls[1].resizeMode.ideal, 'none');
  const failed = qualityStream({ width: 480, height: 640 }, {}, {}, () => { throw new Error('Optional controls unavailable'); });
  assert.deepEqual(await configurePreview(failed), { width: 480, height: 640 }); assert.equal(failed.track.stopped, false);
});
