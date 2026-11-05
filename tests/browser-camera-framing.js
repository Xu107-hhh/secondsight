/* Synthetic corner markers prove that both camera actions preserve the full frame. */
async page => {
  page.setDefaultTimeout(12000);
  const base = new URL(page.url()).origin;
  const requests = [], measurements = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false }));
    navigator.mediaDevices.getUserMedia = async () => {
      const args = new URL(location.href).searchParams;
      const canvas = document.createElement('canvas');
      canvas.width = Number(args.get('frame_w') || 640); canvas.height = Number(args.get('frame_h') || 480);
      const context = canvas.getContext('2d'), size = Math.min(canvas.width, canvas.height) * .12;
      const draw = () => {
        context.fillStyle = '#eeeeee'; context.fillRect(0, 0, canvas.width, canvas.height);
        for (const [color, x, y] of [['#ff0000', 0, 0], ['#00ff00', canvas.width - size, 0], ['#0000ff', 0, canvas.height - size], ['#ffff00', canvas.width - size, canvas.height - size]]) {
          context.fillStyle = color; context.fillRect(x, y, size, size);
        }
      };
      const stream = canvas.captureStream(5); draw();
      const timer = setInterval(() => { if (stream.getVideoTracks()[0].readyState === 'ended') clearInterval(timer); else draw(); }, 200);
      return stream;
    };
  });
  await page.route('**/task/health', route => route.fulfill({ json: { ok: true, local_ocr: false } }));
  await page.route('**/task/visual', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { text: '四个角的标记均在完整画面内。', has_content: true } });
  });
  for (const [width, height, frameWidth, frameHeight] of [[320, 568, 640, 480], [390, 844, 640, 480], [430, 932, 480, 640], [780, 390, 1280, 720]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`${base}/?frame_w=${frameWidth}&frame_h=${frameHeight}`);
    await page.waitForFunction(() => document.querySelector('#health-status')?.textContent === '服务连接正常。');
    await page.locator('#open-camera').click();
    await page.waitForFunction(() => document.querySelector('#camera-video').videoWidth > 0);
    const offset = requests.length;
    await page.locator('#quick-describe').click();
    await page.locator('#quick-result-text').filter({ hasText: '四个角' }).waitFor();
    await page.locator('#quick-read').click();
    await page.waitForFunction(() => document.querySelector('#status').textContent !== '正在读文字…');
    if (requests.length !== offset + 2) throw new Error('Both camera actions must submit one image');
    for (const request of requests.slice(offset)) {
      const pixels = await page.evaluate(async data => {
        const image = new Image(); image.src = data; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const inset = Math.round(Math.min(image.width, image.height) * .04);
        return { width: image.width, height: image.height, corners: [[inset, inset], [image.width - inset, inset], [inset, image.height - inset], [image.width - inset, image.height - inset]].map(([x,y]) => [...context.getImageData(x,y,1,1).data].slice(0,3)) };
      }, request.image.data_url);
      const [red, green, blue, yellow] = pixels.corners;
      if (!(red[0] > 220 && red[1] < 35 && green[1] > 220 && green[0] < 35 && blue[2] > 220 && blue[0] < 35 && yellow[0] > 220 && yellow[1] > 220)) throw new Error(`Source corners were cropped at ${width}x${height} for ${request.kind}`);
      if (Math.abs(pixels.width / pixels.height - frameWidth / frameHeight) > .01) throw new Error('Capture distorted aspect ratio');
    }
    const layout = await page.locator('#camera-video').evaluate(video => {
      const css = getComputedStyle(video), box = video.getBoundingClientRect();
      return { fit: css.objectFit, top: box.top, bottom: box.bottom, paddingTop: parseFloat(css.paddingTop), paddingBottom: parseFloat(css.paddingBottom),
        sourceWidth: video.videoWidth, sourceHeight: video.videoHeight, scrollWidth: document.documentElement.scrollWidth, viewport: innerWidth };
    });
    if (layout.fit !== 'contain' || layout.scrollWidth > width) throw new Error('Preview layout crops or overflows');
    measurements.push({ width, height, ...layout, submittedKinds: requests.slice(offset).map(r => r.kind) });
    await page.locator('#close-camera').click();
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { scope: 'Synthetic browser geometry; not Huawei camera or WeChat verification', measurements, errors };
}
