/* Opt-in real model/API flow, four calls. No microphone/phone/accessibility claim. */
async page => {
  page.setDefaultTimeout(65000);
  await page.unrouteAll({behavior:'wait'});
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences',JSON.stringify({autoSpeak:false,rate:1,font:'normal'})));
  await page.setViewportSize({width:1440,height:900}); await page.reload();
  await page.locator('#scene-aid').click();
  const rows=[];
  for(const text of ['我想买一根结实的盲杖，旧的接头容易松。','我不方便握持，先用资料判断。','我提供的型号是Ambutech PAS，它能折叠吗，重量是多少？','看看杯子是什么颜色']) {
    await page.locator('#question').fill(text);
    const waiting=page.waitForResponse(r=>r.url().endsWith('/task/turn') && r.request().method()==='POST');
    await page.locator('#send').click(); const response=await waiting,data=await response.json();
    if(!response.ok())throw new Error(JSON.stringify({text,status:response.status(),detail:data.detail}));
    rows.push({text,answer:data.answer,shopping:data.state.shopping,evidence:data.evidence,meta:data.meta});
    if(rows.length===2 && !data.state.shopping.action_constraints.some(c=>c.action==='hold'))throw new Error('hold limitation missing');
    if(rows.length===3 && (!data.answer.includes('可以折叠') || !data.answer.includes('重量') || !data.answer.includes('不能确认')))throw new Error('multi-attribute answer incomplete');
    if(rows.length===4 && data.state.shopping.active)throw new Error('ordinary visual request retained shopping route');
  }
  await page.screenshot({path:'output/playwright/shopping-live-desktop.png'});
  return {kind:'real local API/cloud model; typed inputs; speech disabled',rows};
}
