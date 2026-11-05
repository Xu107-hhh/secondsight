/* Opt-in shared-entry acceptance: actual hosted UI, two model calls, synthetic itinerary.
   Add qa_source=<expected 40-character source commit> to the shared-entry URL. */
async (page) => {
  const expectedSource=new URL(page.url()).searchParams.get('qa_source');
  if(!/^[a-f0-9]{40}$/.test(expectedSource||''))throw new Error('Set qa_source to the expected deployed source commit');
  page.setDefaultTimeout(65000);
  await page.unrouteAll({ behavior: 'wait' });
  await page.addInitScript(() => {
    window.confirm = () => true;
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({autoSpeak:false,font:'normal',rate:1}));
  });
  await page.setViewportSize({width:390,height:844});
  let app;
  const ready = async () => {
    await page.reload();
    await page.frameLocator('iframe[src*=".ms.show"]').first().locator('#scene-travel').waitFor();
    app=page.frames().find(frame=>new URL(frame.url()).hostname.endsWith('.ms.show'));
    await app.waitForFunction(()=>document.querySelector('#health-status')?.textContent==='服务连接正常。');
  };
  await ready();
  const release=await app.evaluate(async()=>(await fetch('/release.json')).json());
  if(release.source_commit!==expectedSource)throw new Error('Unexpected hosted source');
  const records=[], byId=id=>app.locator('#'+id);
  const request = async (label, click) => {
    const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/task/turn' && r.request().method()==='POST');
    const started=Date.now(); await click(); const response=await pending, data=await response.json();
    records.push({label,status:response.status(),ms:Date.now()-started,result:Object.fromEntries(Object.entries(data).filter(([k])=>k!=='state'))});
    if(!response.ok())throw new Error(label+': '+response.status()+' '+data.detail);
    return data;
  };
  await byId('scene-aid').click();
  await byId('photo-files').setInputFiles('docs/validation-pack/assets/m02.webp');
  await app.waitForFunction(()=>document.querySelectorAll('#photos .photo-item').length===1);
  if(await byId('type-question').isVisible())await byId('type-question').click();
  await byId('question').fill('这台Snow 12买来就能朗读中文书吗？');
  const aid=await request('aid-real-model',()=>byId('send').click());
  if(!aid.evidence.some(e=>e.source_id==='aid-zoomax-snow12-ocr-version'))throw new Error('Missing aid version evidence');
  await byId('scene-travel').click(); await byId('travel-manual').click();
  const time=hours=>new Date(Date.now()+(hours+8)*3600000).toISOString().slice(0,16);
  await byId('journey-1-mode').selectOption('rail');await byId('journey-1-operator').selectOption('CR');
  await byId('journey-1-scope').selectOption('mainland_domestic');await byId('journey-1-visual_assistance').check();
  await byId('journey-1-departure_at').fill(time(24));await byId('journey-add-leg').click();
  await byId('journey-2-mode').selectOption('air');await byId('journey-2-operator').selectOption('MU');
  await byId('journey-2-marketing_carrier').selectOption('MU');await byId('journey-2-scope').selectOption('mainland_domestic');
  await byId('journey-2-guide_dog').check();await byId('journey-2-departure_at').fill(time(30));
  const first=await request('two-leg-confirm',()=>byId('journey-confirm').click());
  await byId('journey-draft').waitFor({state:'hidden'});await byId('travel-manual').click();
  await byId('journey-2-operator').selectOption('CA');await byId('journey-2-marketing_carrier').selectOption('CA');
  const changed=await request('change-carrier',()=>byId('journey-confirm').click());
  const rail=changed.journey_view.legs[0],air=changed.journey_view.legs[1];
  if(rail.departure_at!==first.journey_view.legs[0].departure_at || !air.result.answer.includes('48小时') || !air.result.answer.includes('已过'))throw new Error('Partial update/window mismatch');
  if(air.result.evidence.some(e=>e.source_id.startsWith('air-ceair')))throw new Error('Stale carrier evidence');
  await byId('journey-draft').waitFor({state:'hidden'});await byId('result-options').locator('summary').click();await byId('save-result').click();
  await ready();await byId('more').click();await byId('open-saved').click();await byId('saved-list').getByText('查看结果',{exact:true}).last().click();
  if(!(await byId('saved-detail-body').innerText()).includes('48小时'))throw new Error('Saved result missing after reload');
  await page.screenshot({path:'output/playwright/rc6-hosted-saved-mobile.png'});
  await byId('close-saved').click();await byId('scene-travel').click();
  if(await byId('type-question').isVisible())await byId('type-question').click();
  await byId('question').fill('我要搭乘中国大陆国内航班，国航实际承运，航班号CA1801，30小时后起飞，我需要带导盲犬。');
  const natural=await request('natural-draft-real-model',()=>byId('send').click());
  if(!natural.travel_draft || natural.state.journey.legs.length)throw new Error('Draft changed confirmed itinerary');
  await byId('journey-confirm').waitFor();
  await page.screenshot({path:'output/playwright/rc6-hosted-draft-mobile.png'});
  return {release,records,savedAfterReload:true,scope:'Hosted HTTPS UI, real model and manual synthetic itinerary; not actual Android, microphone, TalkBack or reservation.'};
}
