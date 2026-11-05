/* Explicit live check using a synthetic public Mandarin WAV, never a user's
   recording. Chromium needs --use-file-for-fake-audio-capture=<public.wav>. */
async (page) => {
  const requests = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (['/asr', '/task/turn', '/tts'].includes(path) && response.request().method() === 'POST')
      requests.push({ path, status: response.status() });
  });
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false }));
    window.voicePlaybackStarted = false;
    const NativeAudio = window.Audio;
    window.Audio = class extends NativeAudio {
      constructor(...args) { super(...args); this.addEventListener('playing', () => { window.voicePlaybackStarted = true; }); }
    };
  });
  await page.setViewportSize({ width: 390, height: 844 }); await page.reload();
  await page.locator('#scene-travel').click(); await page.locator('#type-question').click();
  await page.locator('#composer-mic').click();
  await page.waitForFunction(() => document.getElementById('composer-mic').getAttribute('aria-pressed') === 'true');
  // A fixed five-second synthetic sample, not a wait for the provider.
  await page.waitForTimeout(5100);
  const started = Date.now();
  await page.locator('#composer-mic').click();
  await page.waitForFunction(() => /火车|出行/.test(document.getElementById('question').value), null, { timeout: 45000 });
  const transcriptionMs = Date.now() - started;
  if (await page.locator('#asr-recovery').isVisible()) throw new Error('Recognition entered retry state');
  await page.locator('#send').click();
  await page.waitForFunction(() => document.getElementById('answer-panel').getAttribute('aria-busy') === 'false'
    && document.getElementById('answer').textContent.trim().length > 0, null, { timeout: 60000 });
  await page.locator('#relisten').click();
  await page.waitForFunction(() => window.voicePlaybackStarted, null, { timeout: 45000 });
  await page.locator('#stop-speech').click();
  if (errors.length) throw new Error(errors.join('; '));
  for (const path of ['/asr', '/task/turn', '/tts']) {
    if (!requests.some(item => item.path === path && item.status === 200)) throw new Error(path + ': no successful live response');
  }
  return { viewport: '390x844', input: 'synthetic public Mandarin WAV', transcriptionMs, transcriptMatched: true,
    editableReview: true, answerReceived: true, audioPlaybackStarted: true, requests, errors,
    notTested: ['Physical iPhone', 'Physical microphone/speaker', 'VoiceOver'] };
}
