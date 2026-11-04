/* Opt-in: uses the configured local server and makes TWO real model calls.
   Run manually via Playwright CLI; not part of the offline test suite. */
async (page) => {
  page.setDefaultTimeout(65000);
  await page.unrouteAll({ behavior: 'wait' });
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 })));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  const rounds = [];
  await page.locator('#example-look-find').click();
  await page.waitForFunction(() => !document.querySelector('#send').disabled && document.querySelectorAll('#photos .photo-item').length === 1);
  for (const followUp of [null, '请再用一句话告诉我遥控器在哪里，不需要操作建议。']) {
    if (followUp) await page.locator('#question').fill(followUp);
    const question = await page.locator('#question').inputValue(), started = Date.now();
    const responsePromise = page.waitForResponse(response => response.url().endsWith('/task/turn') && response.request().method() === 'POST');
    await page.locator('#send').click();
    const response = await responsePromise, data = await response.json();
    rounds.push({ question, status: response.status(), elapsed_ms: Date.now() - started, answer: data.answer, next_steps: data.next_steps, error: response.ok() ? undefined : data.detail });
    if (!response.ok()) throw new Error(JSON.stringify(rounds));
    await page.locator('#desktop-chat .chat-turn').nth(rounds.length - 1).locator('.chat-answer .chat-message-text').waitFor();
    if (!(data.next_steps || []).length && await page.locator('#desktop-query-next').isVisible()) throw new Error('Empty next steps exposed a meaningless action');
  }
  const errors = await page.locator('#desktop-chat .chat-error-label').count();
  if (errors) throw new Error('Live user flow has failed messages');
  await page.screenshot({ path: 'output/playwright/desktop-live-fixed-20261105.png' });
  return { rounds, visible_turns: await page.locator('#desktop-chat .chat-turn').count(), errors,
    scope: 'Two live cloud-model requests via the local webpage; auto-speech disabled. No microphone, TalkBack or broad model accuracy claim.' };
}
