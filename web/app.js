// 看见 SecondSight · 应用主逻辑（零构建，原生 JS）

(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  const els = {
    log: $('#chat-log'), sceneList: $('#scene-list'), input: $('#msg-input'),
    send: $('#btn-send'), mic: $('#btn-mic'), camera: $('#btn-camera'), album: $('#btn-album'),
    fileInput: $('#file-input'), modePill: $('#mode-pill'), btnMode: $('#btn-mode'),
    pending: $('#pending-image'), pendingImg: $('#pending-img-preview'), removeImg: $('#btn-remove-image'),
    camModal: $('#camera-modal'), camVideo: $('#cam-video'), capture: $('#btn-capture'), closeCam: $('#btn-close-camera'),
    settings: $('#settings-modal'), openSettings: $('#btn-settings'), saveSettings: $('#btn-save-settings'), closeSettings: $('#btn-close-settings'),
  };

  const state = {
    flow: 'find',            // find | read | buy | travel
    mode: 'live',            // live | preset
    pendingImage: null,      // dataURL
    lastImageByFlow: {},     // 各功能流最近一张照片（5 分钟内追问可复用，模型不失明）
    history: [],             // 近几轮纯文本历史，供追问
    recording: false,
    camStream: null,
    recog: null,
    busy: false,             // 一次提问进行中，防重复发送
    asrAvailable: false,     // 服务端语音转写（/asr → qwen3-asr-flash）可用
    mediaRecorder: null,     // 服务端转写路径的录音器与状态
    recorderStream: null,
    audioChunks: [],
    recTimer: null,
    micBusy: false,          // 麦克风权限请求进行中（防重复点击）
    ttsAvailable: false,     // 服务端语音合成（/tts → cosyvoice-v2）可用
    audioEl: null,           // 播报共用的音频元素（复用可解锁 iOS 自动播放限制）
    ttsObjectUrl: null,      // 当前播报音频的 blob: URL（切换时 revoke 释放内存）
    ttsSeq: 0,               // 播报序号：新一轮播报/停止使旧请求结果作废
  };

  const PLACEHOLDER = {
    find: '例：我的降压药在哪？',
    read: '拍一张药盒，问：这个药怎么吃？',
    buy: '拍辅具商品页，问：适合我妈吗？',
    travel: '例：电动轮椅能上高铁吗？',
  };

  const FLOW_NAMES = { find: '找物', read: '读物', buy: '买对', travel: '出行' };

  // 意图自动路由：语音用户不该被迫"先选功能再说话"。只收录高区分度词，
  // 宁可不切（保持当前功能），不可切错（提示词与 RAG 语料全靠它分流）
  const FLOW_KEYWORDS = {
    travel: ['高铁', '动车', '火车', '地铁', '飞机', '航班', '登机', '托运', '12306', '机场', '长途车', '安检'],
    buy: ['买哪个', '值得买', '能买', '选购', '下单', '座宽', '承重', '净重', '折叠后', '辅具'],
    read: ['说明书', '怎么吃', '怎么服用', '饭前', '饭后', '一起吃', '同吃', '一日几次', '一次吃几', '用量', '忌口', '快递单', '单号', '保质期', '生产日期', '有效期'],
    find: ['在哪', '在哪里', '哪儿', '放哪了', '放在', '找不到', '不见了', '帮我找', '找一下'],
  };

  function detectFlowFromQuestion(q) {
    let best = null;
    let bestHits = 0;
    for (const flow of ['travel', 'buy', 'read', 'find']) {
      const hits = FLOW_KEYWORDS[flow].reduce((n, w) => n + (q.includes(w) ? 1 : 0), 0);
      if (hits > bestHits) { best = flow; bestHits = hits; }
    }
    return bestHits > 0 ? best : null;
  }

  // 单色描边图标（与页面印刷风一致；createElementNS 构建，不用 innerHTML）
  const SVGNS = 'http://www.w3.org/2000/svg';
  const FLOW_ICONS = {
    find: [{ c: [11, 11, 7] }, { d: 'M21 21l-4.3-4.3' }],
    read: [{ d: 'M12 6c-2-1.6-4.5-2-8-2v14c3.5 0 6 .4 8 2 2-1.6 4.5-2 8-2V4c-3.5 0-6 .4-8 2z' }, { d: 'M12 6v14' }],
    buy: [{ c: [9.5, 20, 1.4] }, { c: [17, 20, 1.4] }, { d: 'M3 4h2.2l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h7.6a1.5 1.5 0 0 0 1.5-1.2L20 8H6' }],
    travel: [{ d: 'M6 6h12v8a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3z' }, { d: 'M6 10h12' }, { d: 'M8.5 21l1.6-4M15.5 21l-1.6-4' }],
  };
  function svgIcon(parts, size) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('width', size); s.setAttribute('height', size);
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    for (const p of parts) {
      if (p.c) {
        const c = document.createElementNS(SVGNS, 'circle');
        c.setAttribute('cx', p.c[0]); c.setAttribute('cy', p.c[1]); c.setAttribute('r', p.c[2]);
        s.appendChild(c);
      } else {
        const e = document.createElementNS(SVGNS, 'path');
        e.setAttribute('d', p.d);
        s.appendChild(e);
      }
    }
    return s;
  }

  // ---------- 基础渲染 ----------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  /**
   * 渲染一条消息。全部用 DOM API 构建，textContent 落值，杜绝注入。
   * opts: { image, evidence, tier, meta, preset, ragNote, bad, welcome, welcomeNote }
   */
  function addMsg(role, text, opts = {}) {
    const wrap = el('div', `msg msg-${role}${opts.welcome ? ' msg-welcome' : ''}`);
    if (opts.image) {
      const img = el('img');
      img.src = opts.image;
      img.alt = role === 'user' ? '你拍的照片' : '场景照片';
      wrap.appendChild(img);
    }
    if (opts.preset) wrap.appendChild(el('span', 'badge-preset', '预置场景演示'));
    if (opts.tier) wrap.appendChild(el('span', `tier tier-${opts.tier}`, opts.tier));
    if (opts.welcome) {
      // 欢迎卡：静态内容逐节点构建（结构样式在 .w-* 类中）
      const eyebrow = el('div', 'w-eyebrow', '开始之前 · HOW TO USE');
      const head = el('div', 'w-head');
      head.append('拍一张照片，');
      const em = document.createElement('em');
      em.textContent = '一句话把事办完';
      head.appendChild(em);
      head.append('。');
      const body = el('div', 'w-body', '找物——东西在哪 · 读物——药怎么吃 · 买对——辅具适不适合 · 出行——怎么带上车');
      const note = el('div', 'w-note', opts.welcomeNote || '');
      wrap.append(eyebrow, head, body, note);
    } else if (text) {
      const t = el('div', 'msg-text');
      t.textContent = text;
      wrap.appendChild(t);
    }
    if (opts.ragNote) wrap.appendChild(el('div', 'rag-note', opts.ragNote));
    if (opts.evidence) wrap.appendChild(el('div', 'msg-evidence', opts.evidence));
    if (opts.meta) wrap.appendChild(el('div', `msg-meta${opts.bad ? ' bad' : ''}`, opts.meta));
    // 重听：低视力用户可对任意 AI 回答重放朗读（真无障碍刚需，不是装饰）
    if (role === 'ai' && text && !opts.welcome) {
      const replay = el('button', 'msg-replay', '重听这条回答');
      replay.setAttribute('aria-label', '重新朗读这条回答');
      replay.addEventListener('click', () => speak(text, wrap));
      wrap.appendChild(replay);
    }
    els.log.appendChild(wrap);
    els.log.scrollIntoView({ block: 'end', behavior: 'smooth' });
    $('#main').scrollTop = $('#main').scrollHeight;
    return wrap;
  }

  function typingOn() {
    const t = el('div', 'typing', '正在看…');
    t.id = 'typing';
    els.log.appendChild(t);
    $('#main').scrollTop = $('#main').scrollHeight;
  }
  function typingOff() { document.getElementById('typing')?.remove(); }

  function welcome() {
    const micLine = els.mic.disabled
      ? '当前浏览器不支持语音输入，请直接打字提问'
      : (state.asrAvailable
          ? '点麦克风说话（AI 实时转写），或直接打字'
          : '点麦克风说话，或直接打字');
    const ttsLine = state.ttsAvailable ? '；回答会自动朗读给你听' : '';
    addMsg('ai', '', {
      welcome: true,
      welcomeNote: micLine + ttsLine + '。不用先选功能——说"我的降压药在哪""这个药怎么吃""电动轮椅能上高铁吗"，我会自动切到对应功能。想先看效果，点下方场景卡。',
    });
  }

  // ---------- 场景库 ----------

  function renderScenes() {
    els.sceneList.innerHTML = '';
    for (const s of SCENES) {
      const card = el('button', 'scene-card');
      card.dataset.id = s.id;
      if (s.image) {
        const thumb = el('img', 'scene-thumb');
        thumb.src = s.image;
        thumb.alt = '';
        thumb.onerror = () => { thumb.style.visibility = 'hidden'; };
        card.appendChild(thumb);
      } else {
        // 无图场景（出行=纯语音问答）用单色图标瓦片，与印刷风一致
        const tile = el('div', 'scene-thumb scene-thumb-text');
        tile.appendChild(svgIcon(FLOW_ICONS[s.flow] || FLOW_ICONS.find, 30));
        card.appendChild(tile);
      }
      card.appendChild(el('span', 'scene-name', s.name));
      card.appendChild(el('span', 'scene-q', s.question));
      card.addEventListener('click', () => runPresetScene(s));
      els.sceneList.appendChild(card);
    }
  }

  function setFlow(flow) {
    state.flow = flow;
    // 各功能流对话独立：切换即清历史，防止找物的上下文污染出行的提示词
    state.history = [];
    document.querySelectorAll('.flow-btn').forEach(b => {
      const active = b.dataset.flow === flow;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    els.input.placeholder = PLACEHOLDER[flow] || PLACEHOLDER.find;
    els.input.focus();
  }

  function setMode(mode) {
    state.mode = mode;
    const preset = mode === 'preset';
    els.modePill.textContent = preset ? '预置模式' : '实时模式';
    els.modePill.classList.toggle('pill-preset', preset);
    els.btnMode.textContent = preset ? '切换回实时模式' : '切换到预置模式';
  }

  // ---------- 预置模式（弱网兜底，页面明确标注，不冒充实时回答） ----------

  function runPresetScene(s) {
    setFlow(s.flow);
    const opts = { image: s.image || null };
    addMsg('user', s.question, opts);
    typingOn();
    setTimeout(() => {
      typingOff();
      const wrap = addMsg('ai', s.answer, {
        preset: true,
        evidence: s.evidence,
        tier: s.tier || null,
        meta: '预置演示数据 · 非本次实时调用',
      });
      // 交互闭环：看完预置演示，允许评委"就这张图"发起真实提问
      if (s.image) {
        const askBtn = el('button', 'text-btn scene-ask-btn', '用这张图继续问（真实调用）');
        askBtn.addEventListener('click', async () => {
          setMode('live');
          try {
            const res = await fetch(s.image);
            const blob = await res.blob();
            const dataUrl = await new Promise((resolve) => {
              const fr = new FileReader();
              fr.onload = () => resolve(fr.result);
              fr.onerror = () => resolve(null);
              fr.readAsDataURL(blob);
            });
            if (!dataUrl) throw new Error('图加载失败');
            setPendingImage(dataUrl);
            addMsg('ai', '照片已就绪，直接输入你的问题就行（这将是真实模型调用）。', { meta: '提示' });
          } catch (err) {
            addMsg('ai', '场景图加载失败，可以直接拍照或从相册选图。', { meta: '提示', bad: true });
          }
        });
        wrap.appendChild(askBtn);
      }
      speak(s.answer, wrap);
    }, 700);
  }

  // ---------- 实时模式：一次提问 = 一次真实模型调用 ----------

  function buildMessages(question, image) {
    const cfg = API.getCfg();
    const hasImage = Boolean(image);
    const profile = {
      uname: cfg.uname || '', height: cfg.height || '',
      condition: cfg.condition || '', home: cfg.home || '',
    };

    let ragContext = '';
    let ragNote = '';
    if (state.flow === 'read' || state.flow === 'travel' || state.flow === 'buy') {
      // 读物追问常不含药名（"能和XX同吃吗"）——用上一轮回答（含药名）增广检索，避免错配
      let query = question;
      if (state.flow === 'read') {
        const lastA = [...state.history].reverse().find(h => h.role === 'assistant');
        if (lastA) query = question + ' ' + lastA.text.slice(0, 80);
      }
      const docs = RAG.searchFor(state.flow, query, 3);
      ragContext = RAG.formatContext(docs);
      ragNote = docs.length ? `已检索 ${docs.length} 段参考资料（${docs.map(d => d.doc).join('、')}）` : '未检索到相关资料，模型将说明无法确认';
    }

    const system = buildSystemPrompt(state.flow, ragContext, profile);
    const messages = [{ role: 'system', content: system }];
    for (const h of state.history.slice(-6)) messages.push({ role: h.role, content: h.text });

    if (hasImage) {
      messages.push({
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: image } },
          { type: 'text', text: question },
        ],
      });
    } else {
      messages.push({ role: 'user', content: question });
    }

    const model = hasImage ? cfg.vlModel : cfg.textModel;
    return { messages, model, ragNote };
  }

  function parseModelJSON(raw) {
    let text = String(raw).trim();
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) text = fenced[1].trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const obj = JSON.parse(text.slice(start, end + 1));
        return {
          answer: obj.answer || text,
          evidence: obj.evidence || '',
          tier: obj.tier || '',
        };
      } catch (e) { /* 落入整体文本兜底 */ }
    }
    return { answer: text, evidence: '', tier: '' };
  }

  async function sendLive(question) {
    if (!question.trim() || state.busy) return;
    stopSpeaking();
    // 意图自动路由：≥6 字且强特征命中另一个功能时切换（更短的大概率是追问，不切）
    let routedNote = null;
    const routed = question.length >= 6 ? detectFlowFromQuestion(question) : null;
    if (routed && routed !== state.flow) {
      routedNote = `已自动切换到「${FLOW_NAMES[routed]}」（原「${FLOW_NAMES[state.flow]}」）`;
      setFlow(routed);
    }
    // 追问复用：同功能流 5 分钟内的上一张照片自动带上，"拍药盒→读→追问"不失明
    const recent = state.lastImageByFlow[state.flow];
    const followupImage = recent && (Date.now() - recent.at < 5 * 60 * 1000) ? recent.data : null;
    const image = state.pendingImage || followupImage;
    if (['find', 'read', 'buy'].includes(state.flow) && !image) {
      addMsg('ai', '先拍一张照片或从相册选一张，再问我。\n提示：点下方场景卡可看离线演示，再按"用这张图继续问"就能发起真实提问。', { meta: '提示' });
      return;
    }
    if (!API.ready()) {
      addMsg('ai', '还没有配置模型连接：点右上角"设置"填入 API Key（本地演示），或填代理地址。也可以先用下方预置场景演示。', { meta: '提示', bad: true });
      openSettings();
      return;
    }

    const usedFollowup = !state.pendingImage && Boolean(followupImage);
    addMsg('user', question, { image });
    if (routedNote) addMsg('ai', routedNote, { meta: '自动识别' });
    if (usedFollowup) addMsg('ai', '（继续看刚才那张照片）', { meta: '追问' });
    state.history.push({ role: 'user', text: question });
    if (image) state.lastImageByFlow[state.flow] = { data: image, at: Date.now() };

    els.input.value = '';
    clearPendingImage();
    state.busy = true;
    els.send.disabled = true;
    typingOn();

    try {
      const { messages, model, ragNote } = buildMessages(question, image);
      const result = await API.chatWithRepair({ model, messages });
      typingOff();

      const parsed = parseModelJSON(result.text);
      const answerWrap = addMsg('ai', parsed.answer, {
        evidence: parsed.evidence,
        tier: parsed.tier,
        ragNote,
        meta: `✓ 实时调用 ${result.model} · ${(result.latencyMs / 1000).toFixed(1)}s`,
      });
      state.history.push({ role: 'assistant', text: parsed.answer });
      speak(parsed.answer, answerWrap);
    } catch (err) {
      typingOff();
      addMsg('ai', '这次调用没有成功：' + err.message + '\n可以检查网络/Key，或点下方"预置模式"先演示。', { meta: '调用失败', bad: true });
    }
    state.busy = false;
    els.send.disabled = false;
    els.input.focus();
  }

  function send() {
    if (state.busy) return;
    const q = els.input.value.trim();
    if (!q) { els.input.focus(); return; }
    if (state.mode === 'preset') {
      addMsg('user', q);
      addMsg('ai', '预置模式只演示预录场景：请在下方场景库里点选。要看实时回答，点"切换回实时模式"。', { preset: true });
      els.input.value = '';
      return;
    }
    sendLive(q);
  }

  // ---------- 图片：相机 / 相册 ----------

  function setPendingImage(dataUrl) {
    state.pendingImage = dataUrl;
    els.pendingImg.src = dataUrl;
    els.pending.hidden = false;
    els.input.focus();
  }
  function clearPendingImage() {
    state.pendingImage = null;
    els.pending.hidden = true;
  }

  async function openCamera() {
    els.camModal.hidden = false;
    try {
      state.camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1920 } },
        audio: false,
      });
      els.camVideo.srcObject = state.camStream;
    } catch (err) {
      addMsg('ai', '相机打不开（' + err.message + '）。可以用相册按钮选一张照片，或用预置场景演示。', { meta: '提示', bad: true });
      closeCamera();
    }
  }
  function closeCamera() {
    els.camModal.hidden = true;
    state.camStream?.getTracks().forEach(t => t.stop());
    state.camStream = null;
  }
  function capturePhoto() {
    const video = els.camVideo;
    if (!video.videoWidth) return;
    const scale = Math.min(1, 1280 / video.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    setPendingImage(canvas.toDataURL('image/jpeg', 0.9));
    closeCamera();
  }

  function pickFromAlbum() { els.fileInput.click(); }

  // 相册大图压缩：长边压到 maxPx（JPEG 0.9），控制上传延迟与 token 成本
  function downscaleDataUrl(dataUrl, maxPx) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
        if (scale === 1) return resolve(dataUrl);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.9));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  // ---------- 语音输入（Chrome/Edge） ----------

  function setupMic() {
    // 原生识别仅作兜底：大陆 Chrome 连不上 Google 识别后端、WebView2 没有识别后端，
    // 线上主路径是下方"服务端转写"（/asr → qwen3-asr-flash，真实模型调用）
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    const recog = new SR();
    recog.lang = 'zh-CN';
    recog.interimResults = true;
    recog.continuous = false;
    recog.onresult = (ev) => {
      let text = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) text += ev.results[i][0].transcript;
      els.input.value = text;
      if (ev.results[ev.results.length - 1].isFinal) {
        stopRecording();
        send();
      }
    };
    recog.onerror = (ev) => {
      stopRecording();
      if (ev.error === 'no-speech') {
        addMsg('ai', '没听清，请再试一次，或直接打字提问。', { meta: '提示' });
      } else {
        addMsg('ai', '语音识别出错：' + ev.error + '，可以直接打字输入。', { meta: '提示', bad: true });
      }
    };
    recog.onend = () => stopRecording();
    state.recog = recog;
  }
  function startRecording() {
    if (!state.recog) return;
    try {
      stopSpeaking(); // 用户要说话了，先停掉上一条播报
      state.recog.start();
      state.recording = true;
      els.mic.classList.add('recording');
      els.mic.setAttribute('aria-label', '正在录音，再点一次结束');
      els.input.placeholder = '在听…请说';
    } catch (e) { /* 重复启动忽略 */ }
  }
  function stopRecording() {
    state.recording = false;
    els.mic.classList.remove('recording');
    els.mic.setAttribute('aria-label', '开始语音输入');
    els.input.placeholder = PLACEHOLDER[state.flow] || PLACEHOLDER.find;
  }

  // ---------- 语音输入·服务端转写（qwen3-asr-flash，真实模型调用） ----------
  // 与原生识别同交互：点一下开录，再点一下结束 → 转写填入输入框并自动发送

  async function startServerRecording() {
    if (state.micBusy) return;
    state.micBusy = true;
    stopSpeaking(); // 用户要说话了，先停掉上一条播报
    // 立即给视觉反馈：等浏览器权限弹窗期间，按钮不能看起来"没反应"
    els.mic.classList.add('recording');
    els.mic.setAttribute('aria-label', '正在打开麦克风');
    els.input.placeholder = '正在打开麦克风…如浏览器弹出询问，请点"允许"';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.recorderStream = stream;
      state.mediaRecorder = new MediaRecorder(stream);
      state.audioChunks = [];
      state.mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) state.audioChunks.push(e.data); };
      state.mediaRecorder.onstop = onRecorderStop;
      state.mediaRecorder.start();
      state.recording = true;
      state.micBusy = false;
      els.mic.setAttribute('aria-label', '正在录音，再点一次结束');
      els.input.placeholder = '在听…请说（再点一次结束）';
      state.recTimer = setTimeout(() => { if (state.recording) stopServerRecording(); }, 20000); // 单次最长 20 秒
    } catch (err) {
      state.micBusy = false;
      state.recording = false;
      els.mic.classList.remove('recording');
      els.mic.setAttribute('aria-label', '开始语音输入');
      els.input.placeholder = PLACEHOLDER[state.flow] || PLACEHOLDER.find;
      addMsg('ai', '麦克风打不开（' + err.message + '）。请检查：①浏览器地址栏左侧的麦克风权限设为"允许"；②Windows 设置 → 隐私和安全性 → 麦克风 已开启。也可以直接打字提问。', { meta: '提示', bad: true });
    }
  }

  function stopServerRecording() {
    clearTimeout(state.recTimer);
    if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') state.mediaRecorder.stop();
  }

  async function onRecorderStop() {
    els.mic.classList.remove('recording');
    els.mic.setAttribute('aria-label', '开始语音输入');
    els.input.placeholder = PLACEHOLDER[state.flow] || PLACEHOLDER.find;
    state.recording = false;
    state.recorderStream?.getTracks().forEach(t => t.stop());
    state.recorderStream = null;
    const blob = new Blob(state.audioChunks, { type: (state.mediaRecorder && state.mediaRecorder.mimeType) || 'audio/webm' });
    if (!blob.size) return;
    typingOn();
    const tip = document.getElementById('typing');
    if (tip) tip.textContent = '正在转写语音…';
    try {
      const wavBlob = await blobToWav16kMono(blob);
      const text = await API.transcribeAudioWav(wavBlob);
      typingOff();
      const clean = text.trim();
      if (clean) {
        els.input.value = clean;
        send(); // 转写完成自动发送（与原生语音行为一致）
      } else {
        addMsg('ai', '没听清，请再点一次麦克风重说。', { meta: '提示' });
      }
    } catch (err) {
      typingOff();
      addMsg('ai', '语音转写没有成功：' + err.message + '，可以直接打字提问。', { meta: '提示', bad: true });
    }
  }

  // 任意录音格式 → 解码 → 16kHz 单声道 → WAV Blob：ASR 直传字节，体积可控（20s ≈ 630KB）
  async function blobToWav16kMono(blob) {
    const buf = await blob.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    let decoded;
    try { decoded = await ctx.decodeAudioData(buf); } finally { ctx.close(); }
    const rate = 16000;
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    return new Blob([encodeWavBuffer(rendered.getChannelData(0), rate)], { type: 'audio/wav' });
  }

  function encodeWavBuffer(samples, rate) {
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    const wstr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    wstr(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); wstr(8, 'WAVE');
    wstr(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    wstr(36, 'data'); v.setUint32(40, samples.length * 2, true);
    let o = 44;
    for (let i = 0; i < samples.length; i++, o += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return buf;
  }

  // ---------- 语音朗读（播报） ----------
  // 主路径：服务端 CosyVoice 合成（真实模型调用，任何浏览器有声）；
  // 兜底：浏览器 speechSynthesis（大陆 Chrome/安卓常无声，所以只作降级）
  // 自动播放：iOS/Safari 要求"手势内播放过一次"，首次任意点击时用 20ms 静音解锁共用音频元素

  function stopSpeaking() {
    state.ttsSeq++;
    if (state.audioEl) {
      try {
        state.audioEl.pause();
        state.audioEl.removeAttribute('src');
        if (state.audioEl.load) state.audioEl.load();
      } catch (e) { /* 忽略 */ }
    }
    if (state.ttsObjectUrl) {
      try { URL.revokeObjectURL(state.ttsObjectUrl); } catch (e) { /* 忽略 */ }
      state.ttsObjectUrl = null;
    }
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }

  function playAudioDataUrl(url) {
    if (!state.audioEl) state.audioEl = new Audio();
    if (state.ttsObjectUrl && state.ttsObjectUrl !== url) {
      try { URL.revokeObjectURL(state.ttsObjectUrl); } catch (e) { /* 忽略 */ }
    }
    if (url.startsWith('blob:')) state.ttsObjectUrl = url;
    state.audioEl.src = url;
    state.audioEl.play().catch(() => { /* 被自动播放策略拦截：点"重听这条回答"（手势内）必可播 */ });
  }

  function localSpeak(text, cfg) {
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    u.rate = cfg.rate || 1;
    const zh = speechSynthesis.getVoices().find(v => v.lang && v.lang.startsWith('zh'));
    if (zh) u.voice = zh;
    speechSynthesis.speak(u);
  }

  async function speak(text, wrap) {
    const cfg = API.getCfg();
    if (cfg.autoTts === false || !text) return; // 只有显式关闭才不读（缺省=开，见 api.js 注释）
    const clean = String(text).replace(/\s*\n\s*/g, '。').slice(0, 280);
    stopSpeaking();
    const seq = state.ttsSeq;
    // 合成期间把"重听"按钮变成状态指示：上游慢时用户知道"语音在路上"，不是坏了
    const btn = wrap ? wrap.querySelector('.msg-replay') : null;
    const resetBtn = () => {
      if (btn) {
        btn.classList.remove('is-synth');
        btn.textContent = '重听这条回答';
        btn.removeAttribute('aria-busy');
      }
    };
    if (state.ttsAvailable) {
      if (btn) {
        btn.classList.add('is-synth');
        btn.textContent = '正在合成语音…';
        btn.setAttribute('aria-busy', 'true');
      }
      try {
        const dataUrl = await API.synthesizeSpeech(clean, cfg.rate || 1);
        if (seq !== state.ttsSeq) { resetBtn(); return; } // 已被新一轮播报取代，丢弃旧音频
        playAudioDataUrl(dataUrl);
        return;
      } catch (err) { /* 服务端合成失败 → 本地合成兜底 */ }
      finally { resetBtn(); }
    }
    localSpeak(clean, cfg);
  }

  let audioUnlocked = false;
  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    try {
      if (!state.audioEl) state.audioEl = new Audio();
      const silent = new Blob([encodeWavBuffer(new Float32Array(320), 16000)], { type: 'audio/wav' }); // 20ms 静音
      state.audioEl.src = URL.createObjectURL(silent);
      const p = state.audioEl.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* 解锁尽力而为 */ }
  }

  // ---------- 设置 ----------

  const SETTING_IDS = ['apikey', 'proxy', 'vlmodel', 'textmodel', 'uname', 'height', 'condition', 'home', 'rate', 'font', 'autotts'];

  function fillSettingsForm() {
    const cfg = API.getCfg();
    // 连接状态：内置 /llm 服务在线部署时自动接入，评委无需任何配置
    const conn = $('#set-conn');
    if (conn) {
      conn.textContent = cfg.proxy === '/llm'
        ? '✓ 已连接内置在线模型服务（密钥保留在服务端，无需填写 API Key）'
        : ((cfg.apiKey || cfg.proxy) ? '当前为自定义连接' : '在线部署会自动连接内置服务；本地演示可临时填 API Key');
    }
    $('#set-apikey').value = cfg.apiKey || '';
    $('#set-proxy').value = cfg.proxy || '';
    $('#set-vlmodel').value = cfg.vlModel || 'qwen3.8-flash';
    $('#set-textmodel').value = cfg.textModel || 'qwen3.8-flash';
    $('#set-uname').value = cfg.uname || '';
    $('#set-height').value = cfg.height || '';
    $('#set-condition').value = cfg.condition || '';
    $('#set-home').value = cfg.home || '';
    $('#set-rate').value = cfg.rate || 1;
    $('#set-font').value = cfg.fs || '1';
    $('#set-autotts').checked = cfg.autoTts !== false;
  }

  function saveSettings() {
    API.saveCfg({
      apiKey: $('#set-apikey').value.trim(),
      proxy: $('#set-proxy').value.trim(),
      vlModel: $('#set-vlmodel').value.trim() || 'qwen3.8-flash',
      textModel: $('#set-textmodel').value.trim() || 'qwen3.8-flash',
      uname: $('#set-uname').value.trim(),
      height: $('#set-height').value.trim(),
      condition: $('#set-condition').value.trim(),
      home: $('#set-home').value.trim(),
      rate: parseFloat($('#set-rate').value) || 1,
      fs: $('#set-font').value || '1',
      autoTts: $('#set-autotts').checked,
    });
    applyFontSize();
    els.settings.hidden = true;
    addMsg('ai', '设置已保存。' + (API.ready() ? '现在可以开始提问了。' : '还未填 API Key 或代理地址。'), { meta: '提示' });
  }

  function applyFontSize() {
    document.documentElement.style.setProperty('--fs', API.getCfg().fs || '1');
  }

  function openSettings() {
    fillSettingsForm();
    els.settings.hidden = false;
    $('#set-apikey').focus();
  }

  // ---------- 事件绑定与启动 ----------

  function bindEvents() {
    document.querySelectorAll('.flow-btn').forEach(b =>
      b.addEventListener('click', () => setFlow(b.dataset.flow)));

    els.btnMode.addEventListener('click', () => setMode(state.mode === 'live' ? 'preset' : 'live'));
    els.send.addEventListener('click', send);
    els.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });

    els.mic.addEventListener('click', () => {
      if (state.asrAvailable) {
        state.recording ? stopServerRecording() : startServerRecording();
      } else if (state.recog) {
        state.recording ? (state.recog.stop(), stopRecording()) : startRecording();
      }
    });

    els.camera.addEventListener('click', openCamera);
    els.closeCam.addEventListener('click', closeCamera);
    els.capture.addEventListener('click', capturePhoto);
    els.album.addEventListener('click', pickFromAlbum);
    els.fileInput.addEventListener('change', () => {
      const file = els.fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => downscaleDataUrl(reader.result, 1280).then(setPendingImage);
      reader.readAsDataURL(file);
      els.fileInput.value = '';
    });
    els.removeImg.addEventListener('click', clearPendingImage);

    els.openSettings.addEventListener('click', openSettings);
    els.closeSettings.addEventListener('click', () => { els.settings.hidden = true; });
    els.saveSettings.addEventListener('click', saveSettings);

    // Esc 关闭弹层
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!els.camModal.hidden) closeCamera();
        els.settings.hidden = true;
      }
    });
    // 首次任意点击解锁音频：iOS/Safari 需要手势内播放过一次，之后的自动朗读才不会静音
    document.addEventListener('pointerdown', unlockAudio, { once: true, capture: true });
    // 点击遮罩关闭
    [els.camModal, els.settings].forEach(m =>
      m.addEventListener('click', (e) => { if (e.target === m) { if (m === els.camModal) closeCamera(); else m.hidden = true; } }));
  }

  async function init() {
    renderScenes();
    bindEvents();
    setupMic();
    applyFontSize();
    setFlow('find');
    setMode('live');
    // 先探测服务能力（对话代理 + 语音转写 + 语音合成），欢迎语按实际能力提示
    const [detected, asrOk, ttsOk] = await Promise.all([API.autodetectProxy(), API.autodetectAsr(), API.autodetectTts()]);
    state.asrAvailable = asrOk && Boolean(navigator.mediaDevices && window.MediaRecorder);
    state.ttsAvailable = ttsOk;
    if (!state.recog && !state.asrAvailable) {
      els.mic.disabled = true;
      els.mic.title = '当前浏览器不支持语音输入，请用 Chrome/Edge 或直接打字';
    }
    welcome();
    if (detected) {
      addMsg('ai', '已连接内置在线模型服务（无需 API Key）' + (state.ttsAvailable ? '，回答会自动朗读' : '') + '。点麦克风说话，或选一个预置场景开始。', { meta: '就绪' });
    } else if (!API.ready()) {
      addMsg('ai', '提示：首次使用请点右上角"设置"填入 DashScope API Key（本地演示用），或先浏览下方预置场景。', { meta: '提示' });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
