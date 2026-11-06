/* Opt-in real local API/cloud model demo. Synthetic statements, official photo; no phone/voice claim. */
async (page, {outputDir = 'output/playwright', productImage, secondProductImage} = {}) => {
  if (!productImage) throw new Error('Supply an attributed local productImage path.');
  page.setDefaultTimeout(65000);
  await page.addInitScript(() => localStorage.setItem('secondsight_v2_preferences',JSON.stringify({autoSpeak:false,rate:1,font:'normal'})));
  await page.setViewportSize({width:1440,height:900}); await page.reload();
  await page.locator('#scene-aid').click();
  await page.locator('#photo-files').setInputFiles(productImage);
  const rows=[];
  const texts=[
    '这个怎么样，我想要结实的，旧的接头容易松。',
    '我更在意轻便，预算500元以内。这根型号是PAS，感觉重，但握柄舒服。',
    '换另一根，型号是PGS，我拿着感觉轻。',
    '我现在不方便继续握持，也不愿再试用了，先用现有信息。',
    '比较两根，下一步怎么选？',
    '更正，刚才说反了，第一根轻、第二根重，再比较一下。',
    'PGS能折叠吗，能伸缩吗？',
    '不比较了，先不买。'
  ];
  for (const [index,text] of texts.entries()) {
    if(index===2 && secondProductImage) {
      await page.locator('#desktop-attachment').click();
      await page.getByRole('button',{name:'替换照片 1',exact:true}).click();
      await page.locator('#photo-files').setInputFiles(secondProductImage);
    }
    await page.locator('#question').fill(text);
    const waiting=page.waitForResponse(r=>r.url().endsWith('/task/turn') && r.request().method()==='POST');
    await page.locator('#send').click(); const response=await waiting,data=await response.json();
    if (!response.ok()) throw new Error(JSON.stringify({index,status:response.status(),detail:data.detail}));
    rows.push({text,answer:data.answer,next_steps:data.next_steps,shopping:data.state.shopping,evidence:data.evidence,meta:data.meta});
    const state=data.state.shopping;
    if(index===0 && (!state.active || state.objects[0].identity))throw new Error('Unlabelled photo must start consultation without model identity.');
    if(index>=3 && !state.action_constraints.some(c=>c.action==='hold'))throw new Error('Explicit hold constraint lost.');
    if(index===4 && (!/第二根（[^）]*PGS）更符合/i.test(data.answer) || !data.answer.includes('500') || !data.next_steps[0]?.includes('问卖家')))throw new Error('Choice did not use priorities and current experiences.');
    if(index===5 && !/第一根（[^）]*PAS）更符合/i.test(data.answer))throw new Error('Correction did not update choice.');
    if(index===6 && (!data.answer.includes('可以折叠') || !data.answer.includes('不能确认伸缩') || !data.evidence.length))throw new Error('Known/unknown/source distinction missing.');
    if(index===7 && (state.active || data.next_steps.length))throw new Error('Stop did not end purchasing.');
    if ([0,4,5,6].includes(index)) await page.screenshot({path:`${outputDir}/purchase-demo-${index+1}.png`});
  }
  await page.setViewportSize({width:390,height:844});
  const layout=await page.evaluate(()=>({viewport:innerWidth,scroll:document.documentElement.scrollWidth}));
  if(layout.scroll>layout.viewport+1)throw new Error('Mobile layout overflow.');
  await page.screenshot({path:`${outputDir}/purchase-demo-mobile.png`});
  return {kind:'actual webpage/API/cloud model; official image, simulated user statements, speech off',rows,layout};
}
