async (page) => {
  await page.goto('http://127.0.0.1:7862/');
  await page.waitForFunction(() => !document.getElementById('health-status').textContent.includes('正在'));
  await page.setViewportSize({width: 1440, height: 1000});
  await page.screenshot({path: 'outputs/v2-desktop.png', fullPage: true});
  await page.setViewportSize({width: 390, height: 844});
  await page.screenshot({path: 'outputs/v2-mobile.png', fullPage: true});
  const mobile = await page.evaluate(() => ({viewport: window.innerWidth, document: document.documentElement.scrollWidth}));
  if (mobile.document > mobile.viewport) throw new Error('Mobile overflow');
  return {mobile, screenshots: ['outputs/v2-desktop.png', 'outputs/v2-mobile.png'],
    status: await page.locator('#status').innerText()};
}
