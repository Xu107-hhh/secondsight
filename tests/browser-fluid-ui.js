/* Real DOM with synthetic camera, mocked service/realtime. Does not verify phone hardware. */
async page => {
  const report={scope:'Chromium layout, synthetic camera and mocked replies',checks:[],errors:[]};
  page.on('pageerror',e=>report.errors.push(e.message));
  await page.addInitScript(()=>{
    localStorage.setItem('secondsight_v2_preferences',JSON.stringify({autoSpeak:false,font:'normal',rate:1}));
    window.confirm=()=>true;
    navigator.mediaDevices.getUserMedia=async()=>{
      const c=document.createElement('canvas');c.width=720;c.height=1280;const x=c.getContext('2d');x.fillStyle='#a3aea5';x.fillRect(0,0,720,1280);x.fillStyle='#e6dcc2';x.fillRect(80,220,560,730);x.fillStyle='#29251e';x.font='36px sans-serif';x.fillText('面包',130,360);x.fillText('保质期12个月',130,460);return c.captureStream(2);
    };
    let module;
    Object.defineProperty(window,'SecondSightRealtime',{configurable:true,get:()=>module,set(value){
      module=value;value.createRealtime=options=>{
        window.qaRealtime=options;
        const rt={active:false,state:'idle',async start(){rt.active=true;rt.state='listening';options.onState('listening','我在听');},stop(){if(!rt.active)return;rt.active=false;rt.state='idle';options.onState('idle');},interrupt(){options.onState('listening','我在听');},resumeAudio(){}};
        return rt;
      };
    }});
  });
  let lastInput,fail=false;
  await page.route('**/task/health',r=>r.fulfill({json:{ok:true,local_ocr:false}}));
  await page.route('**/task/turn',r=>{
    lastInput=r.request().postDataJSON();
    if(fail){fail=false;return r.fulfill({status:503,json:{detail:'test unavailable'}});}
    return r.fulfill({json:{state:{id:'test',revision:1,status:'active',domain:'general'},answer:'这是一袋面包，日期标注在包装侧面。',speech:'这是一袋面包。',evidence:[],missing:[],next_steps:[],changes:[],warnings:[]}});
  });
  const long='包装阅读原文：保质期12个月，生产日期2026年10月1日。\n'.repeat(30);
  await page.route('**/task/visual',r=>r.fulfill({json:{has_content:true,text:r.request().postDataJSON().kind==='label'?'保质期12个月。':long}}));
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const visible=id=>page.locator('#'+id).isVisible();
  const log=page.locator('#desktop-chat');
  for(const [width,height] of [[390,844],[320,568],[430,932]]){
    await page.setViewportSize({width,height});await page.reload();await page.locator('#open-camera').click();await page.waitForFunction(()=>document.querySelector('#camera-video').videoWidth>0);
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='');
    await page.locator('#quick-read').click();await log.locator('.chat-answer-text').filter({hasText:'包装阅读原文'}).waitFor();
    check(await visible('desktop-chat'),'conversation visible');
    check(!await visible('stop') && !await visible('stop-speech'), 'floating stop buttons are gone');
    const bubble = await log.locator('.chat-answer').first().evaluate(e => getComputedStyle(e).backgroundColor);
    check(/0\.7/.test(bubble), 'bubble background is translucent');
    check(await log.locator('.chat-answer-text').first().textContent()===long,'full reading text not truncated');
    for(const id of ['quick-result','answer','quick-expand','relisten','realtime-replay','quick-replay'])check(!await visible(id),id+' must not duplicate the log');
    check(await log.locator('.chat-actions').isHidden(),'no repeated actions per message');
    const metrics=await log.evaluate(e=>({height:e.clientHeight,scroll:e.scrollHeight,font:getComputedStyle(e.querySelector('.chat-message-text')).fontSize,clamp:getComputedStyle(e.querySelector('.chat-answer-text')).webkitLineClamp}));
    check(metrics.height<=height*.46,'conversation is bounded over camera');check(metrics.scroll>metrics.height,'long text scrolls in conversation');check(metrics.font==='16px','normal body text is 16px');
    await page.screenshot({path:`output/playwright/rc8-chat-read-${width}.png`});
    await page.locator('#type-question').click();await page.locator('#question').fill('这是什么');await page.locator('#send').click();await log.getByText('这是一袋面包，日期标注在包装侧面。',{exact:true}).waitFor();
    await page.locator('#realtime-toggle').click();await page.locator('#realtime-confirm').click();
    check(await visible('mic'), 'primary interruption control remains visible during realtime');
    check((await page.locator('body').ariaSnapshot()).includes('我在听'),'connection status remains available to screen readers');
    for(let i=0;i<4;i++)await page.evaluate(i=>{const r=window.qaRealtime;r.onSpeechStart({itemId:'t'+i});r.onTranscript('user','第'+i+'个问题',true,{itemId:'t'+i});r.onTranscript('assistant','第'+i+'次回答，看到一袋面包。',true);},i);
    check(await log.locator('.chat-turn').count()===6,'all modes append to same conversation');
    await log.evaluate(e=>{e.scrollTop=0;});
    await page.evaluate(()=>{const r=window.qaRealtime;r.onSpeechStart({itemId:'last'});r.onTranscript('user','继续聊聊',true,{itemId:'last'});r.onTranscript('assistant','新的实时字幕',false);r.onTranscript('assistant','新的实时字幕，完整回答。',true);});
    check(await log.evaluate(e=>e.scrollTop)<10,'reading older history must not jump to newest');
    await page.locator('#realtime-toggle').click();
    await page.locator('#photo-files').setInputFiles('docs/validation-pack/assets/m03.png');await page.locator('#status').filter({hasText:'照片已添加'}).waitFor();
    check(await log.getByText('已切换新图片',{exact:true}).count()===1,'image history boundary');
    await page.locator('#type-question').click();await page.locator('#question').fill('新图片是什么');await page.locator('#send').click();await log.locator('.chat-turn').last().getByText('这是一袋面包，日期标注在包装侧面。',{exact:true}).waitFor();
    check(lastInput.state===null&&lastInput.images.length===1,'new picture evidence is isolated');
    fail=true;await page.locator('#type-question').click();await page.locator('#question').fill('重试问题');await page.locator('#send').click();
    await log.locator('.chat-retry').filter({visible:true}).waitFor();await log.locator('.chat-retry').filter({visible:true}).click();await log.locator('.chat-turn').last().getByText('这是一袋面包，日期标注在包装侧面。',{exact:true}).waitFor();
    await page.locator('#more').click();check(await page.locator('#more-replay').isEnabled(),'global replay in More');await page.locator('#close-more').click();
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow');
    report.checks.push({width,height,metrics,fullText:true,sharedModes:true,readerPosition:true,newImageIsolation:true,retry:true});
  }
  await page.evaluate(()=>{document.body.classList.add('large-text');document.documentElement.style.setProperty('--font-scale','2');});
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'200% horizontal overflow');
  for(const id of ['desktop-chat','quick-read','type-question']){await page.locator('#'+id).scrollIntoViewIfNeeded();check(await page.locator('#'+id).isVisible(),id+' visible at 200%');}
  await page.screenshot({path:'output/playwright/rc8-chat-large.png',fullPage:true});
  check(report.errors.length===0,report.errors.join(';'));return report;
}
