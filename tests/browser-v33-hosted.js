/* Opt-in shared-entry acceptance: actual hosted UI, one model call and deterministic preparation topics.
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
  const openSaved=async()=>{
    if(await byId('more').isVisible()){await byId('more').click();await byId('open-saved').click();}
    else await byId('desktop-open-saved').click();
  };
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
  await byId('scene-travel').click();
  if(await app.locator('#journey-tools, #journey-draft, #travel-check-time').count())throw new Error('Retired itinerary controls returned');
  await byId('travel-browse').click();await byId('travel-mode-air').click();await byId('travel-carrier-MU').click();
  const first=await request('east-guide-dog-knowledge',()=>byId('travel-topic-guide_dog').click());
  if(!first.evidence.some(e=>e.source_id==='air-ceair-domestic-guide-dog'))throw new Error('Missing East source');
  await byId('travel-back').click();await byId('travel-carrier-CA').click();
  const changed=await request('airchina-guide-dog-knowledge',()=>byId('travel-topic-guide_dog').click());
  if(changed.meta.llm_calls!==0||!changed.answer.includes('48小时')||changed.state.journey.legs.length)throw new Error('General guidance became itinerary/model request');
  if(changed.evidence.some(e=>e.source_id.startsWith('air-ceair')))throw new Error('Stale carrier evidence');
  await byId('result-options').locator('summary').click();await byId('save-result').click();
  await ready();await openSaved();await byId('saved-list').getByText('查看结果',{exact:true}).last().click();
  if(!(await byId('saved-detail-body').innerText()).includes('48小时'))throw new Error('Saved result missing after reload');
  await page.screenshot({path:'output/playwright/rc6-hosted-saved-mobile.png'});
  await byId('close-saved').click();await byId('scene-travel').click();
  await byId('travel-browse').click();await byId('travel-mode-metro').click();
  const metro=await request('metro-preparation',()=>byId('travel-topic-visual_assistance').click());
  if(metro.travel_info.mode!=='metro'||metro.meta.llm_calls!==0||metro.travel_draft)throw new Error('Metro preparation route mismatch');
  await page.screenshot({path:'output/playwright/v33-hosted-preparation-mobile.png'});
  return {release,records,savedAfterReload:true,scope:'Hosted HTTPS UI, one real aid-model call and registered transport knowledge; not actual Android, microphone, TalkBack or reservation.'};
}
