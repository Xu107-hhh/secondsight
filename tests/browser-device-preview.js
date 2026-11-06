/* Same application in both sizes; viewport/touch simulation is not a real-phone trial. */
async (page, { outputDir } = {}) => {
  const entry = new URL('/preview.html', page.url()).href;
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto(entry);
  const app = page.frameLocator('#app');
  await app.locator('#scene-look').waitFor();
  if (await app.locator('body').getAttribute('data-scene') !== 'look') throw new Error('Preview forced another scene');
  await app.locator('#scene-travel').click();
  await app.locator('#travel-ask-question').waitFor();
  if (await app.locator('#journey-tools, #travel-apply-window').count()) throw new Error('Retired controls in preview');
  if (!await app.locator('body').evaluate(() => matchMedia('(max-width:780px)').matches)) throw new Error('Phone frame did not activate mobile layout');
  if (outputDir) await page.screenshot({ path: `${outputDir}/preview-phone.png`, fullPage: true });
  await page.getByRole('button', { name: '网页端', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('app').contentWindow.innerWidth === 1280);
  if (await app.locator('body').evaluate(() => matchMedia('(max-width:780px)').matches)) throw new Error('Desktop frame kept mobile layout');
  if (outputDir) await page.screenshot({ path: `${outputDir}/preview-desktop.png`, fullPage: true });
  await page.getByRole('button', { name: '手机端', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('app').contentWindow.innerWidth === 390);
  await app.locator('#travel-browse').click();
  await app.locator('#travel-mode-bus').click();
  await app.locator('#travel-topic-visual_assistance').waitFor();
  const mobile = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  try {
    const phone = await mobile.newPage();
    phone.on('pageerror', error => errors.push(error.message));
    await phone.goto(new URL('/', entry).href); await phone.locator('#scene-travel').tap();
    await phone.locator('#travel-browse').tap(); await phone.locator('#travel-mode-metro').tap();
    await phone.locator('#travel-topic-visual_assistance').waitFor();
    await phone.locator('#travel-back').tap();
    if (!await phone.evaluate(() => matchMedia('(pointer: coarse)').matches)) throw new Error('Touch mode not active');
    if (!await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)) throw new Error('Mobile horizontal overflow');
    if (outputDir) await phone.screenshot({ path: `${outputDir}/phone-touch.png` });
  } finally { await mobile.close(); }
  if (errors.length) throw new Error(errors.join('; '));
  return { phoneFrame: '390x844', desktopFrame: '1280x800', switchingPreservesApp: true, touchEmulation: true, errors,
    limitation: 'Chromium viewport and touch emulation, not physical Android/iPhone or VoiceOver/TalkBack validation.' };
}
