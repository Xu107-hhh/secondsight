/* Small real-service sample: elapsed to actual browser playback-start, not acoustics. */
async page => {
  await page.unrouteAll({behavior:'wait'});
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences',JSON.stringify({autoSpeak:true,font:'normal',rate:1}));
    const probe=window.visualProbe={audio:[]};const NativeAudio=window.Audio;
    window.Audio=function(...args){const a=new NativeAudio(...args);a.addEventListener('playing',()=>probe.audio.push(performance.now()));return a;};
    if(window.speechSynthesis){const speak=speechSynthesis.speak.bind(speechSynthesis);speechSynthesis.speak=u=>{u.addEventListener('start',()=>probe.audio.push(performance.now()));speak(u);};}
    navigator.mediaDevices.getUserMedia=async()=>{
      const c=document.createElement('canvas');c.width=720;c.height=1280;const x=c.getContext('2d');x.fillStyle='#eee8d1';x.fillRect(0,0,720,1280);x.fillStyle='#111';x.font='45px sans-serif';x.fillText('面包',80,300);x.fillText('保质期：12个月',80,400);x.fillText('生产日期：2026年10月1日',80,500);return c.captureStream(2);
    };
  });
  await page.setViewportSize({width:390,height:844});await page.reload();
  await page.locator('#open-camera').click();await page.waitForFunction(()=>document.querySelector('#camera-video').videoWidth>0);
  const cases=[];
  for(const kind of ['describe','read']){
    const start=await page.evaluate(()=>({at:performance.now(),audio:window.visualProbe.audio.length}));
    const pending=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/task/visual');
    await page.locator('#quick-'+kind).click();const response=await pending;const body=await response.json();
    const responseAt=await page.evaluate(()=>performance.now());
    await page.waitForFunction(n=>window.visualProbe.audio.length>n,start.audio,{timeout:25000});
    const audioAt=await page.evaluate(n=>window.visualProbe.audio[n],start.audio);
    cases.push({kind,http:response.status(),text:body.text,response_ms:Math.round(responseAt-start.at),playback_start_ms:Math.round(audioAt-start.at)});
    await page.locator('#stop-speech').click();
  }
  return {scope:'Two synthetic clear-label samples, actual local server/cloud; browser playback callback, not acoustic or phone timing',cases};
}
