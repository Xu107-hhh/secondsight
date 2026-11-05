/* Actual mobile DOM, mocked failure/retry, enlarged text and keyboard focus. */
async page => {
  await page.unrouteAll({behavior:'wait'});
  await page.setViewportSize({width:390,height:844});
  await page.route('**/task/health',r=>r.fulfill({json:{ok:true,local_ocr:false}}));
  let fail=true;
  await page.route('**/task/turn',r=>{
    if(fail){fail=false;return r.fulfill({status:503,json:{detail:'test unavailable'}});}
    return r.fulfill({json:{state:{id:'test',revision:1,status:'active',domain:'general'},answer:'这是新的回答。'.repeat(12),speech:'这是新的回答。',evidence:[],missing:[],changes:[],warnings:[],next_steps:[]}});
  });
  const check=(ok,msg)=>{if(!ok)throw new Error(msg);};
  const hit=async id=>page.locator('#'+id).evaluate(e=>{const r=e.getBoundingClientRect();const n=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return n===e||e.contains(n);});
  await page.reload();await page.locator('#type-question').click();await page.locator('#question').fill('请描述眼前');await page.locator('#send').click();
  await page.locator('#error-panel').waitFor();
  await page.screenshot({path:'output/playwright/rc6-first-error.png'});
  const error=await page.locator('#error-panel').boundingBox();
  check(error.y>60,'first failure is hidden under navigation');check(await hit('retry'),'retry must be uncovered');
  await page.locator('#retry').click();await page.locator('#answer').waitFor();
  if(await page.locator('#close-editor').isVisible())await page.locator('#close-editor').click();
  await page.evaluate(()=>{document.body.classList.add('large-text');document.documentElement.style.setProperty('--font-scale','2');});
  await page.screenshot({path:'output/playwright/rc6-look-large.png',fullPage:true});
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'large text horizontal overflow');
  for(const id of ['answer-expand','relisten','quick-describe','type-question']){await page.locator('#'+id).scrollIntoViewIfNeeded();check(await hit(id),id+' enlarged must be operable');}
  await page.locator('#answer-expand').click();await page.locator('#answer-dialog-close').click();
  check(await page.locator('#answer-expand').evaluate(e=>e===document.activeElement),'full answer focus returns');
  return {firstFailure:{error,retryUncovered:true},largeText:{scale:2,horizontalOverflow:false,controlsUncovered:true,focusReturns:true}};
}
