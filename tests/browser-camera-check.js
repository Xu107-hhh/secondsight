/* Camera diagnostic with synthetic video only. No physical lens or FOV claim. */
async page => {
  const report = { scope: 'Synthetic Chromium camera diagnostic; physical phone verification pending', checks: [], errors: [] };
  const url = new URL('/camera-check.html', page.url()).href;
  const check = (value, text) => { if (!value) throw new Error(text); };
  async function scenario(name, width, mode, run) {
    const context = await page.context().browser().newContext({ viewport: { width, height: 844 } });
    const target = await context.newPage(), network = []; target.setDefaultTimeout(6000);
    target.on('pageerror', error => report.errors.push(error.message));
    target.on('request', request => { const path = new URL(request.url()).pathname; if (path !== '/camera-check.html' && path !== '/camera.js' && path !== '/favicon.ico') network.push(path); });
    await target.addInitScript(mode => {
      let visibility = 'visible';
      Object.defineProperty(document, 'visibilityState', { get: () => visibility });
      const qa = window.diagnosticQA = { calls: [], enumerations: 0, stopped: 0, clipboardFail: false, mode };
      qa.visibility = value => { visibility = value; document.dispatchEvent(new Event('visibilitychange')); };
      const create = (deviceId = 'SECRET-DEVICE') => {
        const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
        const pen = canvas.getContext('2d'); pen.fillStyle = '#e1d3bd'; pen.fillRect(0, 0, 1280, 720);
        pen.fillStyle = '#3e6258'; pen.fillRect(0, 0, 180, 720); pen.fillRect(1100, 0, 180, 720);
        pen.fillStyle = '#a34e34'; pen.fillRect(570, 260, 140, 200);
        const stream = canvas.captureStream(2);
        for (const track of stream.getTracks()) {
          const stop = track.stop.bind(track); track.stop = () => { qa.stopped++; stop(); };
          let zoom = 2, focusMode = 'manual';
          const reversed = mode === 'fixed-reversed';
          const index = deviceId.endsWith('-0') ? 0 : 4;
          Object.defineProperty(track, 'label', { value: reversed ? `camera2 ${index}, facing back` : 'camera2 4, facing back Serial: SECRET-SERIAL' });
          track.getSettings = () => ({ width: 1280, height: 720, zoom, focusMode, facingMode: 'environment', resizeMode: 'none', deviceId, groupId: 'SECRET-GROUP', serial: 'SECRET-SERIAL' });
          track.getCapabilities = () => ({ zoom: { min: 1, max: 8, step: .1 }, focusMode: ['manual', 'continuous'], deviceId: 'SECRET-DEVICE' });
          track.getConstraints = () => ({ ...qa.calls.at(-1).video, zoom: { ideal: 3 }, advanced: [{ zoom: 4, torch: false }, { frameRate: { ideal: 20 } }] });
          track.applyConstraints = async value => { qa.zoom = value; zoom = 1; if ((typeof value.focusMode === 'string' ? value.focusMode : value.focusMode?.ideal) === 'continuous') focusMode = 'continuous'; };
        }
        return stream;
      };
      navigator.mediaDevices.getSupportedConstraints = () => ({ resizeMode: mode !== 'unsupported' });
      navigator.mediaDevices.enumerateDevices = async () => {
        qa.enumerations++;
        return (mode === 'fixed-reversed' ? [1, 4, 3, 2, 0] : [0, 4]).map(index => ({ kind: 'videoinput', deviceId: 'SECRET-DEVICE-' + index, groupId: 'SECRET-GROUP', label: 'camera2 ' + index + ', facing ' + (index === 1 ? 'front' : 'back') }));
      };
      navigator.mediaDevices.getUserMedia = async constraints => {
        qa.calls.push(constraints);
        if (mode === 'overconstrained' && constraints.video.resizeMode) throw new DOMException('Unavailable', 'OverconstrainedError');
        if (mode === 'denied') throw new DOMException('Denied', 'NotAllowedError');
        if (mode === 'pending') return new Promise(resolve => { qa.resolve = () => resolve(create()); });
        return create(constraints.video.deviceId?.exact || (mode === 'fixed-reversed' ? 'SECRET-DEVICE-4' : 'SECRET-DEVICE'));
      };
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(text) { if (qa.clipboardFail) throw new Error('unavailable'); qa.copied = text; } } });
    }, mode);
    try {
      await target.goto(url); await run(target);
      check(network.length === 0, 'Diagnostic made non-page network requests: ' + network.join(','));
      report.checks.push({ name, passed: true });
    } catch (error) { report.checks.push({ name, passed: false, error: String(error) }); }
    finally { await context.close(); }
  }
  const preview = target => target.waitForFunction(() => document.getElementById('full-video').videoWidth > 0 && JSON.parse(document.getElementById('report-json').value || '{}').crop, null, { timeout: 6000 });
  await scenario('shared-stream-report-copy-mobile', 390, 'allowed', async target => {
    check(await target.evaluate(() => diagnosticQA.calls.length === 0 && diagnosticQA.enumerations === 0), 'No capture or enumeration before gesture');
    await target.locator('#start-camera').click(); await preview(target);
    const data = await target.evaluate(() => JSON.parse(document.getElementById('report-json').value));
    const dimensions = await target.evaluate(() => ({ width: innerWidth, height: visualViewport.height }));
    const scale = Math.max(dimensions.width / 1280, dimensions.height / 720);
    const retained = (dimensions.width / scale) * (dimensions.height / scale) / (1280 * 720);
    check(Math.abs(data.crop.retained_fraction - retained) < .00001, 'Cover crop fraction mismatch');
    check(data.actual.width === 1280 && data.intrinsic.width === 1280 && data.actual.zoom === 1, 'Actual/source metadata missing');
    await target.waitForFunction(() => JSON.parse(document.getElementById('report-json').value).available_camera_labels?.length === 2);
    check(await target.evaluate(() => document.getElementById('full-video').srcObject === document.getElementById('cover-video').srcObject && diagnosticQA.calls.length === 1 && diagnosticQA.calls[0].audio === false), 'Videos must share exactly one camera-only stream');
    check(await target.evaluate(() => getComputedStyle(document.getElementById('full-video')).objectFit === 'contain' && getComputedStyle(document.getElementById('cover-video')).objectFit === 'cover'), 'Comparison display styles incorrect');
    await target.locator('#copy-report').click();
    check(await target.evaluate(() => !/SECRET-|deviceId|groupId|serial|data:|base64/i.test(diagnosticQA.copied)), 'Copied report contains private identifiers');
    check(await target.evaluate(() => { const d = JSON.parse(diagnosticQA.copied); return /camera2 4/.test(d.selected_camera_label) && d.available_camera_labels.some(label => /camera2 0/.test(label)); }), 'Non-unique camera labels needed for lens diagnosis');
    await target.evaluate(() => { diagnosticQA.clipboardFail = true; }); await target.locator('#copy-report').click();
    check(await target.locator('#report-json').evaluate(element => document.activeElement === element && element.selectionStart === 0 && element.selectionEnd === element.value.length), 'Copy fallback must select report');
    await target.locator('#camera-device').selectOption('SECRET-DEVICE-0');
    check(await target.evaluate(() => diagnosticQA.calls.length === 1), 'Device selection must wait for explicit Start');
    await target.locator('#start-camera').click(); await preview(target);
    check(await target.evaluate(() => diagnosticQA.calls[1].video.deviceId.exact === 'SECRET-DEVICE-0'), 'Explicit device selection was ignored');
    await target.locator('#stop-camera').click();
    check(await target.evaluate(() => diagnosticQA.stopped >= 2 && document.getElementById('full-video').srcObject === null && document.getElementById('cover-video').srcObject === null), 'Stop must release both preview references');
    await target.setViewportSize({ width: 320, height: 640 });
    check(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Narrow layout overflows');
  });
  await scenario('native-request-desktop', 1280, 'allowed', async target => {
    await target.locator('#capture-mode').selectOption('native'); await target.locator('#start-camera').click(); await preview(target);
    check(await target.evaluate(() => diagnosticQA.calls.length === 1 && diagnosticQA.calls[0].video.resizeMode.exact === 'none' && diagnosticQA.calls[0].video.facingMode.ideal === 'environment'), 'Native mode constraints differ from request');
    check(await target.evaluate(() => diagnosticQA.zoom.resizeMode?.exact === 'none' && diagnosticQA.zoom.facingMode?.ideal === 'environment' && !('zoom' in diagnosticQA.zoom) && diagnosticQA.zoom.advanced.some(item => item.zoom === 1) && diagnosticQA.zoom.advanced.every(item => item.zoom !== 4) && diagnosticQA.zoom.advanced[0].torch === false), 'Zoom reset must preserve native constraints and unrelated advanced settings');
    await target.evaluate(() => diagnosticQA.visibility('hidden'));
    check(await target.evaluate(() => diagnosticQA.stopped === 1 && document.getElementById('cover-video').srcObject === null), 'Hidden must release camera');
    await target.evaluate(() => diagnosticQA.visibility('visible')); await target.waitForTimeout(80);
    check(await target.evaluate(() => diagnosticQA.calls.length === 1), 'Visible return must stay manual');
  });
  await scenario('native-overconstrained-explicit-fallback', 390, 'overconstrained', async target => {
    await target.locator('#capture-mode').selectOption('native'); await target.locator('#start-camera').click();
    await target.locator('#fallback-camera').waitFor();
    check(await target.evaluate(() => diagnosticQA.calls.length === 1), 'No implicit native fallback');
    await target.locator('#fallback-camera').click(); await preview(target);
    check(await target.evaluate(() => diagnosticQA.calls.length === 2 && !diagnosticQA.calls[1].video.resizeMode && JSON.parse(document.getElementById('report-json').value).requested_mode === 'app'), 'Explicit app fallback must be reported truthfully');
  });
  await scenario('unsupported-native', 390, 'unsupported', async target => {
    check(await target.locator('#native-option').isDisabled(), 'Unsupported resizeMode must be unavailable');
    await target.locator('#start-camera').click(); await preview(target);
    check(await target.evaluate(() => !diagnosticQA.calls[0].video.resizeMode), 'Unsupported resizeMode must never be requested');
  });
  await scenario('permission-denied', 390, 'denied', async target => {
    await target.locator('#start-camera').click(); await target.locator('#status').filter({ hasText: '权限未开启' }).waitFor();
    check(await target.evaluate(() => diagnosticQA.calls.length === 1 && diagnosticQA.enumerations === 0), 'Denied camera must not enumerate or retry');
    check(await target.locator('#fallback-camera').isHidden(), 'Permission errors must not trigger resize fallback');
  });
  await scenario('late-permission-release', 390, 'pending', async target => {
    await target.locator('#start-camera').click(); await target.waitForFunction(() => diagnosticQA.calls.length === 1);
    await target.evaluate(() => { diagnosticQA.visibility('hidden'); diagnosticQA.resolve(); }); await target.waitForTimeout(80);
    check(await target.evaluate(() => diagnosticQA.stopped === 1 && diagnosticQA.enumerations === 0 && document.getElementById('full-video').srcObject === null), 'Late permission must not restore preview or labels');
  });
  await scenario('fixed-main-rear-reversed-labels', 390, 'fixed-reversed', async target => {
    check(await target.locator('#capture-mode option[value="fixed"]').count() === 1, 'Fixed comparison mode is missing');
    check(await target.locator('#capture-mode').inputValue() === 'app', 'Old baseline must remain the default');
    await target.locator('#start-camera').click(); await preview(target);
    check(await target.evaluate(() => diagnosticQA.calls.length === 1 && /camera2 4/.test(JSON.parse(document.getElementById('report-json').value).selected_camera_label)), 'Old browser-default baseline must stay camera4');
    await target.locator('#capture-mode').selectOption('fixed'); await target.locator('#start-camera').click(); await preview(target);
    await target.waitForFunction(() => JSON.parse(document.getElementById('report-json').value).available_camera_labels?.length === 5);
    check(await target.evaluate(() => diagnosticQA.calls.length === 3 && diagnosticQA.calls[2].video.deviceId.exact === 'SECRET-DEVICE-0' && /camera2 0/.test(JSON.parse(document.getElementById('report-json').value).selected_camera_label)), 'Fixed mode must choose labeled logical camera0 despite reversed enumeration');
    check(await target.evaluate(() => { const data = JSON.parse(document.getElementById('report-json').value); return data.actual.focus_mode === 'continuous' && data.supported_focus_modes.includes('continuous') && data.quality_observation.resolution_change === 'unchanged'; }), 'Quality report must show actual focus and avoid claiming an unobserved resolution improvement');
    check(await target.evaluate(() => { const full = document.getElementById('full-video'), cover = document.getElementById('cover-video'); return full.srcObject === cover.srcObject && /camera2 0/.test(full.srcObject.getVideoTracks()[0].label); }), 'Both previews must share the final selected stream');
    await target.locator('#camera-device').selectOption('SECRET-DEVICE-4'); await target.locator('#start-camera').click(); await preview(target);
    check(await target.evaluate(() => diagnosticQA.calls.length === 4 && diagnosticQA.calls[3].video.deviceId.exact === 'SECRET-DEVICE-4' && /camera2 4/.test(JSON.parse(document.getElementById('report-json').value).selected_camera_label)), 'Explicit manual selection must not be silently overridden');
  });
  report.passed = report.errors.length === 0 && report.checks.every(item => item.passed);
  return report;
}
