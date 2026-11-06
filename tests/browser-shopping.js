/* Controlled API responses: UI continuity/retry only, not live model accuracy. */
async page => {
  const errors = [], requests = [];
  const check = (value, message) => { if (!value) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences', JSON.stringify({autoSpeak:false,rate:1,font:'normal'})));
  await page.route('**/task/health', route => route.fulfill({json:{ok:true,local_ocr:false}}));
  let round = 0, failOnce = true;
  await page.route('**/task/turn', async route => {
    const input = route.request().postDataJSON(); requests.push(input);
    if (round === 1 && failOnce) { failOnce = false; await route.fulfill({status:503,json:{detail:'Controlled failure'}}); return; }
    check(round === 0 ? input.state === null : input.state.revision === round, 'task identity lost');
    if (round >= 2) check(input.state.shopping.action_constraints[0].action === 'hold', 'constraint not carried');
    round++;
    const shopping = { active:true, current_object_id:round < 3 ? 'A':'B',
      needs:[{key:'goal',value:'结实'}], action_constraints:round >= 2 ? [{action:'hold',reason:'unable'}] : [], objects:[] };
    const answer = ['你更在意接头松动，还是其他使用问题？','握持体验这一步跳过，我们继续核对资料。','另一根的型号尚未确认，不能套用前一根的功能。'][round-1];
    await route.fulfill({json:{state:{id:'controlled-task',revision:round,domain:'aid',category:'cane',status:'active',goal:'视障辅具选购',facts:[],shopping},
      answer,speech:answer,evidence:[],missing:[],next_steps:[],changes:[],warnings:[],comparisons:[],journey_view:{legs:[]}}});
  });
  await page.setViewportSize({width:1440,height:900}); await page.reload();
  await page.locator('#scene-aid').click();
  const send = async text => { await page.locator('#question').fill(text); await page.locator('#send').click(); };
  await send('想买结实的盲杖');
  await page.locator('#desktop-chat .chat-answer .chat-message-text').first().waitFor();
  await send('我不能握持');
  await page.locator('#desktop-chat .chat-retry').last().waitFor();
  await page.locator('#desktop-chat .chat-retry').last().click();
  await page.locator('#desktop-chat .chat-answer .chat-message-text').nth(1).waitFor();
  check(JSON.stringify(requests[1]) === JSON.stringify(requests[2]), 'retry payload changed');
  await send('换另一根，能伸缩吗');
  await page.locator('#desktop-chat .chat-answer .chat-message-text').nth(2).waitFor();
  check((await page.locator('#desktop-chat').innerText()).includes('另一根'), 'answer missing from flow');
  await page.screenshot({path:'output/playwright/shopping-desktop.png'});
  await page.locator('#desktop-new-task').click();
  check(await page.locator('#desktop-chat .chat-turn').count() === 0, 'new task retained old messages');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'output/playwright/shopping-mobile-layout.png'});
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile overflow');
  check(errors.length === 0, errors.join('\n'));
  return {kind:'controlled browser integration',rounds:round,requests:requests.length,retryIdentical:true,newTaskCleared:true,errors};
}
