/* Actual shared HTTPS entry: one photo question + rail condition update. */
async page => {
  const records = [], errors = [];
  page.on('pageerror', error => { if (!error.stack?.includes('g.alicdn.com')) errors.push(error.message); });
  // Native confirm focus is covered separately; this fixture follows the accept path.
  await page.addInitScript(() => {
    window.confirm = () => true;
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({autoSpeak:false,font:'normal',rate:1}));
  });
  await page.reload();
  await page.frameLocator('iframe[src*=".ms.show"]').first().locator('#realtime-toggle').waitFor({timeout:45000});
  const app = page.frames().find(frame => new URL(frame.url()).hostname.endsWith('.ms.show'));
  await app.waitForFunction(() => document.querySelector('#mic-label')?.textContent === '按住说话');
  const release = await app.evaluate(async () => (await fetch('/release.json')).json());
  async function ask(question) {
    if (!await app.locator('#question').isVisible()) await app.locator('#type-question').click();
    await app.locator('#question').fill(question);
    const responsePending = page.waitForResponse(r => new URL(r.url()).pathname === '/task/turn' && r.request().method()==='POST');
    const start = Date.now(); await app.locator('#send').click();
    const response = await responsePending, data = await response.json();
    if (response.ok()) await app.locator('#answer-text').filter({hasText:data.answer}).waitFor();
    records.push({question,status:response.status(),ms:Date.now()-start,answer:data.answer || data.detail,
      evidence:data.evidence,meta:data.meta});
  }
  await app.locator('#scene-aid').click();
  await app.locator('#photo-files').setInputFiles('docs/validation-pack/assets/m02.webp');
  await app.locator('#status').filter({hasText:/照片已添加|已添加.*照片/}).waitFor();
  await ask('这台 Snow 12 买来就能朗读吗？');
  await app.locator('#scene-travel').click();
  await ask('我有高铁票，还有24小时发车，怎么申请进站引导？');
  await ask('改为只剩4小时，现在怎么申请？');
  return {release,records,errors,environment:'Hosted HTTPS in synthetic mobile Chromium; not a phone acceptance test'};
}
