/* 看见 V3 Mobile */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const tapMic = $('tap-mic');
  const { createTaskClient, loadPreferences, savePreferences, splitSpeech, splitSpeechForPlayback, createSpeechQueue, encodeWav, PREFERENCES_KEY } = TaskClient;
  const api = TaskAPI.createTaskAPI();
  const cameraCapture = typeof SecondSightCamera !== 'undefined' ? SecondSightCamera : null;
  const cloudSpeech = typeof SecondSightSpeech !== 'undefined' ? SecondSightSpeech.createSpeech() : null;
  let storage;
  try { storage = window.localStorage; } catch (_) { storage = null; }
  let prefs = loadPreferences(storage);
  let photos = []; let photoCounter = 0; let replacementId = null;
  let photoGeneration = 0; let preparingPhotos = false; let draftChanged = false;
  let ocrPhotoId = null; let ocrController = null; let ocrText = ''; let ocrSpeaking = false;
  let localOcrAvailable = true; let keepDraftOnRetry = false; let voiceOriginal = ''; let voicePrefix = ''; let voiceFrame = null;
  const phoneLayout = window.matchMedia('(max-width: 780px), (hover: none) and (pointer: coarse) and (max-width: 1024px)');
  const sceneHints = {
    look: '对准物品或文字，可以看一眼、读文字或开口问。',
    aid: '拍下辅具或包装上的型号和配置，也可以先说你的需要。',
    travel: '按市内、跨城或步行接驳选择出行方式，直接了解需要的协助、材料和办理方式。也可以说话或输入问题。',
  };
  let scene = 'look';
  const sceneSessions = new Map();
  const usesConversationView = () => scene === 'look' || scene === 'aid';
  let cameraStream = null; let cameraGeneration = 0; let cameraPending = false; let cameraRetryTimer = null;
  let autoCameraBlocked = false; let filePickerOpen = false; let cameraAttempt = 0;
  let recorder = null; let recorderStream = null; let recordingTurn = null; let micPending = false;
  let heldPointer = null; let heldBounds = null; let ignorePointerClick = false; let editorOpen = false;
  let heldAt = 0; let heldInterrupt = false;
  let composing = false;
  let speechGeneration = 0; let speechController = null; let playingAudio = null; let audioUrl = null;
  let speechCache = null; let observationSpeech = false;
  let quickRequest = null; let quickResult = null; let quickRetry = null; let followUp = null;
  let frameCounter = 0; let cameraSampler = null; let observeConsent = false;
  let asrController = null; let asrRecording = null;
  let healthGeneration = 0;
  let statusRevision = 0;
  let realtimeQuestion = ''; let realtimeFrame = null; let realtimeTurnId = null; let pendingRealtimeFrame = null;
  let realtimeDraft = '';
  let realtimeAskedQuestion = false;
  let lastObjectQuestion = null; // Null outside a visual conversation, empty while waiting for a target.
  let pendingAidReference = null;
  let labelRequest = null; let labelQuestion = ''; let presentation = 'none';
  let activeChatTurn = null; let retryChatTurn = null;
  let travelGuide = null; let selectedSaved = null; let lastEvidence = null;
  let realtimeChatTurn = null; let quickChatTurn = null;
  let aidVoiceWelcomed = false; let aidVoiceTurn = 0;
  const savedResults = SecondSightSaved.createStore(storage);
  const client = createTaskClient(api, { onChange: render });
  const desktopChat = SecondSightChat.createChat({
    container: $('desktop-chat'),
    onChange: count => document.body.classList.toggle('desktop-has-messages', count > 0),
    expandTravelSources: () => !phoneLayout.matches,
    onComplete: (turn, answer) => {
      if (scene !== 'travel' || !phoneLayout.matches || document.activeElement?.closest?.('dialog[open], .chat-evidence')) return;
      if (!prefs.autoSpeak) { answer.tabIndex = -1; answer.focus({ preventScroll: true }); }
      turn.scrollIntoView?.({ block: 'start' });
    },
    onReplay: (text, control, options) => speak(text, { ...options, control }),
    onRetry: id => {
      if (id === quickChatTurn && quickRetry) quickVisual(quickRetry.kind, quickRetry.image, id);
      else if (id === retryChatTurn && !draftChanged) $('retry').click();
    },
    onImage: image => {
      $('chat-image-full').src = image.data_url; $('chat-image-full').alt = image.label || '本轮图片';
      showDialog($('chat-image-dialog'));
    },
    onFollowUp: ({ images }) => {
      cancelAll({ keepPhotos: true, keepCamera: true });
      clearVoiceDraft(); followUp = { image: images[0], text: '' }; focusQuestion();
      status('已选中这条消息的图片。输入问题后，将使用这张图片回答；其他资料仍保留。');
    },
  });
  const observer = SceneObserver.createObserver({
    signature: sampleCamera, capture: visualFrame,
    describe: (image, signal) => api.visual('observe', image, { signal }),
    onResult: ({ result, image, duplicate, muted, stillCurrent }) => {
      if (duplicate) return;
      showVisualResult('observe', image, result, false, !muted, stillCurrent);
    },
    onState: renderObservation,
  });
  const realtime = SecondSightRealtime.createRealtime({
    acquireCamera: isCurrent => acquirePreview(isCurrent),
    drawVideo: (canvas, maxSide) => drawCameraFrame(canvas, maxSide),
    onState: renderRealtime,
    onPreview: stream => { cameraGeneration++; cameraAttempt++; finishCameraWait(); cameraStream = stream; $('camera-video').srcObject = stream; $('capture').disabled = false; renderCamera(); configureCamera(stream); },
    onClose: ({ cameraStream: preview }) => { cameraStream = preview; $('camera-video').srcObject = preview; $('capture').disabled = !preview; renderCamera(); },
    onSpeechStart: ({ itemId } = {}) => {
      if (scene === 'aid') {
        aidVoiceTurn++; client.cancel();
        if (activeChatTurn !== null) desktopChat.cancel(activeChatTurn);
        activeChatTurn = null;
        aidVoiceStatus('我在听，慢慢说就好。');
      }
      if (realtimeChatTurn !== null) desktopChat.cancel(realtimeChatTurn);
      realtimeChatTurn = null;
      cancelLabelCheck(); stopSpeech();
      realtimeTurnId = itemId || null; realtimeQuestion = ''; realtimeFrame = undefined;
      $('realtime-user').textContent = ''; $('realtime-answer').textContent = ''; $('realtime-handoff').hidden = true;
    },
    onSpeechEnd: ({ itemId } = {}) => { if (!realtimeTurnId || itemId === realtimeTurnId) realtimeFrame = captureRealtimeFrame(); },
    onTranscript: (role, text, complete, { itemId } = {}) => {
      if (role === 'user') {
        if (realtimeTurnId && itemId !== realtimeTurnId) return;
        if (complete && text.trim() && routeExplicitTurn(text, () => realtimeFrame === undefined ? captureRealtimeFrame() : realtimeFrame)) return false;
        if (scene === 'aid') {
          if (complete && text.trim()) void submitAidVoice(text, realtimeFrame === undefined ? captureRealtimeFrame() : realtimeFrame);
          return false;
        }
        if (!labelQuestion && incidentalAcknowledgement(text, true)) return false;
        realtimeAskedQuestion = false;
        realtimeQuestion = text;
        // If ASR arrived first, capture now. A null speech-end frame means acquisition failed.
        if (realtimeFrame === undefined) realtimeFrame = captureRealtimeFrame();
        if (realtimeChatTurn === null) realtimeChatTurn = desktopChat.begin({ text, images: realtimeFrame ? [realtimeFrame] : [] });
        $('realtime-user').textContent = text ? `你：${text}` : '';
        const labelFollowUp = /^(?:(?:那)?(?:现在|这下|这样|这一面|这面)(?:呢|可以吗|看清了吗|能看清了吗|能看清吗)?|再看(?:一下|一眼)?|能看清(?:了吗|吗)|看清了吗|好了|我翻过来了)$/.test(text.replace(/[\s，。！？,.!?]/g, ''));
        if (needsLabelCheck(text) && !isShoppingRequest(text) || (labelQuestion && labelFollowUp)) {
          lastObjectQuestion = null;
          if (needsLabelCheck(text)) labelQuestion = text;
          checkRealtimeVisual(labelQuestion, realtimeFrame);
          return false;
        }
        labelQuestion = '';
        const words = text.replace(/[\s，。！？,.!?]/g, '');
        const barePresence = /^(?:有吗|有没有|有么)$/.test(words);
        const namedTarget = /^(?:请问)?(?:是不是.{1,16}|[是有].{1,16}[吗么]|.{1,12}(?:呢|在哪[里儿]?))$/.test(words);
        const visualQuestion = /这|那|眼前|前面|面前|镜头|画面|图片|照片|包装|牌子|品牌|颜色|写着|写的|文字|看一|看看|读一|读字|上面|什么东西|^(?:请问)?有没有/.test(words);
        if (scene === 'look' && !needsEvidenceCheck(text) && !isSeparateConversation(words) && (visualQuestion || namedTarget || barePresence || lastObjectQuestion !== null)) {
          if (barePresence && !lastObjectQuestion) {
            lastObjectQuestion = '';
            checkRealtimeVisual(text, null, 'question', '你想让我找什么物品？');
            return false;
          }
          const kind = /读|写着|写的|文字/.test(text) ? 'read' : 'question';
          const implicit = lastObjectQuestion && /^(?:它(?:们)?|到底)?(?:有吗|有没有|有么|在吗|是什么颜色|什么颜色|在哪里|在哪|有几个)$/.test(words);
          const question = implicit ? `用户上句说“${lastObjectQuestion}”，本次问“${text}”。对象是否存在仅以本图为准。` : text;
          if (kind === 'read') lastObjectQuestion = null;
          else if (!implicit) lastObjectQuestion = /(?:这|那|眼前).*是什么(?:东西|物品)?$/.test(words) ? '' : text.slice(0, 120);
          checkRealtimeVisual(question, realtimeFrame, kind);
          return false;
        }
        lastObjectQuestion = null;
        $('realtime-handoff').hidden = !text || !(needsEvidenceCheck(text) || scene !== 'look' || /配置|套餐|型号|朗读|激活|辅具|参数|对比|高铁|铁路|飞机|航班|车站|出行|申请|预约|规定/.test(text));
        if (needsEvidenceCheck(text)) { realtime.interrupt(); handoffRealtime({ automatic: true }); }
      } else {
        if (scene === 'aid') return;
        if (complete) realtimeAskedQuestion = /[？?]\s*$/.test(text);
        $('realtime-answer').textContent = text;
        if (realtimeChatTurn !== null) {
          if (complete) desktopChat.complete(realtimeChatTurn, { answer: text });
          else desktopChat.update(realtimeChatTurn, text);
        }
      }
    },
    onPlaybackBlocked: () => { $('realtime-play').hidden = false; },
    onTiming: (name, elapsed, turn) => window.performance?.mark?.(`secondsight.realtime.${name}`, { detail: { elapsed_ms: elapsed, ...turn } }),
  });
  function renderRealtime(next, message) {
    const active = next !== 'idle';
    document.body.classList.toggle('realtime-active', active);
    $('realtime-panel').hidden = !active;
    $('realtime-toggle').setAttribute('aria-pressed', String(active));
    $('realtime-toggle').textContent = scene === 'aid' ? active ? '暂停倾听' : '连续聊' : active ? '结束互动' : '实时互动';
    $('realtime-state').textContent = scene === 'aid' ? '' : message || '';
    $('realtime-interrupt').disabled = next !== 'speaking';
    if (message && scene !== 'aid') status(message, !active);
    if (next === 'listening' && !labelRequest && realtimeChatTurn !== null) {
      desktopChat.cancel(realtimeChatTurn); realtimeChatTurn = null;
    }
    if (!active) {
      if (scene === 'aid') {
        aidVoiceTurn++; client.cancel();
        if (activeChatTurn !== null) desktopChat.cancel(activeChatTurn);
        activeChatTurn = null;
      }
      stopSpeech(); cancelLabelCheck(); labelQuestion = ''; lastObjectQuestion = null;
      if (realtimeChatTurn !== null) desktopChat.cancel(realtimeChatTurn);
      realtimeChatTurn = null;
    }
    if (scene === 'aid') {
      const label = next === 'connecting' ? '正在连接麦克风…'
        : next === 'idle' ? message || '已暂停倾听。'
        : client.snapshot().busy ? '正在帮你核对。' : message || '我在听。';
      aidVoiceStatus(label);
      if (next === 'listening') greetAid();
    }
    if (!recordingTurn) resetMicUI();
    renderActivity();
  }
  function greetAid() {
    if (aidVoiceWelcomed) return;
    aidVoiceWelcomed = true;
    if (prefs.autoSpeak) void speak('我在听。想买什么辅具，可以先跟我说。', { quiet: true, keepRealtime: true });
  }
  function aidVoiceStatus(text) {
    $('aid-voice-status').hidden = scene !== 'aid' || !text;
    $('aid-voice-status').textContent = scene === 'aid' ? text : '';
  }
  async function submitAidVoice(text, frame) {
    if (/^(?:请|帮我)?(?:暂停(?:一下)?(?:倾听|录音)?|停止(?:倾听|录音)|关闭麦克风|先别听了|别录了)[。！!，,\s]*$/.test(text.trim())) {
      realtime.stop({ keepCamera: true });
      aidVoiceStatus('已暂停倾听，需要时再开启连续聊。');
      if (prefs.autoSpeak) await speak('已暂停倾听，需要时再开启连续聊。', { quiet: true });
      return;
    }
    const turn = ++aidVoiceTurn;
    stopSpeech();
    showPresentation('task');
    const images = photos.length ? photos : frame ? [frame] : [];
    const chatTurn = desktopChat.begin({ text, images });
    activeChatTurn = chatTurn; retryChatTurn = null; draftChanged = false;
    aidVoiceStatus('正在帮你核对。');
    const result = await client.submit({ scene: 'aid', action: 'turn', text, images, focus_image_id: photos.length ? ocrPhotoId : frame?.id });
    if (turn !== aidVoiceTurn || scene !== 'aid' || !realtime.active) return;
    finishChatTurn(chatTurn, result);
    if (!result) {
      aidVoiceStatus(client.snapshot().error || '这次没有核对成功，你可以再说一次，或重试这条消息。');
      return;
    }
    if (result.state.status === 'ended') {
      realtime.stop({ keepCamera: true });
      if (prefs.autoSpeak) await speak(result.speech, { quiet: true });
      return;
    }
    if (prefs.autoSpeak) {
      aidVoiceStatus('正在回答，开口就能打断。');
      await speak(result.speech, { quiet: true, keepRealtime: true, stillCurrent: () => turn === aidVoiceTurn && scene === 'aid' && realtime.active });
    }
    if (turn === aidVoiceTurn && scene === 'aid' && realtime.active) aidVoiceStatus('我在听，直接说就好。');
  }
  function cancelLabelCheck() { labelRequest?.abort(); labelRequest = null; }
  function captureRealtimeFrame() {
    const video = $('camera-video');
    const track = video.srcObject?.getVideoTracks?.()[0];
    if (video.readyState < 2 || video.paused || video.ended || track?.muted || track?.readyState === 'ended' || track?.enabled === false) return null;
    return visualFrame(1280);
  }
  function isSeparateConversation(words) {
    if (/^(?:[你您]好[呀啊吗]?|(?:那)?[你您我]呢|早上好|晚上好|再见|嗨)$|你是谁|你叫什么|介绍.*自己|听(?:到|得到|见|得见)我|换(?:个|一个)?话题|(?:讲|说)(?:一?[个段])(?:笑话|故事)|唱(?:一?首)歌/.test(words)) return true;
    return !/眼前|镜头|画面|图片|照片|这个|这张|上面/.test(words)
      && /^(?:请问)?(?:什么是|科普|一般来说)|是什么意思|怎么(?:做|种植|清洗)|天气怎么样/.test(words);
  }
  async function checkRealtimeVisual(question, image, kind = 'label', clarification = '') {
    cancelLabelCheck();
    const controller = new AbortController(); labelRequest = controller;
    const chatTurn = realtimeChatTurn;
    const current = () => labelRequest === controller && realtime.active;
    $('realtime-answer').textContent = '';
    status(kind === 'label' ? '正在看包装…' : '正在看…');
    try {
      const result = image ? await api.visual(kind, image, { signal: controller.signal, question })
        : { text: clarification || (kind === 'label' ? '没取得这次画面，请把日期位置对准镜头，再问一次。' : '没取得这次画面，请稳住镜头再问一次。') };
      if (!current()) return;
      if (!result.has_content && !result.text) result.text = kind === 'read' ? '这面没有读到清晰文字，请靠近文字并稳住镜头。' : '这次没有看清，请把要看的物品对准镜头。';
      $('realtime-answer').textContent = result.text;
      desktopChat.complete(chatTurn, { answer: result.text });
      status('可以继续说话');
      if (prefs.autoSpeak) await speak(result.text, { quiet: true, stillCurrent: current, preferLocal: true, keepRealtime: true, control: $('realtime-replay') });
    } catch (error) {
      if (!current() || error.name === 'AbortError') return;
      const text = kind === 'label' ? '这次没能看清，请稳住包装后再问一次。' : '这次识别没成功，可以再问一次。';
      desktopChat.complete(chatTurn, { answer: text });
      $('realtime-answer').textContent = text; status(text, true);
      if (prefs.autoSpeak) await speak(text, { quiet: true, stillCurrent: current, preferLocal: true, keepRealtime: true, control: $('realtime-replay') });
    } finally {
      if (labelRequest === controller) labelRequest = null;
    }
  }
  function showPresentation(value) {
    presentation = value;
    document.body.setAttribute('data-presentation', value);
    if (value !== 'quick') clearVisualResult();
    render(client.snapshot());
  }
  async function startRealtime() {
    cloudSpeech?.preparePlayback();
    if (navigator.onLine === false) { status('网络已断开，联网后再开启实时互动。', true); return; }
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      status('此浏览器暂不支持实时互动，请使用支持相机和麦克风的浏览器，或继续拍照、使用主麦克风和文字提问。', true); return;
    }
    cancelAll({ keepPhotos: true, keepCamera: true }); observer.stop(); stopOcrRequest();
    showEditor(false); showPresentation('realtime');
    // Shopping listens independently while the ordinary preview opens or awaits permission.
    if (scene !== 'aid') { cameraGeneration++; finishCameraWait(); }
    realtimeQuestion = ''; realtimeFrame = null; realtimeTurnId = null;
    realtimeAskedQuestion = false;
    $('realtime-user').textContent = ''; $('realtime-answer').textContent = '';
    $('realtime-handoff').hidden = true; $('realtime-play').hidden = true;
    await realtime.start({ cameraStream: scene === 'aid' ? null : cameraStream, video: $('camera-video'), withVideo: scene === 'look', transcriptionOnly: scene === 'aid',
      instructions: `你是看见视障助手。标准普通话，平稳温和、语气一致，简短回答当前问题。问候不描述画面。只述所见，看不清请补拍；日期保质期只读清晰标注，不猜。规格配置、出行规则转资料核对，不确认激活或预约成功、不保证获批，不判断过街安全。用户开口即停。场景：${{ look: '看见周围', aid: '辅具核对', travel: '出行准备' }[scene]}。` });
  }
  function needsLabelCheck(text) {
    return /保质|保存期限|生产日期|生产时间|(?:什么时候|哪天|几号)生产|有效期|过期|(?:还能|能不能|可以)(?:吃|喝|食用|饮用)/.test(text)
      && !/护照|签证|车票|机票|证件/.test(text);
  }
  function incidentalAcknowledgement(text, live = false) {
    const state = client.snapshot().state;
    return scene === 'look' && (live ? !realtimeAskedQuestion : (!state || state.domain === 'general' && !state.missing?.length && !state.next_steps?.length))
      && /^(?:嗯+|哦+|噢+|呃+|啊+|好|好的|收到|知道了|谢谢)$/.test(String(text).replace(/[\s，。！？,.!?]/g, ''));
  }
  function needsEvidenceCheck(text) {
    if (needsLabelCheck(text)) return true;
    if (isShoppingRequest(text)) return true;
    if (/重量|尺寸|屏幕大小|屏幕多大|参数|规格|型号|净重|毛重|多重|多长|多宽|多高|多少(?:克|公斤|千克|斤)|几(?:克|公斤|千克|斤|英寸|寸)|套餐|配置|激活|开通|升级/.test(text)) return true;
    if (/(?:这款|这台|这个版本|商品|助视器|辅具|机器|到手|所选|snow\s*12|luna\s*6)/i.test(text) && /朗读|读字|阅读功能/.test(text)) return true;
    const travel = scene === 'travel' || /高铁|铁路|动车|火车|列车|重点旅客|12306|进站引导|航空|航班|飞机|机场|承运/.test(text);
    return travel && /申请|预约|规则|规定|时限|提前|办理|服务|携带|允许|能否|能不能|轮椅|盲杖|导盲犬|怎么办|发车|起飞|改签/.test(text);
  }
  function isShoppingRequest(text) {
    if (/杯子|遥控器|衣服|读出原文/.test(text) && !/想买|要买|选购|购买/.test(text)) return false;
    if (/(?:高铁|火车|飞机|航班|地铁|公交).{0,18}(?:规定|预约|协助|申请|能带)/.test(text)) return false;
    const purchasing = /想买|要买|想选|选购|挑选|购买|推荐|怎么选|买不买|值得买|值不值|适合我/.test(text);
    const aid = /辅具|盲杖|助视器|听书机|听书器|点显器|智能眼镜|注射器|辅助器|设备|工具|snow\s*12|luna\s*6/i.test(text);
    return scene === 'aid' && (purchasing || client.snapshot().state?.shopping?.active)
      || purchasing && aid || /(?:这|那)[件款台根副个].{0,12}(?:值得买|买不买|适合买)/.test(text);
  }
  function carrierAnswer(text) {
    const name = text.trim().replace(/[，。！？,.!?\s]/g, '').replace(/^(?:是|实际承运(?:方|人)?(?:是|为)?|由)/, '').replace(/(?:实际承运|承运|执飞)$/, '');
    const answers = { 东航: 'MU', 中国东方航空: 'MU', 东方航空: 'MU', 上航: 'FM', 上海航空: 'FM', 国航: 'CA', 中国国际航空: 'CA',
      南航: 'OTHER', 中国南方航空: 'OTHER', 其他航空公司: 'OTHER', 不知道: 'unknown', 还不知道: 'unknown', 还不确定: 'unknown', 不确定: 'unknown' };
    return Object.hasOwn(answers, name) ? answers[name] : null;
  }
  function simpleTravelWording(text) {
    // Only short, generic policy questions may bypass interpretation. Destinations,
    // equipment specifications, deadlines and other qualifiers stay in the original question.
    const tokens = /中国大陆境内|中国大陆|国内|境内|中国东方航空|上海航空|中国国际航空|东航|上航|国航|实际承运(?:方|人)?|执飞|盲杖|手杖|助视器|辅具|导盲犬|飞机|航班|高铁|火车|动车|进站|出站|上下车|乘降|换乘|中转|引导|协助|帮扶|申请|预约|规定|办理|携带|随身|乘坐|乘机|出行|带着|这件|这台|这根|这个|它|请问|我想知道|想了解|我想|一下|是否|能不能|可不可以|可以|需要|能|要|怎么|怎样|如何|什么|注意|事项|哪些|提前|手续|服务|那|我|坐|乘|带|该|上|的|由|是|为|还|去|吗|呢|么|了|[\s，,。.!！?？：:；;]/g;
    return !text.replace(tokens, '') && !/(?:实际承运|执飞)(?:吗|么|呢|吧|[?？])|是否.{0,8}(?:承运|执飞)/.test(text);
  }
  function routeExplicitTurn(text, frame, consumeDraft = false) {
    const original = text.trim();
    const shopping = client.snapshot().state?.shopping;
    const categories = { cane: '盲杖', magnifier: '助视器', audio_player: '听书机', braille_display: '点显器', wearable: '穿戴设备', injection_aid: '注射辅助器' };
    const item = scene === 'aid' && shopping?.active && categories[shopping.category];
    let person = false;
    if (scene === 'aid' && pendingAidReference) {
      const previous = pendingAidReference;
      pendingAidReference = null;
      const reply = original.replace(/[\s。！？，,.!?]/g, '');
      if (reply === previous.item || /^(?:是|对|对的|是的|没错)$/.test(reply) || reply.endsWith('的是' + previous.item)) {
        text = previous.question.replace(/带(着)?[他她]/, '带$1' + previous.item);
      } else if (/^(?:是|我说的是|我指的是)?(?:同行人|同行的人|同行者|人|朋友|家人)$/.test(reply)) {
        text = previous.question.replace(/带(着)?[他她]/, '带$1同行的人');
        person = true;
      }
    }
    const mode = /飞机|航班|坐航空/.test(text) ? 'air' : /高铁|火车|动车/.test(text) ? 'rail' : null;
    const carry = /(?:带|携带|随身|托运)/.test(text);
    const explicitItem = /盲杖|助视器|听书机|点显器|智能眼镜|穿戴设备|注射辅助器/.exec(text)?.[0];
    const referredItem = !explicitItem && /带(?:着)?(?:它|这个|这件|这根|这台)/.test(text) && item;
    if (scene === 'aid' && item && mode && !explicitItem && /带(?:着)?[他她](?:坐|乘|上|搭)/.test(text) && (!consumeDraft || text === voiceOriginal)) {
      pendingAidReference = { question: text, item };
      const answer = '你指的是刚才说的' + item + '吗？如果是，请说“' + item + '”或“是的”；如果是同行的人，请说“同行人”。';
      if (consumeDraft) { $('question').value = ''; clearVoiceDraft(); showEditor(false); }
      showPresentation('task');
      desktopChat.complete(desktopChat.begin({ text: original, images: [] }), { answer });
      status(answer);
      if (prefs.autoSpeak) void speak(answer, { quiet: true, keepRealtime: realtime.active });
      return Promise.resolve();
    }
    const policy = person || /申请|规定|协助|携带|预约|能带|可以带|导盲犬|托运|进站帮扶|带(?:着)?[它他她](?:坐|乘|上|搭)/.test(text) || (carry && (explicitItem || referredItem));
    // A transport word inside a buying preference is not a request for its rules.
    const purchase = /想买|想选|要买|选购|挑选|怎么选|想比较|想对比/.test(text) && /辅具|盲杖|助视器|听书机|点显器|智能眼镜/.test(text);
    const airTopic = /导盲犬/.test(text) ? 'guide_dog' : carry && (explicitItem || referredItem || /辅具/.test(text)) ? 'cabin_aids' : /协助|帮扶/.test(text) ? 'visual_assistance' : null;
    const railTopic = /导盲犬/.test(text) ? 'guide_dog' : /换乘.{0,10}(?:协助|帮扶)/.test(text) ? 'transfer' : /协助|帮扶/.test(text) ? 'visual_assistance' : null;
    const pending = scene === 'travel' && travelGuide?.selection();
    const reply = pending?.mode === 'air' && pending.operator === null && pending.service && carrierAnswer(text);
    let target = scene, info, ask, label = text;
    if (reply) {
      info = { mode: 'air', service: pending.service, operator: reply === 'unknown' ? null : reply };
      label = '飞机 · 实际承运航空公司：' + original;
    } else if ((!purchase || /能(?:不?能)?带|可(?:不可以|以)带|要(?:不要)?申请|需要.{0,4}申请/.test(text)) && (mode || /地铁|公交|网约车|长途客车|轮渡/.test(text)) && policy) {
      target = 'travel';
      if (referredItem) label += '（所指辅具：' + referredItem + '）';
      // Let the normal task endpoint preserve itinerary details, multiple legs, and scope limits.
      const simple = simpleTravelWording(text) && (!referredItem || ['盲杖', '助视器'].includes(referredItem)) && !(mode === 'air' && /高铁|火车|动车/.test(text))
        && !(carry && /导盲犬/.test(text) && explicitItem);
      if (simple && mode === 'air' && airTopic) {
        const carrier = /(?:实际承运(?:方|人)?(?:是|为)?\s*(中国东方航空|上海航空|中国国际航空|东航|上航|国航)|(?:由)?(中国东方航空|上海航空|中国国际航空|东航|上航|国航)(?:实际承运|执飞))/.exec(text);
        if (carrier) info = { mode, service: airTopic, operator: carrierAnswer(carrier[1] || carrier[2]) };
        else ask = airTopic;
      } else if (simple && mode === 'rail' && railTopic) info = { mode, service: railTopic, operator: 'CR' };
    } else if (purchase) target = 'aid';
    else if (/^(?:请)?(?:帮我|给我)(?:看(?:看|一下|一眼)|读(?:一读|一下|出))/.test(text) && /眼前|桌上|面前|镜头|包装上的字|纸上的字/.test(text)) target = 'look';
    if (!info && !ask && target === scene) return null;

    const switched = target !== scene;
    const needsImage = switched && (target === 'look' || target === 'aid' && /这张|图中|这件|这款|这根|这台|眼前|镜头/.test(text));
    const wantsCurrentView = target === 'look' && /眼前|桌上|面前|镜头/.test(text);
    const attachment = needsImage && (wantsCurrentView ? frame()
      : followUp?.image || photos.find(p => p.id === ocrPhotoId) || photos[0] || frame());
    if (consumeDraft) { $('question').value = ''; clearVoiceDraft(); showEditor(false); }
    if (switched) {
      changeScene(target, { autoCamera: false });
      $('scene-announcement').textContent = '已转到' + $('scene-' + target).textContent + '。';
    }
    if (ask) {
      travelGuide.askCarrier(ask);
      const answer = '请确认机票上的实际承运航空公司。可以选航司、直接回答，或选“还不确定”。';
      desktopChat.complete(desktopChat.begin({ text: label, images: [] }), { answer });
      status(answer);
      if (prefs.autoSpeak) void speak(answer, { quiet: true });
      return Promise.resolve();
    }
    if (info) {
      travelGuide.restoreView({ ...info, operator: info.mode === 'air' ? info.operator || 'unknown' : null });
      return queryTravelInfo(info, label);
    }
    return (async () => {
      let image = attachment;
      if (target === 'look' && !image) {
        const ready = await openCamera();
        if (scene !== target) return;
        image = ready && captureRealtimeFrame();
        if (!image) {
          const answer = '这次没有取到画面。可以重新开相机，或从相册选图后再问。';
          desktopChat.complete(desktopChat.begin({ text: label, images: [] }), { answer });
          if (!$('question').value) { $('question').value = original; renderComposer(); }
          status(answer, true); return;
        }
      }
      return send('turn', label, { preserveDraft: true, routedImages: image ? [image] : [] });
    })();
  }
  function handoffRealtime({ automatic = false } = {}) {
    if (!realtimeQuestion) return;
    const text = realtimeQuestion, shopping = isShoppingRequest(text);
    const frame = realtimeFrame;
    realtimeQuestion = ''; realtimeFrame = null;
    if (shopping && scene !== 'aid') changeScene('aid', { autoCamera: false });
    else realtime.stop({ keepCamera: true });
    if (frame) {
      if (photos.length >= 4) pendingRealtimeFrame = frame;
      else addPhoto(frame.data_url);
    }
    const draft = $('question').value.trim();
    const labelCheck = needsLabelCheck(text) && !shopping;
    const instruction = labelCheck
      ? '请只读取本次包装上清晰可辨认的日期和保质期标注；未显示或看不清就明确说明，不能按品牌或品类猜测，不能保证可以食用。'
      : shopping ? '请沿用已经提供的需求和材料，只补问影响选择的关键缺口。' : '请核对资料和官方依据，不确定处列出待确认事项。';
    $('question').value = `${draft && draft !== text ? `${draft}\n` : ''}${text}\n${instruction}`;
    realtimeDraft = $('question').value;
    clearVoiceDraft(); followUp = null; draftChanged = true;
    renderPhotos(); render(client.snapshot()); focusQuestion();
    const reason = automatic ? (labelCheck ? '已转到包装核对。请补拍生产日期和保质期标注，再确认发送。' : shopping ? '已转到辅具选购，会沿用已有信息继续核对。' : '这涉及精确参数或使用规定，先核对依据。') : '';
    status(reason + (pendingRealtimeFrame ? '问题已带入草稿，实时画面已暂存。请先移除一张资料，暂存画面会自动加入，再发送核对。' : frame ? '问题和刚才的画面已带入核对，已有资料仍保留。确认文字后发送。' : '问题已带入核对，已有资料仍保留。确认文字后发送。'));
    if (automatic && prefs.autoSpeak) speak(pendingRealtimeFrame ? '这项信息需要核对。问题和画面已保留，请先移除一张旧照片，再确认发送。' : labelCheck ? '已转到包装核对。请补拍生产日期和保质期标注，再确认发送。' : `这项信息需要核对。已保留问题${frame ? '和图片' : ''}，请确认后发送。`, { quiet: true, preferLocal: true });
  }
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = String(text);
    return element;
  };
  // A failed recording is kept only in this page's memory, never in saved results or storage.
  const asrRetryPanel = node('section', 'voice-review'); asrRetryPanel.id = 'asr-recovery'; asrRetryPanel.hidden = true;
  asrRetryPanel.setAttribute('aria-label', '录音识别未完成');
  const asrRetryNote = node('p', '', '这段录音暂存在当前页面，无需重新录音。');
  const asrRetryButton = node('button', 'outline-button', '重新识别这段录音'); asrRetryButton.id = 'asr-retry'; asrRetryButton.type = 'button';
  const asrTextButton = node('button', 'quiet-button', '改为输入文字'); asrTextButton.id = 'asr-use-text'; asrTextButton.type = 'button';
  asrRetryButton.addEventListener('click', () => { if (asrRecording && !asrController) transcribeRecording(asrRecording); });
  asrTextButton.addEventListener('click', () => { cancelAll({ keepPhotos: true, keepCamera: true }); focusQuestion(); status('请直接输入问题。原有文字与对话仍保留。'); });
  asrRetryPanel.append(asrRetryNote, asrRetryButton, asrTextButton); $('message-editor').append(asrRetryPanel);
  function renderAsrRecovery() {
    asrRetryPanel.hidden = !asrRecording?.error;
    asrRetryPanel.setAttribute('aria-busy', String(Boolean(asrRecording?.busy)));
    asrRetryButton.disabled = Boolean(asrRecording?.busy);
    asrRetryButton.textContent = asrRecording?.busy ? '正在重新识别…' : '重新识别这段录音';
  }
  function status(text, error = false) {
    statusRevision++;
    $('status').textContent = text;
    $('status').classList.toggle('is-error', error);
    document.body.classList.toggle('desktop-chat-error', Boolean(error && text === client.snapshot().error && (activeChatTurn !== null || retryChatTurn !== null)));
    renderActivity();
  }
  function renderActivity(busy = client.snapshot().busy) {
    const active = {
      stop: Boolean(busy || recordingTurn || asrController || quickRequest || ocrController),
      'stop-speech': Boolean(speechController),
    };
    for (const [id, visible] of Object.entries(active)) {
      const button = $(id);
      if (visible) button.setAttribute('data-active', '');
      else {
        if (document.activeElement === button) $('more').focus({ preventScroll: true });
        button.removeAttribute('data-active');
      }
    }
    renderComposer();
  }
  function renderComposer() {
    renderLensRecovery();
    renderAsrRecovery();
    const hasText = Boolean($('question').value.trim());
    document.body.classList.toggle('has-draft', hasText);
    const activeMic = Boolean(recordingTurn || micPending || asrController);
    const transcribing = Boolean(recordingTurn?.finished || asrController && !recordingTurn?.stream);
    const recording = !micPending && !transcribing && Boolean(recordingTurn?.stream || recorder?.state === 'recording');
    const hasProductPhoto = scene === 'aid' && photos.length > 0;
    $('send').hidden = !(hasText || hasProductPhoto) || activeMic;
    $('composer-mic').hidden = hasText && !activeMic;
    $('composer-mic').disabled = preparingPhotos || client.snapshot().state?.status === 'ended' || transcribing;
    $('composer-mic').setAttribute('aria-label', transcribing ? '正在转写' : micPending ? '取消麦克风请求' : recording ? recordingEndLabel() : '开始录音');
    $('composer-mic').setAttribute('aria-pressed', String(recording));
    $('composer-mic').setAttribute('aria-busy', String(micPending || transcribing));
    const input = $('question');
    input.style.height = 'auto';
    if (input.scrollHeight) input.style.height = `${input.scrollHeight}px`;
    $('attachment-summary').hidden = !photos.length;
    $('attachment-summary').textContent = `已附 ${photos.length} 张照片`;
    $('desktop-attachment').hidden = !photos.length;
    $('desktop-attachment').textContent = `已附 ${photos.length} 张`;
  }
  function syncInputViewport() {
    const viewport = window.visualViewport;
    const height = window.innerHeight || document.documentElement.clientHeight || 0;
    const keyboard = phoneLayout.matches && editorOpen && viewport && (viewport.scale || 1) <= 1.1 && height - viewport.height > 120;
    document.body.classList.toggle('keyboard-open', Boolean(keyboard));
    document.documentElement.style.setProperty('--keyboard-offset', `${keyboard ? Math.max(0, height - viewport.height - viewport.offsetTop) : 0}px`);
    if (phoneLayout.matches && height) {
      const visibleHeight = viewport && (viewport.scale || 1) <= 1.1 ? viewport.height : height;
      const dock = $('interaction-dock').getBoundingClientRect();
      const bottom = dock && dock.top < visibleHeight ? visibleHeight - dock.top + 8 : 150;
      document.documentElement.style.setProperty('--app-height', `${visibleHeight}px`);
      document.documentElement.style.setProperty('--dock-height', `${bottom}px`);
    }
  }
  function showEditor(open) {
    editorOpen = open;
    document.body.classList.toggle('editor-open', open);
    $('type-question').setAttribute('aria-expanded', String(open));
    if (open && phoneLayout.matches) $('materials-panel').open = false;
    renderComposer(); syncInputViewport();
  }
  function focusQuestion() { showEditor(true); $('question').focus({ preventScroll: true }); }
  function openMaterials() {
    if (phoneLayout.matches && scene === 'look') {
      const photo = photos.find(item => item.id === ocrPhotoId);
      if (photo) { $('chat-image-full').src = photo.data_url; $('chat-image-full').alt = photo.label; showDialog($('chat-image-dialog')); }
      return;
    }
    showEditor(false); $('question').blur?.();
    document.body.classList.toggle('materials-open', true);
    $('materials-panel').open = true;
    $('materials-summary').focus(); $('materials-summary').scrollIntoView?.({ block: 'nearest' });
  }
  function clearVoiceDraft() { voiceOriginal = ''; voicePrefix = ''; voiceFrame = null; }
  function fillList(id, values, emptyText) {
    const list = $(id); list.replaceChildren();
    const safe = Array.isArray(values) ? values : [];
    for (const text of safe.length ? safe : [emptyText]) list.append(node('li', '', text));
  }
  function render(snapshot) {
    const { state, result, busy, error, history } = snapshot;
    $('travel-guide').hidden = scene !== 'travel'; travelGuide?.setBusy(busy);
    $('result-save-actions').hidden = !result || scene === 'look' || presentation !== 'task' || Boolean(snapshot.travelDraft) || busy;
    $('result-options').hidden = $('result-save-actions').hidden;
    const ended = state?.status === 'ended';
    document.body.classList.toggle('has-task', Boolean(state));
    $('compose-title').textContent = state ? '继续提问或补充' : '有什么想了解的？';
    $('send').disabled = busy || ended || preparingPhotos;
    $('send').textContent = preparingPhotos ? '准备中' : busy ? '发送中' : '发送';
    $('answer-panel').setAttribute('aria-busy', String(busy));
    $('photos').setAttribute('aria-busy', String(preparingPhotos));
    const visibleError = presentation === 'task' && !busy && !draftChanged ? error : '';
    $('error-panel').hidden = !visibleError;
    if (visibleError && snapshot.retryAction === 'travel_draft') $('error-panel').setAttribute('data-travel-draft-error', 'true');
    else $('error-panel').removeAttribute('data-travel-draft-error');
    $('error-text').textContent = visibleError;
    $('retry').hidden = busy || draftChanged || !snapshot.canRetry;
    if (busy) status('正在核对信息，请稍等。');
    else if (visibleError) status(visibleError, true);
    $('task-goal').textContent = state?.goal || '把想做的事告诉我，我们从这里开始。';
    const names = { active: '进行中', collecting: '补充信息中', needs_info: '待补充', awaiting_input: '待补充', in_progress: '进行中', completed: '已完成', ended: '已结束', paused: '已暂停' };
    $('task-status').textContent = state ? names[state.status] || state.status || '进行中' : '尚未开始';
    $('task-panel').hidden = !state || presentation !== 'task' || (phoneLayout.matches && usesConversationView());
    $('task-details').hidden = !state;
    $('task-revision').hidden = true;
    fillList('task-missing', result?.missing || state?.missing, '当前没有列出的信息缺口。');
    fillList('task-next', result?.next_steps || state?.next_steps, '可以继续补充你的条件，或核对依据。');
    $('end-task').disabled = !state || busy || state.status === 'ended';
    $('answer-empty').hidden = Boolean(result);
    $('answer').hidden = !result || presentation !== 'task' || (phoneLayout.matches && usesConversationView() && Boolean(visibleError));
    const latestQuestion = history.findLast(entry => ['turn', 'travel_info'].includes(entry.action) && entry.text)?.text;
    if ($('question-echo')) {
      $('question-echo').hidden = !latestQuestion || presentation !== 'task';
      $('question-echo').textContent = latestQuestion || '';
    }
    if (result) {
      $('answer-text').textContent = result.answer;
      $('warnings-section').hidden = !result.warnings.length;
      $('changes-section').hidden = true;
      fillList('warnings', result.warnings, ''); $('changes').replaceChildren();
      renderEvidence(result.evidence, Boolean(result.travel_info || result.state?.domain === 'travel'));
    }
    for (const id of ['question', 'mic', 'camera', 'upload', 'reuse-aid', 'continue', 'type-question']) $(id).disabled = ended;
    for (const id of ['mic', 'camera', 'upload']) $(id).disabled = ended || preparingPhotos;
    if (tapMic) tapMic.disabled = ended || preparingPhotos;
    for (const id of ['aid-check-config', 'aid-compare']) if ($(id)) $(id).disabled = ended || preparingPhotos || busy;
    $('aid-compare').hidden = knownProducts().length !== 2;
    $('realtime-toggle').disabled = ended || preparingPhotos;
    $('query-evidence').disabled = busy || ended || preparingPhotos;
    $('query-next').disabled = busy || ended || preparingPhotos;
    const hasNext = Boolean(result?.next_steps?.length);
    const hasEvidence = Boolean(result?.evidence?.length);
    $('desktop-query-actions').hidden = (!hasNext && !hasEvidence) || busy || Boolean(visibleError);
    $('desktop-query-next').hidden = !hasNext;
    $('desktop-query-evidence').hidden = !hasEvidence;
    $('desktop-query-evidence').disabled = $('query-evidence').disabled;
    $('desktop-query-next').disabled = $('query-next').disabled;
    $('desktop-upload').disabled = $('upload').disabled;
    $('desktop-camera').disabled = $('camera').disabled;
    renderOcr(snapshot);
    renderCamera(snapshot); renderVoiceReview();
    $('history-panel').hidden = history.length < 2 || presentation !== 'task' || (phoneLayout.matches && usesConversationView());
    $('history').replaceChildren();
    for (const entry of history.slice(0, -1)) {
      const item = node('section', 'history-item');
      item.append(node('h3', '', entry.action === 'evidence' ? '之前核对的依据' : entry.action === 'next' ? '之前的下一步' : '之前的问答'), node('p', '', entry.text || '继续核对当前任务'), node('p', '', entry.result.answer));
      $('history').append(item);
    }
  }
  function renderEvidence(evidence, travel = false) {
    if (lastEvidence === evidence) return;
    lastEvidence = evidence;
    $('evidence-list').replaceChildren();
    $('evidence-summary').textContent = `依据与来源（${evidence.length}）`;
    $('evidence-details').open = travel;
    if (travel) $('evidence-list').append(node('p', 'source-scope-note', '请按每条来源的适用范围核对。运营方规则不能直接用于其他公司；核验日期不代表生效日期。'));
    if (!evidence.length) {
      $('evidence-list').append(node('p', 'help-text', '这次回答没有可引用的具体规则。请查看来源目录或向实际运营方确认，不能套用其他公司的规定。'));
      return;
    }
    for (const source of evidence) $('evidence-list').append(SecondSightSources.createCard(document, source, { className: 'evidence-item' }));
  }
  function recordingEndLabel(mode) {
    if (mode === 'hold') return scene === 'travel' ? '松开发送' : '松开结束';
    return scene === 'travel' ? '结束并发送' : '结束录音';
  }
  function setMicUI(mode, phase) {
    const held = mode !== 'tap';
    const waiting = phase === 'waiting';
    const recording = phase === 'recording';
    const label = waiting ? '等待麦克风…' : recordingEndLabel(mode);
    const defaultLabel = realtime.active ? '点按打断' : phoneLayout.matches ? '按住说话' : '点击说话';
    const mainLabel = phase ? label : defaultLabel;
    $('mic-label').textContent = mainLabel;
    $('mic').setAttribute('aria-label', mainLabel);
    $('mic').setAttribute('aria-pressed', String(recording));
    $('mic').setAttribute('aria-busy', String(waiting));
    if (tapMic) {
      tapMic.textContent = !held && phase ? label : '点按录音';
      tapMic.setAttribute('aria-pressed', String(!held && recording));
      tapMic.setAttribute('aria-busy', String(!held && waiting));
    }
    renderComposer();
  }
  function resetMicUI() { setMicUI(); }
  function stopRecording() {
    recordingTurn?.stream?.cancel();
    recordingTurn?.controller?.abort();
    recordingTurn = null; micPending = false;
    const current = recorder; recorder = null;
    if (current) { current.onstop = null; current.ondataavailable = null; if (current.state !== 'inactive') current.stop(); }
    recorderStream?.getTracks().forEach(track => track.stop()); recorderStream = null;
    resetMicUI(); renderActivity();
  }
  function stopSpeech() {
    observationSpeech = false;
    speechGeneration++; speechController?.abort(); speechController = null;
    if (playingAudio) { playingAudio.pause(); playingAudio.removeAttribute('src'); playingAudio.load(); playingAudio = null; }
    if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
    window.speechSynthesis?.cancel();
    if (ocrSpeaking) {
      ocrSpeaking = false;
      ocrStatus('已停止朗读，识别原文仍保留。');
      renderOcr();
    }
    renderActivity();
  }
  function closeCamera({ keepRealtime = false } = {}) {
    $('camera-ready-status').textContent = '';
    if (!keepRealtime) realtime.stop();
    const wasOpen = cameraPending || Boolean(cameraStream);
    if (observer.state !== 'idle' || observationSpeech) { observer.stop(); stopSpeech(); }
    if (wasOpen) cancelQuick();
    cameraGeneration++; finishCameraWait();
    cameraStream?.getTracks().forEach(track => track.stop()); cameraStream = null;
    $('camera-video').srcObject = null; $('capture').disabled = true;
    if ($('camera-dialog').open) $('camera-dialog').close();
    if (wasOpen) $('camera-help').textContent = sceneHints[scene];
    renderCamera();
  }
  function cancelAll({ keepPhotos = false, keepCamera = false, keepRealtime = false } = {}) {
    cancelLabelCheck();
    if (activeChatTurn !== null) { desktopChat.cancel(activeChatTurn); activeChatTurn = null; }
    if (!keepRealtime) { aidVoiceTurn++; realtime.stop({ keepCamera }); }
    cancelQuick();
    if (keepCamera) observer.pause();
    if (!keepPhotos) {
      photoGeneration++; preparingPhotos = false;
      stopOcrRequest();
    }
    asrController?.abort(); asrController = null; asrRecording = null; client.cancel(); stopRecording(); stopSpeech();
    if (!keepCamera) closeCamera({ keepRealtime });
  }
  function edited() {
    if (!$('question').value.trim()) clearVoiceDraft();
    draftChanged = true; cancelAll({ keepPhotos: true, keepCamera: true });
    desktopChat.disableRetry();
    renderComposer();
  }
  async function send(action = 'turn', override, { preserveDraft = false, fromEditor = false, revealAnswer = false, routedImages } = {}) {
    cloudSpeech?.preparePlayback();
    if (action === 'turn' && pendingRealtimeFrame) { status('请先移除一张资料，加入暂存的实时画面后再发送。原有资料没有被替换。', true); return; }
    if (preparingPhotos) { status('照片正在读取，请等照片准备好后再发送。'); return; }
    let text = override ?? $('question').value.trim();
    if (action === 'turn' && text && text.length <= 4000 && routedImages === undefined && override === undefined) {
      const routed = routeExplicitTurn(text, () => voiceFrame || captureRealtimeFrame(), true);
      if (routed) return routed;
    }
    if (action === 'turn' && !text && scene === 'aid' && photos.length) {
      text = '请看看这件商品，结合已有信息逐步了解我的需求，帮我判断是否适合。';
    }
    const frame = action === 'turn' && override === undefined ? voiceFrame || followUp?.image || ((scene === 'look' || scene === 'aid' && !photos.length) && cameraStream ? visualFrame(1600) : null) : null;
    if (action === 'turn' && !text && !photos.length && !frame) { status('请先说一句话、输入文字，或添加照片。', true); focusQuestion(); return; }
    if (text.length > 4000) { status('文字较长，请缩短问题后再发送。', true); focusQuestion(); return; }
    cancelAll({ keepCamera: action === 'turn', keepRealtime: scene === 'aid' && realtime.active });
    showPresentation('task');
    draftChanged = false; keepDraftOnRetry = preserveDraft;
    status(action === 'end' ? '正在结束当前任务…' : '正在核对信息，请稍等。');
    const images = routedImages ?? (action === 'turn' ? (frame ? [frame] : photos) : []);
    const chatTurn = desktopChat.begin({ text: text || ({ evidence: '核对当前对话的依据', next: '下一步怎么做', end: '结束当前对话' }[action] || '请看看这些图片。'), images });
    activeChatTurn = chatTurn; retryChatTurn = null;
    const result = await client.submit({ text, images, action, scene,
      reuse_aid: $('reuse-aid').checked, focus_image_id: routedImages?.[0]?.id || frame?.id || ocrPhotoId });
    if (result?.travel_draft) { desktopChat.cancel(chatTurn); activeChatTurn = null; showTravelDraft(result); return; }
    finishChatTurn(chatTurn, result);
    if (!result) { if (voiceOriginal && client.snapshot().canRetry) showEditor(true); return; }
    if (action === 'turn') followUp = null;
    const returnToViewfinder = fromEditor && editorOpen && phoneLayout.matches && usesConversationView();
    const returnFocus = returnToViewfinder && [$('question'), $('send')].includes(document.activeElement);
    if (!preserveDraft) { $('question').value = ''; clearVoiceDraft(); showEditor(false); renderVoiceReview(); }
    if (result.state.status === 'ended') { if (scene === 'aid') realtime.stop({ keepCamera: true }); pendingRealtimeFrame = null; photos = []; renderPhotos(); $('reuse-aid').checked = false; }
    if (frame) $('answer-indicator').textContent = '刚才画面的回答';
    status(action === 'end' ? '任务已结束。可以新建任务。' : phoneLayout.matches && usesConversationView() ? '' : scene === 'aid' ? '' : frame ? '已回答刚才定格的画面。可以继续提问或重听。' : '回答已更新。可以重听、补充信息或查看依据。');
    if (action === 'evidence') $('evidence-details').open = true;
    presentAnswer(result, prefs.autoSpeak || action === 'evidence' || action === 'next');
    if (returnToViewfinder) {
      window.scrollTo?.(0, 0);
      if (returnFocus) $(usesConversationView() ? 'mic' : 'answer-expand').focus({ preventScroll: true });
    }
    if (revealAnswer && phoneLayout.matches && !editorOpen) $('answer-panel').scrollIntoView?.({ block: 'start' });
  }
  function presentAnswer(result, shouldSpeak) {
    clearVisualResult();
    $('relisten').textContent = '重听回答';
    const preparation = Boolean(result.travel_info);
    $('answer-expand').setAttribute('aria-expanded', String(preparation));
    $('answer-expand').textContent = preparation ? '收起完整回答' : '查看完整回答';
    if (shouldSpeak) speak(result.speech, { quiet: phoneLayout.matches && usesConversationView(), keepRealtime: scene === 'aid' && realtime.active });
  }
  function finishChatTurn(id, result) {
    if (activeChatTurn !== id) return;
    activeChatTurn = null;
    if (result) desktopChat.complete(id, result);
    else if (client.snapshot().canRetry) {
      desktopChat.fail(id, client.snapshot().error); retryChatTurn = id;
    } else desktopChat.cancel(id);
  }
  function audioPlayback(blob, signal, onPlaying) {
    return new Promise((resolve, reject) => {
      const audio = new Audio(); playingAudio = audio;
      const url = URL.createObjectURL(blob); audioUrl = url;
      const finish = error => {
        audio.onended = null; audio.onerror = null; signal.removeEventListener('abort', abort);
        audio.pause(); audio.removeAttribute('src'); URL.revokeObjectURL(url);
        if (audioUrl === url) audioUrl = null;
        if (playingAudio === audio) playingAudio = null;
        error ? reject(error) : resolve();
      };
      const abort = () => finish(new DOMException('停止朗读', 'AbortError'));
      if (signal.aborted) { abort(); return; }
      signal.addEventListener('abort', abort, { once: true });
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error('无法播放语音，请点击重听。'));
      audio.src = url; audio.play().then(onPlaying, finish);
    });
  }
  function browserSpeech(text, signal, voice) {
    return new Promise((resolve, reject) => {
      if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') { reject(new Error('此浏览器不能朗读，请阅读屏幕上的回答。')); return; }
      const utterance = new SpeechSynthesisUtterance(text); utterance.lang = voice?.lang || 'zh-CN'; utterance.rate = prefs.rate;
      if (voice) utterance.voice = voice;
      let settled = false;
      const finish = error => {
        if (settled) return; settled = true;
        clearTimeout(timer); clearTimeout(startTimer); signal.removeEventListener('abort', abort);
        utterance.onstart = null; utterance.onend = null; utterance.onerror = null;
        error ? reject(error) : resolve();
      };
      const abort = () => { window.speechSynthesis.cancel(); finish(new DOMException('停止朗读', 'AbortError')); };
      const timer = setTimeout(() => { window.speechSynthesis.cancel(); finish(new Error('浏览器朗读没有完成，请点击重听或阅读回答。')); }, Math.max(15000, text.length * 800));
      const startTimer = setTimeout(() => { window.speechSynthesis.cancel(); finish(new Error('浏览器朗读未开始，请点击重听或阅读回答。')); }, 2000);
      utterance.onstart = () => clearTimeout(startTimer);
      utterance.onend = () => finish(); utterance.onerror = () => finish(new Error('浏览器朗读失败，请检查音量或阅读回答。'));
      if (signal.aborted) { abort(); return; }
      signal.addEventListener('abort', abort, { once: true });
      try { window.speechSynthesis.speak(utterance); }
      catch (error) { finish(error); }
    });
  }
  function ocrStatus(text, error = false) {
    $('ocr-status').textContent = text;
    $('ocr-status').classList.toggle('is-error', error);
  }
  function renderOcr({ busy, state } = client.snapshot()) {
    const unavailable = busy || preparingPhotos || state?.status === 'ended';
    $('ocr-photo-field').hidden = photos.length < 2;
    $('ocr-photo').disabled = unavailable;
    $('read-local').disabled = unavailable || !ocrPhotoId;
    $('read-local').setAttribute('aria-disabled', String(Boolean(ocrController)));
    $('read-current').disabled = $('read-local').disabled || Boolean(ocrController);
    const stop = $('ocr-stop');
    const stopHadFocus = document.activeElement === stop;
    stop.hidden = !ocrController && !ocrSpeaking;
    $('ocr-replay').hidden = !ocrText;
    $('ocr-replay').disabled = unavailable;
    $('ocr-result').hidden = !ocrText;
    $('ocr-text').hidden = !ocrText;
    if ($('ocr-text').textContent !== ocrText) $('ocr-text').textContent = ocrText;
    $('ocr-continue').hidden = !ocrText;
    $('ocr-continue').disabled = unavailable;
    renderActivity(busy);
    if (!unavailable && stop.hidden && stopHadFocus) {
      $(ocrText ? 'ocr-replay' : 'read-local').focus();
    }
  }
  function stopOcrRequest() {
    if (!ocrController) return;
    ocrController.abort(); ocrController = null;
    ocrStatus('已停止等待识别结果，可以稍后重新读字。');
  }
  function selectOcrPhoto(id, replaced = false) {
    if (id !== ocrPhotoId || replaced) {
      stopOcrRequest();
      if (ocrSpeaking) stopSpeech();
      ocrPhotoId = id; ocrText = '';
      ocrStatus('');
    }
    $('ocr-photo').value = id || '';
    renderOcr(); renderCamera(); renderVoiceReview();
  }
  async function playOcr() {
    realtime.stop({ keepCamera: true });
    if (!ocrText) return;
    stopSpeech();
    const language = /[\u3400-\u9fff]/.test(ocrText) ? /^zh(?:-|_|$)/i : /^en(?:-|_|$)/i;
    const voices = window.speechSynthesis?.getVoices?.() || [];
    const voice = voices.find(item => item.localService === true && language.test(item.lang));
    if (!voice || typeof SpeechSynthesisUtterance === 'undefined') {
      ocrStatus('当前没有适合这段文字的本地语音，可以阅读下方原文。', true); return;
    }
    const controller = new AbortController(); speechController = controller; ocrSpeaking = true;
    ocrStatus('正在朗读识别原文，可随时停止。'); renderOcr();
    try {
      for (const part of splitSpeech(ocrText)) {
        if (controller.signal.aborted) return;
        await browserSpeech(part, controller.signal, voice);
      }
      if (!controller.signal.aborted) ocrStatus('原文朗读结束，可以重听或继续提问。');
    } catch (_) {
      if (!controller.signal.aborted) ocrStatus('本地朗读失败，可以重听或阅读下方原文。', true);
    } finally {
      if (speechController === controller) {
        speechController = null; ocrSpeaking = false; renderOcr();
      }
    }
  }
  async function readLocal() {
    const photo = photos.find(item => item.id === ocrPhotoId);
    if (!photo || $('read-local').disabled || ocrController) return;
    cancelAll({ keepPhotos: true });
    if (prefs.autoSpeak) window.speechSynthesis?.getVoices?.();
    const controller = new AbortController(); ocrController = controller; ocrText = '';
    ocrStatus(`正在识别${photo.label}的文字，请稍等。`); renderOcr();
    try {
      const data = await api.localOCR(photo.data_url, { signal: controller.signal });
      if (ocrController !== controller) return;
      if (data.status === 'no_text') {
        ocrStatus('没有识别到文字。请靠近文字重拍，或换一张清晰照片。');
      } else {
        ocrText = data.text;
        ocrStatus('识别完成，可以阅读下方原文或继续提问。');
        const turn = desktopChat.begin({ text: '读出这张照片的文字', images: [photo] });
        desktopChat.complete(turn, { answer: ocrText, local: true, warnings: ['本机识别原文，可能存在错字或漏字，请以照片为准。'] });
      }
    } catch (error) {
      if (ocrController === controller) ocrStatus(`识别失败。${error.message || '请重试。'}`, true);
    } finally {
      if (ocrController === controller) {
        ocrController = null; renderOcr(); renderCamera(); renderVoiceReview();
        if (ocrText && prefs.autoSpeak) playOcr();
      }
    }
  }
  async function speak(text, { control = $('relisten'), localOnly = false, preferLocal = false, quiet = false, observation = false, stillCurrent = () => true, keepRealtime = false } = {}) {
    if (!localOnly) cloudSpeech?.preparePlayback();
    if (!keepRealtime) realtime.stop({ keepCamera: true });
    stopSpeech();
    if (!String(text || '').trim()) { status('这次没有可朗读的内容，可以阅读回答或继续提问。'); return; }
    observationSpeech = observation;
    const generation = speechGeneration; const taskToken = client.token();
    const controller = new AbortController(); speechController = controller;
    const finish = () => { speechController = null; observationSpeech = false; renderActivity(); };
    const current = () => {
      if (generation !== speechGeneration || controller.signal.aborted) return false;
      if (client.isCurrent(taskToken) && stillCurrent()) return true;
      controller.abort(); finish(); return false;
    };
    renderActivity();
    if (speechCache?.text !== text || speechCache.rate !== prefs.rate || speechCache.quick !== preferLocal) {
      speechCache = { text, rate: prefs.rate, quick: preferLocal, parts: new Map() };
    }
    const cache = speechCache.parts;
    const parts = splitSpeechForPlayback(text);
    const queue = createSpeechQueue({ parts, cache, signal: controller.signal,
      synthesize: (part, signal) => api.synthesize(part, prefs.rate, { signal, quick: preferLocal }) });
    const language = /[\u3400-\u9fff]/.test(text) ? /^zh(?:-|_|$)/i : /^en(?:-|_|$)/i;
    let localVoice = localOnly && window.speechSynthesis?.getVoices?.().find(voice => voice.localService && language.test(voice.lang));
    if (localOnly && !localVoice) { finish(); status('没有可用的本地朗读语音，可以查看原文。'); return; }
    if (!localOnly && cloudSpeech) {
      const segments = splitSpeech(text, 200);
      let prepared;
      try {
        for (const [index, part] of segments.entries()) {
          if (!current()) return;
          const preparedResponse = prepared; prepared = null;
          await cloudSpeech.speak(part, { signal: controller.signal, rate: prefs.rate, preparedResponse, onStart: () => {
            if (!current()) return;
            if (index + 1 < segments.length) prepared = cloudSpeech.prepare?.(segments[index + 1], { signal: controller.signal });
            control.textContent = '重听回答';
            window.performance?.mark?.('secondsight.voice.playing');
            if (!quiet) status('正在朗读');
          } });
        }
      } catch (error) {
        if (current()) status(error.message || '语音暂未播放，请从“更多”重听，或阅读回答。', true);
      } finally {
        const active = current(); controller.abort();
        if (active) finish();
      }
      return;
    }
    if (!quiet) status('正在准备朗读。');
    let fallback = false;
    for (const [index, part] of parts.entries()) {
      if (!current()) return;
      try {
        if (localVoice) {
          try { await browserSpeech(part, controller.signal, localVoice); continue; }
          catch (error) { if (!current() || localOnly) throw error; localVoice = null; }
        }
        if (!fallback) {
          let blob;
          try { blob = await queue.get(index); }
          catch (error) { if (!current() || error.name === 'AbortError') return; fallback = true; }
          if (!current()) return;
          if (!fallback) {
            try { await audioPlayback(blob, controller.signal, () => {
              if (!current()) return;
              // Start only after playback is allowed; prepare at most one chunk ahead.
              queue.prefetch(index + 1);
              control.textContent = '重听回答';
              if (!quiet) status('正在朗读，可以随时停止。');
            }); }
            catch (error) {
              if (!current() || error.name === 'AbortError') return;
              if (error.name === 'NotAllowedError') {
                controller.abort();
                finish();
                control.textContent = '播放回答';
                status('回答已就绪。点“播放回答”收听。');
                return;
              }
              fallback = true;
            }
          }
        }
        if (fallback) throw new Error('云端语音暂不可用，请重听或阅读回答。');
      } catch (error) {
        if (current()) { finish(); status(error.message || '语音播放失败，请点击重听。', true); }
        return;
      }
    }
    if (current()) { finish(); if (!quiet) status(fallback ? '浏览器朗读结束。可以继续补充信息。' : '朗读结束。可以继续补充信息。'); }
  }
  async function transcribeRecording(pending) {
    if (pending !== asrRecording || pending.busy || !client.isCurrent(pending.token)) return;
    const { wav, turn, token } = pending;
    const controller = new AbortController(); asrController = controller; pending.busy = true;
    status(pending.error ? '正在重新识别这段录音…' : '正在转写录音…');
    try {
      const text = await api.transcribe(wav, { signal: controller.signal });
      if (!client.isCurrent(token) || controller.signal.aborted || pending !== asrRecording) return;
      await acceptTranscript(text, turn, token);
    } catch (error) {
      if (!client.isCurrent(token) || controller.signal.aborted || pending !== asrRecording || error.name === 'AbortError') return;
      const message = error.message || '语音识别暂时失败，请点击重新识别或输入文字。';
      if (error.retryable === false) asrRecording = null;
      else pending.error = message;
      if (recordingTurn === turn) recordingTurn = null;
      pending.busy = false; asrController = null;
      showEditor(true); status(message, true);
      if (asrRecording) asrRetryButton.focus({ preventScroll: true });
      else focusQuestion();
    } finally {
      pending.busy = false;
      if (asrController === controller) asrController = null;
      renderActivity();
    }
  }
  async function startRecording(mode = 'toggle') {
    if (preparingPhotos) { status('照片正在读取，请稍后再录音。'); return; }
    cancelAll({ keepCamera: true });
    cloudSpeech?.preparePlayback();
    if (cloudSpeech?.supported) return startStreamRecording(mode);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      status('此浏览器无法录音。请使用新版浏览器并通过 HTTPS 打开，或直接输入文字。', true); return;
    }
    const token = client.token();
    const turn = { mode, finished: false, frame: null, expectedFrame: false };
    recordingTurn = turn; micPending = true;
    setMicUI(mode, 'waiting');
    const tapPath = phoneLayout.matches ? '按住主麦克风说话，或用读屏、键盘激活主麦克风开始和结束录音' : '点“点击说话”';
    status(mode === 'hold' ? `等待麦克风。若出现授权提示，请允许，再${tapPath}。` : '请允许使用麦克风，等“正在录音”后再说。');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!client.isCurrent(token) || recordingTurn !== turn) { stream.getTracks().forEach(track => track.stop()); return; }
      recorderStream = stream;
      const current = new MediaRecorder(stream);
      recorder = current; const chunks = [];
      current.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      current.onerror = () => { if (client.isCurrent(token)) { stopRecording(); status('录音中断，请重录或输入文字。', true); } };
      current.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        if (!client.isCurrent(token)) return;
        recorder = null; recorderStream = null; resetMicUI();
        if (!turn.finished) { recordingTurn = null; status('录音中断，请重录或输入文字。', true); return; }
        status('正在处理录音…');
        let context;
        try {
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          const OfflineAudioContextClass = window.OfflineAudioContext || window.webkitOfflineAudioContext;
          if (!AudioContextClass || !OfflineAudioContextClass) throw new Error('此浏览器无法处理录音，请直接输入文字。');
          if (!chunks.length) throw new DOMException('No audio captured', 'EncodingError');
          const audioBytes = await new Blob(chunks, { type: current.mimeType || 'audio/webm' }).arrayBuffer();
          context = new AudioContextClass();
          const decoded = await context.decodeAudioData(audioBytes);
          await context.close(); context = null;
          if (!client.isCurrent(token)) return;
          // Match the v1 capture path: let Web Audio mix and resample the recording.
          const rate = 16000;
          const offline = new OfflineAudioContextClass(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
          const source = offline.createBufferSource();
          source.buffer = decoded; source.connect(offline.destination); source.start();
          const rendered = await offline.startRendering();
          if (!client.isCurrent(token)) return;
          const wav = new Blob([encodeWav(rendered.getChannelData(0), rate)], { type: 'audio/wav' });
          asrRecording = { wav, turn, token, error: '', busy: false };
          await transcribeRecording(asrRecording);
        } catch (error) {
          if (client.isCurrent(token) && error.name !== 'AbortError') {
            const retry = phoneLayout.matches ? '请按住主麦克风重录，或用读屏、键盘激活主麦克风，也可以输入文字。' : '请重新录音或输入文字。';
            status(error.name === 'EncodingError' ? `录音无法读取。${retry}` : error.message || `没有听清。${retry}`, true);
          }
        } finally {
          if (recordingTurn === turn) recordingTurn = null;
          renderActivity();
          if (context) context.close().catch(() => {});
        }
      };
      current.start(); micPending = false;
      setMicUI(mode, 'recording');
      const release = recordingEndLabel(mode);
      status(`麦克风已就绪，正在录音。${mode === 'tap' ? '说完点“结束录音”' : release}。`);
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      if (client.isCurrent(token)) { stopRecording(); status(permissionMessage(error, '麦克风'), true); }
    }
  }
  async function acceptTranscript(text, turn, token) {
    if (!client.isCurrent(token) || recordingTurn !== turn && asrRecording?.turn !== turn) return;
    if (asrRecording?.turn === turn) asrRecording = null;
    if (!text.trim() || incidentalAcknowledgement(text) && !$('question').value.trim()) { status(''); return; }
    if (scene === 'travel' && text.trim().length <= 4000) {
      // A spoken travel question is its own message. A parked keyboard draft belongs to the user.
      const question = text.trim();
      asrController = null;
      showEditor(false);
      const routed = routeExplicitTurn(question, () => null);
      await (routed || send('turn', question, { preserveDraft: true, routedImages: [] }));
      return;
    }
    const draft = $('question').value.trimEnd();
    if (draft !== voicePrefix + voiceOriginal) voicePrefix = draft ? `${draft}\n` : '';
    voiceOriginal = text; voiceFrame = turn.frame; $('question').value = voicePrefix + text;
    asrController = null; draftChanged = true; render(client.snapshot());
    const review = reviewTranscript(text, voiceEvidence());
    const overLength = $('question').value.length > 4000;
    const frameUnavailable = turn.expectedFrame && !turn.frame;
    if (turn.mode !== 'toggle' && turn.mode !== 'editor' && !review.conflict && !review.suggestion && !review.needsReview && !voicePrefix && !overLength && !frameUnavailable) {
      await send(); return;
    }
    focusQuestion();
    if (overLength) status('已转写。问题较长，请缩短后再发送。');
    else if (frameUnavailable) status('已转写，但未取到当前画面。请重新按住说话，或确认文字后发送。', true);
    else status(`${review.conflict ? '型号需要核对。' : review.suggestion ? '有转写建议，请核对。' : review.needsReview ? '可能有词听错。' : '已转写。'}请确认后发送，也可以修改。`);
  }
  async function startStreamRecording(mode) {
    const token = client.token(), controller = new AbortController();
    const turn = { mode, finished: false, frame: null, expectedFrame: false, token, controller };
    recordingTurn = turn; micPending = true; asrController = controller;
    setMicUI(mode, 'waiting');
    turn.stream = cloudSpeech.startRecording({ signal: controller.signal });
    turn.stream.done?.catch(error => {
      if (client.isCurrent(token) && recordingTurn === turn && error.name !== 'AbortError') {
        stopRecording(); asrController = null; renderActivity();
        status(error.message || '录音连接中断，请再说一次。', true);
      }
    });
    try {
      await turn.stream.ready;
      if (!client.isCurrent(token) || recordingTurn !== turn) { turn.stream.cancel(); return; }
      micPending = false; setMicUI(mode, 'recording'); status('正在录音');
    } catch (error) {
      if (client.isCurrent(token) && recordingTurn === turn && error.name !== 'AbortError') {
        stopRecording(); asrController = null; status(error.message || '麦克风未能开启，请重试。', true);
      }
    }
  }
  async function finishStreamRecording(turn) {
    resetMicUI();
    window.performance?.mark?.('secondsight.voice.released');
    try {
      const text = await turn.stream.finish();
      window.performance?.mark?.('secondsight.voice.asr_final');
      await acceptTranscript(text, turn, turn.token);
    } catch (error) {
      if (client.isCurrent(turn.token) && recordingTurn === turn && error.name !== 'AbortError') status(error.message || '这次没听清，请再说一次。', true);
    } finally {
      if (recordingTurn === turn) recordingTurn = null;
      if (asrController === turn.controller) asrController = null;
      renderActivity();
    }
  }
  function finishRecording() {
    if (!recordingTurn || recordingTurn.finished || (!recordingTurn.stream && recorder?.state !== 'recording')) return;
    recordingTurn.finished = true;
    recordingTurn.expectedFrame = Boolean(cameraStream || cameraPending);
    if (followUp) recordingTurn.frame = followUp.image;
    else if (cameraStream) {
      const data_url = cameraFrame();
      if (data_url) recordingTurn.frame = { id: 'voice-frame', label: recordingTurn.mode === 'hold' ? '松开时的相机画面' : '结束录音时的相机画面', data_url };
    }
    if (recordingTurn.stream) { finishStreamRecording(recordingTurn); return; }
    recorder.stop(); resetMicUI();
  }
  function drawCameraFrame(canvas, maxSide) {
    const video = $('camera-video');
    let width = video.videoWidth, height = video.videoHeight;
    if (!width || !height) return null;
    let x = 0, y = 0;
    if (phoneLayout.matches && scene === 'look' && video.clientWidth > 0 && video.clientHeight > 0) {
      const viewRatio = video.clientWidth / video.clientHeight;
      if (width / height > viewRatio) { const cropped = height * viewRatio; x = (width - cropped) / 2; width = cropped; }
      else { const cropped = width / viewRatio; y = (height - cropped) / 2; height = cropped; }
    }
    const ratio = Math.min(1, maxSide / Math.max(width, height));
    const w = maxSide === 24 ? 24 : Math.max(1, Math.round(width * ratio));
    const h = maxSide === 24 ? 24 : Math.max(1, Math.round(height * ratio));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const context = canvas.getContext('2d', maxSide === 24 ? { willReadFrequently: true } : undefined);
    context.drawImage(video, x, y, width, height, 0, 0, w, h);
    return context;
  }
  function cameraFrame(maxSide = 1600) {
    try {
      const canvas = document.createElement('canvas');
      return drawCameraFrame(canvas, maxSide) ? canvas.toDataURL('image/jpeg', 0.86) : null;
    } catch (_) { return null; }
  }
  function sampleCamera() {
    if (!cameraStream) return null;
    try {
      cameraSampler ||= document.createElement('canvas');
      const context = drawCameraFrame(cameraSampler, 24);
      const pixels = context?.getImageData(0, 0, cameraSampler.width, cameraSampler.height).data;
      if (!pixels) return null;
      return pixels.filter((_, index) => index % 4 !== 3);
    } catch (_) { return null; }
  }
  function visualFrame(maxSide = 960) {
    const data_url = cameraFrame(maxSide);
    return data_url ? { id: `visual-${++frameCounter}`, label: '刚才的相机画面', data_url } : null;
  }
  function cancelQuick() {
    quickRequest?.abort(); quickRequest = null;
    if (quickChatTurn !== null) desktopChat.cancel(quickChatTurn);
    quickChatTurn = null;
  }
  function clearVisualResult() {
    quickResult = null; quickRetry = null;
    $('quick-result').hidden = true;
  }
  function showVisualResult(kind, image, result, local, autoPlay, stillCurrent) {
    const text = result.text;
    const empty = !result.has_content;
    const failure = result.failure;
    const message = failure || (empty ? (kind === 'read' ? '没读到文字。请靠近文字重拍，或换一张清晰照片。' : '没看清。请对准物品、稳住手机再试。') : '');
    quickResult = empty || failure ? null : { kind, image, text, local };
    presentation = 'quick'; document.body.setAttribute('data-presentation', 'quick'); render(client.snapshot());
    const turn = quickChatTurn ?? desktopChat.begin({ text: kind === 'read' ? '读出画面中的文字' : kind === 'observe' ? '观察新的画面' : '帮我看一眼', images: [image] });
    if (failure && quickRetry) { desktopChat.fail(turn, message); quickChatTurn = turn; }
    else { desktopChat.complete(turn, { answer: message || text, local, warnings: local ? ['本机识别原文，请以照片为准。'] : [] }); quickChatTurn = null; }
    renderVisualSummary(kind, text, message, failure);
    const shouldSpeak = quickResult && autoPlay && prefs.autoSpeak;
    status(message || '', Boolean(failure));
    if (shouldSpeak) speak(text, { control: $('quick-replay'), localOnly: local, preferLocal: true, quiet: true, observation: kind === 'observe', stillCurrent });
  }
  function renderVisualSummary(kind, text, message, failure) {
    const summary = text.split('\n').filter(Boolean).join(' ').trim();
    $('quick-result').hidden = false;
    $('quick-result-text').textContent = message || ([...summary].length > 60 ? [...summary].slice(0, 60).join('') + '…' : summary);
    $('quick-result-full').textContent = text;
    $('quick-result-details').hidden = !quickResult;
    $('quick-result-details').open = false;
    $('quick-source').textContent = '';
    $('quick-replay').hidden = !quickResult; $('quick-replay').textContent = '重听回答';
    $('quick-follow-up').hidden = !quickResult || kind === 'observe';
    $('quick-retry').hidden = !failure || !quickRetry;
    $('quick-previous').hidden = phoneLayout.matches || !client.snapshot().result;
  }
  async function quickVisual(kind, retryImage = null, retryTurn = null) {
    cloudSpeech?.preparePlayback();
    if (scene !== 'look' || preparingPhotos) return;
    cancelAll({ keepPhotos: true, keepCamera: true });
    clearVisualResult(); showPresentation('quick');
    followUp = null;
    const local = kind === 'read' && localOcrAvailable;
    const source = retryImage || (cameraStream ? (kind === 'read' ? visualFrame(1600) : visualFrame()) : photos.find(photo => photo.id === ocrPhotoId));
    if (!source) { status(cameraStream ? '画面还没准备好，请稍后再试。' : '请开启相机，或从相册选择一张照片。'); return; }
    const { id, label, data_url } = source;
    const image = { id, label, data_url };
    if (retryTurn !== null && desktopChat.retry(retryTurn)) quickChatTurn = retryTurn;
    else quickChatTurn = desktopChat.begin({ text: kind === 'read' ? '读出画面中的文字' : '帮我看一眼', images: [image] });
    const sample = !retryImage && kind === 'read' ? sampleCamera() : null;
    quickRetry = { kind, image };
    $('quick-retry').hidden = true;
    if (sample && sample.filter(value => value < 44).length / sample.length > 0.85) {
      quickRetry = null;
      showVisualResult(kind, image, { text: '', has_content: false, failure: '画面太暗。请移到亮处再读文字。' }, local, false);
      return;
    }
    const controller = new AbortController(); quickRequest = controller;
    status(kind === 'read' ? '正在读文字…' : '正在识别画面…');
    try {
      const data = local ? await api.localOCR(image.data_url, { signal: controller.signal }) : await api.visual(kind, image, { signal: controller.signal });
      if (quickRequest !== controller) return;
      quickRetry = null;
      const result = local ? { text: data.text || '', has_content: data.status !== 'no_text' && Boolean(data.text) } : data;
      showVisualResult(kind, image, result, local, true);
    } catch (error) {
      if (quickRequest === controller) showVisualResult(kind, image, { text: '', has_content: false, failure: `识别失败。${error.message || '请重试。'}` }, local, false);
    } finally {
      if (quickRequest === controller) quickRequest = null;
      renderActivity();
    }
  }
  function renderObservation(state, reason) {
    const toggle = $('observe-toggle');
    toggle.textContent = state === 'paused' ? '继续观察' : state === 'active' ? '观察中' : '自动观察';
    toggle.setAttribute('aria-pressed', String(state === 'active'));
    if (state === 'paused') toggle.setAttribute('data-paused', '');
    else toggle.removeAttribute('data-paused');
    if (scene === 'look' && ((state !== 'paused' && document.activeElement === toggle) ||
        (state === 'idle' && document.activeElement === $('observe-stop')))) $('more').focus({ preventScroll: true });
    $('observe-stop').hidden = state === 'idle';
    if (reason === 'start' || reason === 'resume') status('自动观察已开启，画面变化时会提醒。请站定后对准物品。');
    else if (reason === 'pause') status('已暂停观察。可完成手动操作后继续。');
    else if (reason === 'limit' || reason === 'timeout') {
      if (reason === 'timeout') stopSpeech();
      status('本轮观察已结束。可重新开启或看一眼。');
    } else if (reason === 'rate' || reason === 'error') {
      stopSpeech();
      status(reason === 'rate' ? '自动观察次数已用完。可以改用看一眼或稍后再试。' : '观察已停止。请检查网络，或使用看一眼。', true);
    }
  }
  async function startObservation() {
    if (scene !== 'look' || cameraPending || navigator.onLine === false) {
      if (navigator.onLine === false) status('网络已断开，自动观察需要联网。', true);
      return;
    }
    if (!cameraStream && !await openCamera()) return;
    if (scene !== 'look' || !cameraStream || document.visibilityState === 'hidden') return;
    cancelAll({ keepPhotos: true, keepCamera: true });
    followUp = null;
    if (observer.state === 'paused') observer.resume();
    else observer.start();
  }
  function permissionMessage(error, device) {
    if (error.name === 'PreviewTimeoutError') return '相机已打开，但没有收到可用画面。请点“开启相机”重试。';
    if (['NotAllowedError', 'SecurityError'].includes(error.name)) return `${device}权限未开启。请在浏览器地址栏的网站权限中允许${device}，再试一次；也可以${device === '相机' ? '上传照片' : '输入文字'}。`;
    if (error.name === 'NotFoundError') return `没有找到${device}。请连接设备，或${device === '相机' ? '上传照片' : '输入文字'}。`;
    if (error.name === 'NotReadableError') return `${device}可能被其他应用占用，请关闭占用它的应用后再试。`;
    return `${device}暂时无法使用，请重试，或${device === '相机' ? '上传照片' : '输入文字'}。`;
  }
  function renderCamera({ result, busy, error } = client.snapshot()) {
    renderLensRecovery();
    $('camera-welcome-title').textContent = scene === 'aid' ? '想选什么辅具？' : '想看什么，开口问我';
    $('camera-welcome-description').textContent = scene === 'aid' ? '先说你的需要，也可以拍下商品或包装。' : '对准物品、包装或文字，我来帮你看清楚。';
    const photo = photos.find(item => item.id === ocrPhotoId);
    const hasPreview = Boolean(cameraStream);
    const hasStill = Boolean(photo) && !hasPreview;
    document.body.classList.toggle('camera-active', hasPreview);
    document.body.classList.toggle('camera-pending', cameraPending);
    $('desktop-camera').hidden = scene === 'travel';
    $('desktop-camera-label').textContent = scene === 'aid' ? '拍商品' : '拍照';
    $('stop').setAttribute('aria-label', '停止录音和请求');
    $('quick-read').textContent = localOcrAvailable ? '本机读字' : '读文字';
    $('camera-home').hidden = scene === 'travel';
    $('camera-video').hidden = !hasPreview;
    const still = $('camera-still'); still.hidden = !hasStill;
    if (hasStill) { still.src = photo.data_url; still.alt = `已定格的${photo.label}`; }
    else { still.removeAttribute('src'); still.alt = ''; }
    $('close-camera').hidden = phoneLayout.matches && scene === 'look' || !hasPreview && !cameraPending;
    $('capture').hidden = !hasPreview;
    $('open-camera').hidden = hasPreview;
    const starting = cameraPending && cameraRetryTimer !== null;
    $('open-camera').disabled = starting || $('camera').disabled;
    $('open-camera').textContent = starting ? '正在开启相机…' : cameraPending ? '重新开启相机' : hasStill ? phoneLayout.matches && usesConversationView() ? '返回取景' : '再拍一张' : scene === 'aid' ? '拍商品' : '开启相机';
    $('read-current').hidden = !hasStill;
    $('read-current').textContent = localOcrAvailable ? '本机读字' : '联网读图';
    $('camera-cloud-help').hidden = !hasStill || localOcrAvailable;
    if (localOcrAvailable) $('read-current').removeAttribute('aria-describedby');
    else $('read-current').setAttribute('aria-describedby', 'camera-cloud-help');
    $('ask-current').hidden = !hasStill;
    $('ask-current').disabled = $('question').disabled;
    let indicator = result ? '最新回答' : '等待你的问题';
    if (busy) indicator = result ? '正在核对，下面保留上一次回答' : '正在核对你的信息';
    else if (result && (cameraPending || hasPreview)) indicator = '上一次回答，当前取景尚未定格';
    else if (result && (error || draftChanged)) indicator = '上一次回答，本次尚未更新';
    $('answer-indicator').textContent = indicator;
  }
  function cameraMessage(text, error = false) {
    $('camera-help').textContent = text;
    status(text, error);
  }
  function syncCameraLayout() {
    const inline = phoneLayout.matches;
    $('materials-panel').open = !inline;
    if ($('camera-surface').parentElement !== $('camera-home')) $('camera-home').append($('camera-surface'));
    $('camera-help').setAttribute('aria-live', 'off');
    $('camera-help').textContent = sceneHints[scene];
    updateVoiceHelp();
    showEditor(editorOpen);
    if (!recorder && !micPending) resetMicUI();
    renderCamera();
  }
  function updateVoiceHelp() {
    const mobile = phoneLayout.matches;
    $('voice-help').textContent = scene === 'travel'
      ? (mobile ? '按住说话，松手后发送这次提问。读屏和键盘可点一次开始，再点一次发送。' : '点麦克风开始说话，再点一次发送这次提问。')
      : mobile ? '按住说话，松开结束。读屏和键盘可激活主麦克风开始和结束录音。录音会联网转写，取景时只上传结束时的一帧。' : '点按开始和结束录音，联网转写后可修改再发送。取景时会附上结束录音时的一帧。';
  }
  function acquirePreview(isCurrent) {
    const media = navigator.mediaDevices;
    if (!cameraCapture) return media.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    return cameraCapture.acquireCamera({ getUserMedia: constraints => media.getUserMedia(constraints),
      enumerateDevices: () => media.enumerateDevices?.() || [],
      getSupportedConstraints: () => media.getSupportedConstraints?.() || {}, isCurrent });
  }
  async function configureCamera(stream) {
    if (cameraCapture) { await (cameraCapture.configurePreview || cameraCapture.resetZoom)(stream, () => cameraStream === stream); return; }
    const track = stream.getVideoTracks?.()[0];
    try {
      const zoom = track?.getCapabilities?.().zoom;
      if (cameraStream === stream && zoom?.min <= 1 && zoom.max >= 1 && track.getSettings?.().zoom > 1) {
        await track.applyConstraints?.({ advanced: [{ zoom: 1 }] });
      }
    } catch (_) { /* Optional camera controls must not prevent capture. */ }
  }
  function canAutoCamera() {
    return phoneLayout.matches && usesConversationView() && document.visibilityState === 'visible' && !autoCameraBlocked
      && !photos.length && !preparingPhotos && !filePickerOpen && !editorOpen && !$('question').value.trim() && !followUp
      && !recordingTurn && !micPending && !asrController && !asrRecording && !quickRequest && !ocrController
      && (scene === 'aid' && realtime.active || !speechController && !client.snapshot().busy && !realtime.active);
  }
  function maybeAutoCamera() {
    if (scene === 'look' && !cameraPending && !cameraStream && canAutoCamera()) openCamera({ automatic: true });
  }
  function lensRecoveryState() {
    if (cameraStream && !cameraPending && canAutoCamera() && observer.state === 'idle') return cameraCapture?.lensStatus?.(cameraStream);
  }
  function renderLensRecovery() {
    const lens = lensRecoveryState();
    $('recheck-tele').hidden = lens !== 'tele';
    $('more-recheck-lens').hidden = lens !== 'unconfirmed';
  }
  function recheckLens() {
    const lens = lensRecoveryState();
    if (lens !== 'tele' && lens !== 'unconfirmed') return;
    if ($('more-dialog').open) $('more-dialog').close();
    $('more').focus({ preventScroll: true });
    closeCamera({ keepRealtime: scene === 'aid' });
    openCamera({ automatic: true });
  }
  function finishCameraWait() {
    clearTimeout(cameraRetryTimer); cameraRetryTimer = null; cameraPending = false;
  }
  async function playFirstFrame(video) {
    let timer, check;
    try {
      await new Promise((resolve, reject) => {
        check = () => {
          if (!video.paused && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) resolve();
        };
        video.addEventListener('loadeddata', check);
        video.addEventListener('playing', check);
        timer = setTimeout(() => reject(new DOMException('No camera frame', 'PreviewTimeoutError')), 8000);
        Promise.resolve(video.play()).then(check, reject);
      });
    } finally {
      clearTimeout(timer);
      video.removeEventListener('loadeddata', check);
      video.removeEventListener('playing', check);
    }
  }
  async function openCamera({ automatic = false } = {}) {
    if (scene === 'travel' || (realtime.active && scene !== 'aid') || cameraStream || cameraPending && (automatic || cameraRetryTimer !== null)) return;
    if (automatic) { if (!canAutoCamera()) return; }
    else { autoCameraBlocked = false; cancelAll({ keepRealtime: scene === 'aid' && realtime.active }); }
    if (!navigator.mediaDevices?.getUserMedia) { autoCameraBlocked = true; cameraMessage('此浏览器无法打开相机。请通过 HTTPS 打开，或改用相册。', true); return; }
    const generation = cameraGeneration, attempt = ++cameraAttempt;
    let slowStatus;
    cameraPending = true;
    // Keep a late permission grant usable until the user actually chooses to retry.
    cameraRetryTimer = setTimeout(() => {
      if (generation !== cameraGeneration || !cameraPending) return;
      cameraRetryTimer = null; renderCamera();
      if (!automatic || canAutoCamera()) {
        cameraMessage('相机还没有返回画面。如果有授权弹窗，请点允许；也可以点“重新开启相机”。', true);
        slowStatus = statusRevision;
      }
    }, 12000);
    renderCamera();
    const waiting = '正在开启相机。如果浏览器询问权限，请点允许。';
    if (automatic) $('camera-help').textContent = waiting;
    else cameraMessage(waiting);
    try {
      const stream = await acquirePreview(() => generation === cameraGeneration && (!automatic || canAutoCamera()));
      if (generation !== cameraGeneration || automatic && !canAutoCamera()) {
        stream.getTracks().forEach(track => track.stop());
        if (generation === cameraGeneration) { finishCameraWait(); renderCamera(); }
        return;
      }
      finishCameraWait(); cameraStream = stream; $('camera-video').srcObject = stream; renderCamera();
      if (slowStatus === statusRevision) status('');
      for (const track of stream.getTracks()) track.addEventListener?.('ended', () => {
        if (cameraStream !== stream) return;
        autoCameraBlocked = true; closeCamera({ keepRealtime: scene === 'aid' }); cameraMessage('相机已断开。请重新开启或从相册选择照片。', true);
      });
      await playFirstFrame($('camera-video'));
      if (generation !== cameraGeneration || cameraStream !== stream) return;
      await configureCamera(stream);
      if (generation === cameraGeneration) {
        $('capture').disabled = false;
        const ready = scene === 'aid' ? '相机已开启，给我看看辅具或包装，也可以先说说你的需要。' : '相机已开启';
        if (recordingTurn) $('camera-help').textContent = ready;
        else {
          if (!automatic && (!phoneLayout.matches || document.activeElement === $('open-camera') || document.activeElement === document.body)) {
            $(scene === 'look' ? 'quick-describe' : 'capture').focus({ preventScroll: true });
          }
          if (usesConversationView()) { $('camera-help').textContent = ready; $('camera-ready-status').textContent = ready; if (!automatic) status(''); }
          else cameraMessage(ready);
        }
        return true;
      }
    } catch (error) {
      if (error.name === 'AbortError' && (!cameraStream || generation !== cameraGeneration)) {
        if (generation === cameraGeneration) { finishCameraWait(); renderCamera(); }
        return;
      }
      if (attempt === cameraAttempt && ['NotAllowedError', 'SecurityError'].includes(error.name)) autoCameraBlocked = true;
      if (generation !== cameraGeneration) return;
      finishCameraWait(); autoCameraBlocked = true;
      cameraStream?.getTracks().forEach(track => track.stop()); cameraStream = null;
      $('camera-video').srcObject = null; renderCamera();
      if (!automatic) $(!phoneLayout.matches ? 'desktop-camera' : 'open-camera').focus();
      cameraMessage(permissionMessage(error, '相机'), true);
    }
  }
  function reviewTranscript(text, photoText) {
    const model = /\b(snow|luna)\s*([0-9]+(?:[.-][0-9]+)?|[零〇一二两三四五六七八九十百]+)(?![a-z0-9零〇一二两三四五六七八九十百]|[.-]\d)/gi;
    const code = number => ({ 十二: '12', 六: '6' }[number] || number);
    const modelCodes = value => new Set(Array.from(value.matchAll(model), ([, family, number]) => `${family.toLowerCase()} ${code(number)}`));
    const spoken = modelCodes(text); const visible = modelCodes(photoText);
    const conflict = visible.size > 0 && [...spoken].some(key => !visible.has(key));
    if (conflict) return { conflict };
    const catalog = { 'snow 12': 'Snow 12', 'luna 6': 'Luna 6' };
    const ambiguous = [...spoken].some(key => !catalog[key]);
    if (ambiguous) return { conflict: true };
    let suggestion = text.replace(model, (match, family, number) => catalog[`${family.toLowerCase()} ${code(number)}`] || match);
    if (spoken.size || photoText.includes('助视器')) suggestion = suggestion.replace(/注释器/g, '助视器');
    return { suggestion: suggestion !== text ? suggestion : '', needsReview: suggestion.includes('注释器'), conflict: false };
  }
  function renderVoiceReview() {
    const unedited = Boolean(voiceOriginal) && $('question').value === voicePrefix + voiceOriginal;
    const { suggestion, conflict, needsReview } = unedited ? reviewTranscript(voiceOriginal, voiceEvidence()) : {};
    $('voice-review').hidden = !voiceOriginal;
    $('voice-original').textContent = voiceOriginal;
    $('voice-suggestion').hidden = !suggestion && !conflict && !needsReview;
    $('voice-suggestion-text').textContent = conflict ? '这个型号需要核对。请查看原始转写和照片，或重新说一遍型号。' : suggestion ? `建议转写为「${suggestion}」。请核对后选择是否采用。` : needsReview ? '可能有词听错，请核对后再发送。' : '';
    $('apply-suggestion').hidden = !suggestion;
    $('restore-transcript').hidden = !voiceOriginal || unedited;
  }
  function voiceEvidence() { return voiceFrame ? (voiceFrame === followUp?.image ? followUp.text : '') : ocrText; }
  function renderPhotos() {
    if (pendingRealtimeFrame && photos.length < 4) {
      const frame = pendingRealtimeFrame; pendingRealtimeFrame = null; addPhoto(frame.data_url); return;
    }
    $('pending-realtime-note').hidden = !pendingRealtimeFrame;
    $('photos').replaceChildren();
    document.body.classList.toggle('has-photos', Boolean(photos.length));
    $('photo-count').textContent = photos.length ? `${photos.length} / 4 张，随任务保留` : '最多 4 张';
    for (const photo of photos) {
      const item = node('div', 'photo-item'); const img = node('img'); img.src = photo.data_url; img.alt = `${photo.label}，第 ${photo.revision} 版`;
      const label = node('label', '', `照片名称 · 第 ${photo.revision} 版`); label.htmlFor = `label-${photo.id}`;
      const input = node('input'); input.id = label.htmlFor; input.value = photo.label; input.maxLength = 80;
      input.addEventListener('input', () => { edited(); photo.label = input.value.trim() || '未命名照片'; img.alt = `${photo.label}，第 ${photo.revision} 版`; renderOcrPhotoOptions(); });
      const actions = node('div', 'photo-buttons');
      const replace = node('button', 'quiet-button', '替换照片'); replace.type = 'button'; replace.setAttribute('aria-label', `替换${photo.label}`);
      replace.addEventListener('click', () => openPhotoPicker(photo.id));
      const remove = node('button', 'quiet-button', '移除'); remove.type = 'button'; remove.setAttribute('aria-label', `移除${photo.label}`);
      remove.addEventListener('click', () => { cancelAll(); edited(); photos = photos.filter(p => p.id !== photo.id); renderPhotos(); if (phoneLayout.matches && !editorOpen) $('upload').focus(); else focusQuestion(); });
      actions.append(replace, remove); item.append(img, label, input, actions); $('photos').append(item);
    }
    if (!photos.some(photo => photo.id === ocrPhotoId)) selectOcrPhoto(photos[photos.length - 1]?.id || null);
    renderOcrPhotoOptions();
    renderComposer();
  }
  function renderOcrPhotoOptions() {
    const select = $('ocr-photo');
    select.replaceChildren(...photos.map(photo => {
      const option = node('option', '', photo.label); option.value = photo.id;
      return option;
    }));
    select.value = ocrPhotoId || '';
  }
  function addPhoto(dataUrl, replaceId) {
    followUp = null;
    voiceFrame = null;
    const old = photos.find(photo => photo.id === replaceId);
    if (old) { old.data_url = dataUrl; old.revision++; }
    else if (photos.length < 4) { photoCounter++; photos.push({ id: `photo-${photoCounter}`, data_url: dataUrl, label: `照片 ${photoCounter}`, revision: 1 }); }
    selectOcrPhoto(old?.id || photos[photos.length - 1].id, Boolean(old));
    renderPhotos();
  }
  function imageData(file) {
    return new Promise((resolve, reject) => {
      const image = new Image(); const url = URL.createObjectURL(file);
      image.onload = () => {
        URL.revokeObjectURL(url);
        try {
          const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
          const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height); resolve(canvas.toDataURL('image/jpeg', 0.86));
        } catch (_) { reject(new Error('照片无法读取，请换一张 JPG、PNG 或 WebP 照片。')); }
      };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('照片无法读取，请换一张 JPG、PNG 或 WebP 照片。')); }; image.src = url;
    });
  }
  function openPhotoPicker(replaceId = null) {
    filePickerOpen = true; closeCamera({ keepRealtime: scene === 'aid' }); replacementId = replaceId;
    $('photo-files').multiple = !replaceId; $('photo-files').click();
  }
  async function uploadFiles() {
    filePickerOpen = false;
    const files = [...$('photo-files').files]; $('photo-files').value = '';
    const replaceId = replacementId; replacementId = null;
    if (!files.length) { maybeAutoCamera(); return; }
    const replaceLook = phoneLayout.matches && scene === 'look' && !replaceId;
    const available = replaceId ? 1 : replaceLook ? 4 : 4 - photos.length;
    if (files.length > available) { status(`最多保留 4 张照片，这次只能添加 ${available} 张。请重新选择。`, true); return; }
    draftChanged = true; cancelAll({ keepRealtime: scene === 'aid' && realtime.active }); showPresentation('none'); const generation = photoGeneration;
    preparingPhotos = true; render(client.snapshot()); status('正在读取照片…');
    try {
      const loaded = [];
      for (const file of files) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 照片。');
        if (file.size > 15 * 1024 * 1024) throw new Error('单张照片不能超过 15 MB，请选择较小的照片。');
        loaded.push(await imageData(file)); if (generation !== photoGeneration) return;
      }
      if (replaceLook) {
        if (desktopChat.hasMessages) desktopChat.separate('已切换新图片');
        pendingRealtimeFrame = null; photos = []; ocrPhotoId = null;
        if ($('question').value === realtimeDraft) { $('question').value = ''; showEditor(false); }
        realtimeDraft = ''; client.newTask();
      }
      for (const url of loaded) addPhoto(url, replaceId);
      status(phoneLayout.matches && scene === 'look' ? '照片已添加，可以直接问。' : `${loaded.length > 1 ? `已添加 ${loaded.length} 张照片` : '照片已添加'}。可以${localOcrAvailable ? '本机读字' : '联网读图'}，或${phoneLayout.matches ? '按住说话、点“文字”提问。' : '发送问题。'}`);
    } catch (error) { if (generation === photoGeneration) status(error.message, true); }
    finally { if (generation === photoGeneration) { preparingPhotos = false; render(client.snapshot()); } }
  }
  function showDialog(dialog) { dialog._returnFocus = document.activeElement; dialog.showModal(); }
  for (const dialog of [$('camera-dialog'), $('settings-dialog'), $('observe-consent'), $('realtime-consent'), $('more-dialog'), $('chat-image-dialog'), $('travel-sources-dialog'), $('answer-dialog'), $('saved-dialog')]) {
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const items = [...dialog.querySelectorAll('button:not(:disabled), input, select, textarea, a[href], summary')].filter(element => element.getClientRects().length && !element.hidden);
      if (!items.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      if (dialog === $('camera-dialog')) closeCamera();
      if (dialog === $('more-dialog')) $('more').setAttribute('aria-expanded', 'false');
      dialog._returnFocus?.focus({ preventScroll: true });
    });
    dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
  }
  function applyPreferences() {
    document.body.classList.toggle('large-text', prefs.font !== 'normal');
    document.documentElement.style.setProperty('--font-scale', { normal: 1, large: 1.16, largest: 1.32 }[prefs.font]);
    $('font-size').value = prefs.font; $('speech-rate').value = prefs.rate; $('auto-speak').checked = prefs.autoSpeak;
  }
  function updatePreferences() {
    stopSpeech(); prefs = savePreferences(storage, { font: $('font-size').value, rate: Number($('speech-rate').value), autoSpeak: $('auto-speak').checked });
    applyPreferences(); $('settings-status').textContent = '阅读与语音偏好已更新。';
  }
  async function checkHealth(announce = false) {
    const generation = ++healthGeneration; const revision = statusRevision;
    $('health-status').textContent = '正在检查服务连接…';
    const reportUnavailable = message => {
      if (generation !== healthGeneration) return;
      $('health-status').textContent = message;
      const current = client.snapshot();
      if (announce && revision === statusRevision && !current.busy && !current.error) status(message, true);
    };
    try {
      const data = await api.health();
      if (generation !== healthGeneration) return;
      localOcrAvailable = data.local_ocr !== false;
      $('ocr-title').textContent = localOcrAvailable ? '本机读字' : '联网读图';
      $('read-local').textContent = localOcrAvailable ? '本机读字' : '联网读图';
      $('ocr-help').textContent = localOcrAvailable ? '在运行看见服务的设备上识别文字。识别原文和本地语音无需调用云端模型。' : '点击后会将当前照片和任务中的其他照片发送给云端，优先读出所选照片的文字。输入框里未发送的文字会保留。';
      renderCamera();
      if (data.ok) $('health-status').textContent = '服务连接正常。';
      else reportUnavailable(`云端服务尚未就绪。${localOcrAvailable ? '仍可尝试本机读字。' : ''}请稍后重试或联系服务提供者。`);
    } catch (_) { reportUnavailable('暂时无法连接服务。请检查网络后重试，或联系提供此页面的人。'); }
  }
  function saveScene() {
    const visual = presentation === 'quick' && !$('quick-result').hidden ? {
      result: quickResult, retry: quickRetry, turn: quickChatTurn,
      message: quickResult ? '' : $('quick-result-text').textContent,
    } : null;
    return { task: client.saveSession(), chat: desktopChat.saveSession(), photos, photoCounter,
      question: $('question').value, reuseAid: $('reuse-aid').checked, editorOpen,
      ocrPhotoId, ocrText, voiceOriginal, voicePrefix, voiceFrame, followUp, pendingRealtimeFrame,
      realtimeDraft, draftChanged, retryChatTurn, keepDraftOnRetry, visual, aidVoiceWelcomed };
  }
  function restoreScene(saved) {
    pendingAidReference = null;
    photos = saved?.photos ?? []; photoCounter = saved?.photoCounter ?? 0;
    replacementId = null; filePickerOpen = false;
    ocrPhotoId = saved?.ocrPhotoId ?? null; ocrText = saved?.ocrText ?? ''; ocrStatus('');
    voiceOriginal = saved?.voiceOriginal ?? ''; voicePrefix = saved?.voicePrefix ?? ''; voiceFrame = saved?.voiceFrame ?? null;
    followUp = saved?.followUp ?? null; pendingRealtimeFrame = saved?.pendingRealtimeFrame ?? null;
    realtimeDraft = saved?.realtimeDraft ?? ''; realtimeQuestion = ''; realtimeFrame = null; realtimeTurnId = null;
    draftChanged = saved?.draftChanged ?? false; retryChatTurn = saved?.retryChatTurn ?? null;
    keepDraftOnRetry = saved?.keepDraftOnRetry ?? false; aidVoiceWelcomed = saved?.aidVoiceWelcomed ?? false;
    speechCache = null; document.body.classList.toggle('materials-open', false);
    $('question').value = saved?.question ?? ''; $('reuse-aid').checked = saved?.reuseAid ?? false;
    showEditor(saved?.editorOpen ?? false);
    clearVisualResult(); desktopChat.restoreSession(saved?.chat);
    presentation = saved?.visual ? 'quick' : saved?.task.result || saved?.task.error ? 'task' : 'none';
    document.body.setAttribute('data-presentation', presentation);
    client.restoreSession(saved?.task); renderPhotos(); renderVoiceReview();
    if (saved?.visual) {
      const visual = saved.visual;
      quickResult = visual.result; quickRetry = visual.retry; quickChatTurn = visual.turn;
      renderVisualSummary(quickResult?.kind ?? quickRetry?.kind, quickResult?.text ?? '', visual.message, Boolean(quickRetry));
    }
    $('save-status').textContent = '';
  }
  function resetTask() {
    cancelAll();
    if (scene === 'travel') travelGuide?.reset();
    restoreScene(null);
  }
  function knownProducts() {
    return [...new Set((client.snapshot().state?.facts || []).filter(fact => fact.key === 'product_model').map(fact => String(fact.value).trim()).filter(Boolean))];
  }
  function changeScene(next, { autoCamera = true } = {}) {
    if (next === scene) return;
    $('scene-announcement').textContent = '';
    sceneSessions.set(scene, saveScene());
    cancelAll();
    scene = next;
    updateVoiceHelp();
    $('travel-guide').hidden = next !== 'travel';
    document.body.setAttribute('data-scene', next);
    for (const key of Object.keys(sceneHints)) $(`scene-${key}`).setAttribute('aria-pressed', String(scene === key));
    $('camera').hidden = scene === 'travel'; $('camera-help').textContent = sceneHints[scene];
    $('question').placeholder = scene === 'aid' ? '想买什么，或想了解这件辅具的什么？' : '请输入消息…';
    aidVoiceStatus('');
    $('realtime-toggle').textContent = scene === 'aid' ? '连续聊' : '实时互动';
    restoreScene(sceneSessions.get(next)); sceneSessions.delete(next);
    status('');
    if (phoneLayout.matches) $(scene === 'aid' ? 'realtime-toggle' : `scene-${scene}`).focus({ preventScroll: true });
    if (autoCamera) maybeAutoCamera();
  }
  function askCurrentPhoto() {
    if (!ocrPhotoId) return;
    cancelAll({ keepPhotos: true }); focusQuestion();
    status('可以输入问题或说话。发送时会优先核对当前照片。');
  }
  function readCurrentPhoto() {
    if ($('read-local').disabled) return;
    if (localOcrAvailable) readLocal();
    else send('turn', '请按顺序读出当前所选照片里清楚可辨的文字原文。看不清时请提示重拍，不猜测。', { preserveDraft: true });
  }
  function chooseQuestion(text) {
    const draft = $('question').value.trim();
    if (draft && draft !== text && !window.confirm('使用这条问题会替换当前未发送的文字，继续吗？')) return;
    $('question').value = text;
    edited(); focusQuestion();
    status('问题已填好，可以修改后发送，也可以直接说。');
  }
  async function loadExample(text, imagePath, label) {
    if (preparingPhotos || photos.length || client.snapshot().state || $('question').value.trim()) return;
    chooseQuestion(text);
    if (!imagePath) return;
    cancelAll({ keepCamera: true });
    const generation = photoGeneration;
    preparingPhotos = true; render(client.snapshot()); status('正在载入示例图片…');
    try {
      const response = await fetch(imagePath);
      if (!response.ok) throw new Error('示例图片暂时无法加载。问题已保留，可以自己选图或清空问题后重试。');
      const dataUrl = await imageData(await response.blob());
      if (generation !== photoGeneration) return;
      addPhoto(dataUrl);
      photos[photos.length - 1].label = label;
      renderPhotos();
      status('示例图片和问题已准备好。可以修改后发送。');
    } catch (error) {
      if (generation === photoGeneration) status(error.message || '示例图片无法读取，请选一张自己的照片。', true);
    } finally {
      if (generation === photoGeneration) { preparingPhotos = false; render(client.snapshot()); }
    }
  }
  function showTravelDraft() {
    client.cancel();
    status('请直接选择需要的出行帮助，或重新说出你的问题。');
    travelGuide.focus();
  }
  function downloadResult(value) {
    const blob = new Blob(['\uFEFF', SecondSightSaved.toText(value)], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = `看见核对结果-${value.saved_at.slice(0, 10)}.txt`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function showSavedResult(id) {
    selectedSaved = savedResults.get(id); if (!selectedSaved) return;
    $('saved-detail').hidden = false;
    $('saved-detail-title').textContent = selectedSaved.title;
    $('saved-detail-time').textContent = `保存于 ${SecondSightSaved.formatTime(selectedSaved.saved_at)}`;
    const body = $('saved-detail-body'); body.replaceChildren();
    const appendList = (parent, label, values) => {
      if (!values.length) return;
      parent.append(node('h4', '', label)); const list = node('ul', 'plain-list');
      for (const value of values) list.append(node('li', '', value)); parent.append(list);
    };
    const appendResult = (parent, result) => {
      parent.append(node('p', 'saved-text', result.answer));
      appendList(parent, '待确认', result.missing); appendList(parent, '下一步', result.next_steps); appendList(parent, '适用条件与提醒', result.warnings);
      if (result.evaluated_at) parent.append(node('p', 'small-note', `规则核对时间：${SecondSightSaved.formatTime(result.evaluated_at)}`));
    };
    if (selectedSaved.legs.length) {
      for (const [index, leg] of selectedSaved.legs.entries()) {
        const section = node('section', 'saved-leg');
        section.append(node('h4', '', `第 ${index + 1} 段 · ${leg.mode === 'rail' ? '铁路' : '航空'}`)); appendResult(section, leg.result);
        const conditions = node('details', 'saved-conditions'); conditions.append(node('summary', '', '本段已确认条件'), node('p', 'saved-text', SecondSightJourney.describeLeg(leg, index)));
        section.append(conditions); body.append(section);
      }
      appendList(body, '整体待确认', selectedSaved.missing.filter(value => !selectedSaved.legs.some(leg => leg.result.missing.includes(value))));
      appendList(body, '整体提醒', selectedSaved.warnings.filter(value => !selectedSaved.legs.some(leg => leg.result.warnings.includes(value))));
    } else appendResult(body, selectedSaved.result);
    if (selectedSaved.confirmed_inputs.facts.length) {
      const conditions = node('details', 'saved-conditions'); conditions.append(node('summary', '', '已确认条件'));
      for (const fact of selectedSaved.confirmed_inputs.facts) conditions.append(node('p', 'saved-text', `${fact.subject} ${fact.key}：${fact.value} ${fact.unit}`.trim()));
      body.append(conditions);
    }
    const sources = [...new Map(selectedSaved.sources.map(source => [JSON.stringify(source), source])).values()];
    if (sources.length) {
      const details = node('details', 'saved-sources'); details.append(node('summary', '', `来源与核验日期（${sources.length}）`));
      for (const source of sources) details.append(SecondSightSources.createCard(document, source, { heading: 4, className: 'saved-source' }));
      body.append(details);
    }
    $('saved-detail').focus(); $('saved-detail').scrollIntoView?.({ block: 'start' });
  }
  function renderSaved() {
    $('saved-list').replaceChildren(); $('saved-status').textContent = savedResults.error();
    const items = savedResults.list();
    if (!items.length) $('saved-list').append(node('p', 'help-text', '还没有保存的清单。辅具或出行核对后，可在“结果选项”中保存。'));
    for (const item of items) {
      const row = node('article', 'saved-row'); row.append(node('h3', '', item.title), node('p', 'small-note', `保存于 ${SecondSightSaved.formatTime(item.saved_at)}`));
      const view = node('button', 'outline-button', '查看结果'); view.type = 'button'; view.setAttribute('aria-label', `查看${item.title}`); view.addEventListener('click', () => showSavedResult(item.id));
      const remove = node('button', 'quiet-button', '删除这份'); remove.type = 'button'; remove.setAttribute('aria-label', `删除${item.title}`);
      remove.addEventListener('click', () => {
        if (savedResults.remove(item.id)) { if (selectedSaved?.id === item.id) { selectedSaved = null; $('saved-detail').hidden = true; } renderSaved(); $('saved-status').textContent = '已删除这份保存结果。'; $('saved-list').tabIndex = -1; $('saved-list').focus(); }
        else $('saved-status').textContent = savedResults.error();
      });
      row.append(view, remove); $('saved-list').append(row);
    }
  }
  async function recheckSaved() {
    if (!selectedSaved) return;
    const inputs = SecondSightSaved.recheckInputs(selectedSaved);
    $('saved-dialog').close();
    changeScene(inputs.legs.length || inputs.domain === 'travel' ? 'travel' : inputs.domain === 'aid' ? 'aid' : 'look', { autoCamera: false });
    resetTask();
    if (inputs.travel_info) {
      travelGuide.restoreSelection(inputs.travel_info);
      await queryTravelInfo(inputs.travel_info, inputs.goal);
      return;
    }
    if (inputs.legs.length) {
      // Historical itinerary records remain readable; rechecking returns to transport topics only.
      travelGuide.selectMode(inputs.legs[0].mode);
      status('已打开对应出行方式。请选择现在需要的帮助；旧记录中的日期和行程没有用于本次查询。');
      return;
    }
    $('question').value = [inputs.goal, ...inputs.facts.map(fact => `${fact.subject} ${fact.key}：${fact.value} ${fact.unit}`.trim())].filter(Boolean).join('\n');
    edited(); focusQuestion(); status('已新建对话。请确认或修改上次条件，再发送重新核对；旧结果未作为当前依据。');
  }
  function cancelTravelQuery() {
    cancelAll();
    if (activeChatTurn !== null) desktopChat.cancel(activeChatTurn);
    activeChatTurn = null; retryChatTurn = null; desktopChat.disableRetry();
    draftChanged = true; status('');
  }
  async function queryTravelInfo(travel_info, label) {
    cancelTravelQuery(); showPresentation('task'); draftChanged = false;
    if (client.snapshot().state?.status === 'ended') client.newTask();
    const chatTurn = desktopChat.begin({ text: label, images: [] }); activeChatTurn = chatTurn;
    const response = await client.submit({ action: 'travel_info', travel_info, text: label });
    if (activeChatTurn !== chatTurn) return;
    finishChatTurn(chatTurn, response); if (!response) return;
    status('准备事项已更新。可以重听回答，或查看办理步骤与来源。');
    presentAnswer(response, prefs.autoSpeak);
    if (!phoneLayout.matches && !prefs.autoSpeak) {
      $('desktop-chat').tabIndex = -1; $('desktop-chat').focus();
    }
  }
  const sourceCatalog = SecondSightSources.createCatalog({ container: $('travel-sources-content'), status: $('travel-sources-status'), modes: SecondSightTravelGuide.modes, load: options => api.travelSources(options) });
  $('close-travel-sources').addEventListener('click', () => $('travel-sources-dialog').close());
  $('travel-sources-dialog').addEventListener('close', () => sourceCatalog.close());
  travelGuide = SecondSightTravelGuide.createUI({ container: $('travel-guide'),
    onNavigate: cancelTravelQuery, onQuery: queryTravelInfo,
    onSources: mode => { stopSpeech(); showDialog($('travel-sources-dialog')); sourceCatalog.open(mode); $('close-travel-sources').focus({ preventScroll: true }); } });
  $('save-result').addEventListener('click', () => {
    const snapshot = client.snapshot(); if (!snapshot.result || snapshot.travelDraft || snapshot.busy) return;
    const value = SecondSightSaved.project(snapshot.result);
    $('save-status').textContent = savedResults.save(value) ? '已保存在此浏览器，可从“更多 → 保存的清单”查看。' : savedResults.error();
  });
  $('export-result').addEventListener('click', () => { const value = client.snapshot().result; if (value) downloadResult(SecondSightSaved.project(value)); });
  $('open-saved').addEventListener('click', () => {
    const menu = $('more-dialog');
    const returnFocus = menu.open || phoneLayout.matches ? $('more') : document.activeElement;
    menu._returnFocus = null; menu.close();
    stopSpeech(); renderSaved(); showDialog($('saved-dialog')); $('saved-dialog')._returnFocus = returnFocus;
  });
  $('desktop-open-saved').addEventListener('click', () => $('open-saved').click());
  $('close-saved').addEventListener('click', () => $('saved-dialog').close());
  $('saved-export').addEventListener('click', () => { if (selectedSaved) downloadResult(selectedSaved); });
  $('saved-recheck').addEventListener('click', recheckSaved);
  const examples = [
    ['example-look-find', '请看看这张图，遥控器在哪里？用周围物品说明位置。', 'scenes/s2-sofa-remote.jpg', '找物示例（AI 生成图片）'],
    ['example-look-read', '请读出这页说明里的文字，再用中文告诉我它主要说了什么。看不清的地方不要猜。', 'examples/snow12-versions.png', 'Snow 12 厂家手册第18页'],
    ['example-aid-device', '我在考虑买这款 Snow 12，在家看纸质书，看累了希望听朗读。这台买来就能把文字读给我听吗？', 'examples/snow12-device.webp', 'Snow 12 厂家场景图（非店铺所选套餐）'],
    ['example-aid-manual', '这页 Snow 12 说明中的不同版本有什么区别？朗读功能是否需要激活，还需要问卖家哪些信息？', 'examples/snow12-versions.png', 'Snow 12 厂家手册第18页'],

  ];
  for (const [id, text, imagePath, label] of examples) $(id)?.addEventListener('click', () => loadExample(text, imagePath, label));
  function checkAidConfiguration() {
    if (scene !== 'aid' || preparingPhotos || client.snapshot().busy) return;
    if (cameraStream) {
      if (photos.length >= 4) { status('已保留 4 张资料，请先移除一张或直接提问。', true); return; }
      const frame = cameraFrame();
      if (!frame) { status('相机画面还没就绪，请稍后再试。', true); return; }
      addPhoto(frame);
    }
    if (!photos.length) { status('先拍商品的型号与已选套餐，或从相册选一张商品图。'); return; }
    send('turn', '这款辅具的已选套餐包含哪些功能？文字朗读是否需要另外开通？请核对图片并告诉我该怎么问卖家。', { preserveDraft: true, revealAnswer: true });
  }
  $('aid-start-camera')?.addEventListener('click', openCamera);
  for (const id of ['aid-start-upload', 'aid-add-photo']) $(id)?.addEventListener('click', () => $('upload').click());
  $('aid-check-config')?.addEventListener('click', checkAidConfiguration);
  $('aid-compare')?.addEventListener('click', () => { const products = knownProducts(); if (products.length === 2) chooseQuestion(`请对比 ${products.join(' 和 ')} 的功能、重量和使用条件，告诉我还需要向卖家确认什么。`); });
  $('example-travel-24')?.addEventListener('click', () => travelGuide.selectMode('rail'));
  $('example-travel-4')?.addEventListener('click', () => travelGuide.selectMode('air'));
  $('realtime-toggle').addEventListener('click', () => {
    if (scene === 'aid' && !realtime.active) { startRealtime(); return; }
    if (realtime.active) { realtime.stop({ keepCamera: true }); status(scene === 'aid' ? '已暂停倾听，麦克风已关闭。' : '实时互动已结束，麦克风已关闭。'); }
    else {
      $('realtime-description').textContent = scene === 'travel' ? '连接后，麦克风会持续收音并联网处理。直接说话就能提问，也能打断回答；点击结束或离开页面会停止。本场景不发送相机画面。' : '连接后，麦克风会持续收音，相机画面会持续联网处理。直接说话就能提问，也能打断回答；点击结束或离开页面会停止。请站定使用，不用于判断道路是否安全。';
      showDialog($('realtime-consent'));
    }
  });
  $('realtime-cancel').addEventListener('click', () => $('realtime-consent').close());
  $('realtime-confirm').addEventListener('click', () => { $('realtime-consent').close(); startRealtime(); });
  $('realtime-end').addEventListener('click', () => { realtime.stop({ keepCamera: true }); status('实时互动已结束，麦克风已关闭。相机仍可继续使用。'); $('realtime-toggle').focus({ preventScroll: true }); });
  function interruptRealtime() {
    if (scene === 'aid') {
      aidVoiceTurn++; client.cancel();
      if (activeChatTurn !== null) desktopChat.cancel(activeChatTurn);
      activeChatTurn = null;
    }
    cancelLabelCheck(); realtime.interrupt(); stopSpeech();
    if (realtimeChatTurn !== null) desktopChat.cancel(realtimeChatTurn);
    realtimeChatTurn = null;
  }
  $('realtime-interrupt').addEventListener('click', interruptRealtime);
  $('realtime-replay').addEventListener('click', () => {
    if ($('realtime-answer').textContent) {
      realtime.interrupt();
      speak($('realtime-answer').textContent, { control: $('realtime-replay'), quiet: true, preferLocal: true, keepRealtime: true, stillCurrent: () => realtime.active });
    }
  });
  $('realtime-play').addEventListener('click', () => { $('realtime-play').hidden = true; realtime.resumeAudio(); });
  $('realtime-handoff').addEventListener('click', handoffRealtime);
  $('dock-more')?.addEventListener('click', () => $('more').click());
  $('task-form').addEventListener('submit', event => { event.preventDefault(); if (!composing) send('turn', undefined, { fromEditor: true }); });
  $('question').addEventListener('input', edited); $('reuse-aid').addEventListener('change', edited);
  $('question').addEventListener('compositionstart', () => { composing = true; });
  $('question').addEventListener('compositionend', () => { composing = false; renderComposer(); });
  $('question').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || composing || event.keyCode === 229) return;
    event.preventDefault();
    if (!$('send').hidden && !$('send').disabled) send('turn', undefined, { fromEditor: true });
  });
  $('close-editor').addEventListener('click', () => { showEditor(false); $('question').blur?.(); $('mic').focus({ preventScroll: true }); });
  $('composer-mic').addEventListener('click', () => { $('question').blur?.(); toggleRecording('editor'); });
  $('attachment-summary').addEventListener('click', openMaterials);
  $('desktop-attachment').addEventListener('click', openMaterials);
  $('type-question').addEventListener('click', () => { cancelAll({ keepPhotos: true, keepCamera: true }); focusQuestion(); });
  $('stop').addEventListener('click', () => { cancelAll({ keepCamera: true }); status('已停止录音、请求与朗读。当前任务仍保留。'); });
  $('stop-speech').addEventListener('click', () => { observer.mute(); stopSpeech(); status('已停止朗读，回答仍保留。'); });
  $('more').addEventListener('click', () => {
    const dialog = $('more-dialog');
    const snapshot = client.snapshot();
    renderLensRecovery();
    $('open-saved').hidden = scene === 'look';
    $('more-save-result').hidden = $('more-export-result').hidden = scene !== 'aid' || !snapshot.result || snapshot.busy || Boolean(snapshot.travelDraft);
    $('more-save-status').textContent = '';
    $('more-materials').hidden = scene !== 'aid' || !photos.length && !snapshot.state;
    $('more-reset').hidden = !snapshot.state && !photos.length && !$('question').value.trim() && !desktopChat.hasMessages;
    $('more-replay').hidden = !desktopChat.lastReply;
    $('more-replay').disabled = !desktopChat.lastReply;
    $('more').setAttribute('aria-expanded', 'true');
    showDialog(dialog); dialog._returnFocus = $('more');
  });
  $('more-save-result').addEventListener('click', () => {
    $('save-result').click(); $('more-save-status').textContent = $('save-status').textContent;
  });
  $('more-export-result').addEventListener('click', () => $('export-result').click());
  $('close-more').addEventListener('click', () => $('more-dialog').close());
  $('recheck-tele').addEventListener('click', recheckLens);
  $('more-recheck-lens').addEventListener('click', recheckLens);
  $('more-replay').addEventListener('click', () => {
    const reply = desktopChat.lastReply;
    if (!reply) return;
    $('more-dialog').close();
    if (realtime.active) interruptRealtime();
    speak(reply.text, { control: $('more-replay'), localOnly: reply.localOnly, preferLocal: true, quiet: true, keepRealtime: realtime.active });
  });
  $('more-materials').addEventListener('click', () => { $('more-dialog')._returnFocus = null; $('more-dialog').close(); openMaterials(); });
  for (const [action, target] of Object.entries({ settings: 'open-settings', reset: 'new-task' })) {
    $(`more-${action}`).addEventListener('click', () => {
      const dialog = $('more-dialog');
      dialog._returnFocus = null;
      dialog.close();
      $('more').focus({ preventScroll: true });
      $(target).click();
    });
  }
  $('quick-describe').addEventListener('click', () => quickVisual('describe'));
  $('quick-read').addEventListener('click', () => quickVisual('read'));
  $('quick-retry').addEventListener('click', () => { if (quickRetry) quickVisual(quickRetry.kind, quickRetry.image); });
  $('quick-replay').addEventListener('click', () => {
    if (quickResult) speak(quickResult.text, { control: $('quick-replay'), localOnly: quickResult.local, preferLocal: true });
  });
  $('quick-follow-up').addEventListener('click', () => {
    if (!quickResult) return;
    cancelAll({ keepPhotos: true, keepCamera: true });
    voiceFrame = null;
    followUp = { image: quickResult.image, text: quickResult.kind === 'read' ? quickResult.text : '' };
    focusQuestion(); status('继续问刚才这张图。发送时会提交这张图。');
  });
  $('quick-previous')?.addEventListener('click', () => {
    cancelAll({ keepPhotos: true, keepCamera: true });
    showPresentation('task'); $('answer-expand').focus({ preventScroll: true });
  });
  function fullAnswer(text) {
    $('answer-dialog-text').textContent = text;
    showDialog($('answer-dialog'));
  }
  $('quick-expand').addEventListener('click', () => fullAnswer(quickResult?.text || $('quick-result-text').textContent));
  $('answer-dialog-close').addEventListener('click', () => $('answer-dialog').close());
  $('answer-dialog-replay').addEventListener('click', () => speak($('answer-dialog-text').textContent, { control: $('answer-dialog-replay'), preferLocal: true }));
  $('answer-dialog-stop').addEventListener('click', stopSpeech);
  $('answer-expand').addEventListener('click', () => {
    if (phoneLayout.matches && usesConversationView()) { fullAnswer(client.snapshot().result?.answer || ''); return; }
    const button = $('answer-expand');
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? '收起完整回答' : '查看完整回答';
  });
  $('observe-toggle').addEventListener('click', () => {
    if (observer.state === 'active') return;
    if (observeConsent) startObservation();
    else showDialog($('observe-consent'));
  });
  $('observe-cancel').addEventListener('click', () => $('observe-consent').close());
  $('observe-confirm').addEventListener('click', () => {
    observeConsent = true;
    $('observe-consent').close();
    startObservation();
  });
  $('observe-stop').addEventListener('click', () => {
    observer.stop(); stopSpeech();
    $('more').focus({ preventScroll: true });
    status('已停止自动观察。相机仍可用。');
  });
  const mic = $('mic');
  mic.addEventListener('pointerdown', event => {
    if (!phoneLayout.matches || event.isPrimary === false || event.button !== 0 || heldPointer !== null || recorder || micPending || recordingTurn?.stream && !recordingTurn.finished) return;
    event.preventDefault();
    cloudSpeech?.preparePlayback();
    ignorePointerClick = true;
    if (realtime.active) { interruptRealtime(); return; }
    heldPointer = event.pointerId; heldBounds = mic.getBoundingClientRect?.();
    heldAt = Date.now(); heldInterrupt = Boolean(speechController || client.snapshot().busy || quickRequest || asrController);
    try { mic.setPointerCapture?.(event.pointerId); } catch (_) { /* The document listener can still receive release. */ }
    startRecording('hold');
  });
  function endHold(event, cancelled) {
    if (heldPointer !== event.pointerId) return;
    const bounds = heldBounds;
    heldPointer = null; heldBounds = null;
    const tolerance = 24;
    const outside = bounds && (event.clientX < bounds.left - tolerance || event.clientX > bounds.right + tolerance ||
      event.clientY < bounds.top - tolerance || event.clientY > bounds.bottom + tolerance);
    if (heldInterrupt && Date.now() - heldAt < 180 && !cancelled) { cancelAll({ keepPhotos: true, keepCamera: true }); status(''); return; }
    if (cancelled || outside || micPending) {
      if (!recordingTurn) return;
      const waiting = micPending;
      cancelAll({ keepPhotos: true, keepCamera: true });
      const tapPath = phoneLayout.matches ? '按住主麦克风说话，或用读屏、键盘激活主麦克风开始和结束录音' : '点“点击说话”';
      status(`${waiting ? '麦克风还没就绪。允许后可' : '已取消这次录音。也可'}${tapPath}。`);
    } else finishRecording();
  }
  mic.addEventListener('pointerup', event => endHold(event, false));
  mic.addEventListener('pointercancel', event => endHold(event, true));
  mic.addEventListener('lostpointercapture', event => endHold(event, true));
  document.addEventListener('pointerup', event => endHold(event, false));
  document.addEventListener('pointercancel', event => endHold(event, true));
  mic.addEventListener('contextmenu', event => { if (phoneLayout.matches) event.preventDefault(); });
  mic.addEventListener('click', event => {
    if (ignorePointerClick) {
      ignorePointerClick = false;
      if (event.detail > 0 || event.pointerType) return;
    }
    toggleRecording();
  });
  function toggleRecording(mode) {
    if (heldPointer !== null) return;
    if (realtime.active) { interruptRealtime(); return; }
    if (recordingTurn?.stream && !micPending && !recordingTurn.finished || recorder?.state === 'recording') finishRecording();
    else if (micPending) { cancelAll({ keepPhotos: true, keepCamera: true }); status('已取消麦克风请求。'); }
    else if (speechController) { stopSpeech(); }
    else startRecording(mode);
  }
  tapMic?.addEventListener('click', () => toggleRecording('tap'));
  $('new-task').addEventListener('click', () => { resetTask(); status('新对话已准备好。请告诉我你想了解什么。'); if (phoneLayout.matches) mic.focus(); else focusQuestion(); maybeAutoCamera(); });
  $('end-task').addEventListener('click', () => send('end', '结束当前任务'));
  $('retry').addEventListener('click', async () => {
    const returnToInput = !phoneLayout.matches && (document.activeElement === $('retry') || document.activeElement.className === 'chat-retry');
    cancelAll({ keepCamera: true, keepRealtime: scene === 'aid' && realtime.active }); status('正在重试上次请求，保留原来的文字与照片。');
    const chatTurn = retryChatTurn;
    if (chatTurn !== null && desktopChat.retry(chatTurn)) activeChatTurn = chatTurn;
    const result = await client.retry();
    if (result?.travel_draft) {
      if (chatTurn !== null) desktopChat.cancel(chatTurn);
      activeChatTurn = null; showTravelDraft(result); return;
    }
    finishChatTurn(chatTurn, result); if (!result) return;
    followUp = null;
    if (!keepDraftOnRetry) { $('question').value = ''; clearVoiceDraft(); showEditor(false); renderVoiceReview(); }
    if (result.state.status === 'ended') { if (scene === 'aid') realtime.stop({ keepCamera: true }); pendingRealtimeFrame = null; photos = []; renderPhotos(); $('reuse-aid').checked = false; }
    status(phoneLayout.matches && usesConversationView() || scene === 'aid' ? '' : '重试成功，回答已更新。');
    presentAnswer(result, prefs.autoSpeak);
    if (returnToInput) focusQuestion();
  });
  $('relisten').addEventListener('click', () => speak(client.snapshot().result?.speech));
  $('continue').addEventListener('click', () => { cancelAll({ keepCamera: true }); focusQuestion(); status('请补充信息，然后发送。'); });
  $('query-evidence').addEventListener('click', () => send('evidence', '', { preserveDraft: true }));
  $('query-next').addEventListener('click', () => send('next', '', { preserveDraft: true }));
  $('desktop-query-evidence').addEventListener('click', () => $('query-evidence').click());
  $('desktop-query-next').addEventListener('click', () => $('query-next').click());
  $('desktop-new-task').addEventListener('click', () => {
    if ((desktopChat.hasMessages || photos.length || $('question').value.trim()) && !window.confirm('开始新对话会清空本次消息、照片和草稿。继续吗？')) return;
    $('new-task').click();
  });
  $('desktop-upload').addEventListener('click', () => $('upload').click());
  $('desktop-camera').addEventListener('click', openCamera);
  $('chat-image-close').addEventListener('click', () => $('chat-image-dialog').close());
  for (const key of Object.keys(sceneHints)) $(`scene-${key}`).addEventListener('click', () => changeScene(key));
  $('camera').addEventListener('click', openCamera); $('open-camera').addEventListener('click', openCamera);
  $('close-camera').addEventListener('click', () => {
    closeCamera({ keepRealtime: scene === 'aid' });
    if (!phoneLayout.matches) $('desktop-camera').focus({ preventScroll: true });
    else if (scene === 'aid' && (photos.length || client.snapshot().state) && editorOpen) focusQuestion();
    else $('open-camera').focus();
    status('相机已关闭。');
  });
  $('camera-upload').addEventListener('click', () => openPhotoPicker());
  $('capture').addEventListener('click', () => {
    if (photos.length >= 4) { cameraMessage('已保留 4 张照片。可以按住说话询问当前画面，或先移除一张再定格。', true); return; }
    const url = cameraFrame();
    if (!url) { cameraMessage('未能定格画面。请重试，或从相册选一张照片。', true); return; }
    closeCamera({ keepRealtime: scene === 'aid' }); draftChanged = true; client.inputChanged(); addPhoto(url);
    const message = `照片已拍好，画面已定格。可以${localOcrAvailable ? '本机读字' : '联网读图'}，或问这张照片。`;
    cameraMessage(message);
    if (phoneLayout.matches) $(scene === 'aid' ? realtime.active ? 'realtime-toggle' : 'mic' : 'quick-read').focus();
  });
  $('upload').addEventListener('click', () => openPhotoPicker());
  $('photo-files').addEventListener('change', uploadFiles); $('photo-files').addEventListener('cancel', () => { filePickerOpen = false; replacementId = null; maybeAutoCamera(); });
  $('ocr-photo').addEventListener('change', () => {
    const id = $('ocr-photo').value;
    if (id === ocrPhotoId) return;
    draftChanged = true; stopSpeech(); voiceFrame = null; followUp = null;
    selectOcrPhoto(id);
    status(`已选择${photos.find(photo => photo.id === id)?.label || '另一张照片'}。可以读字或继续提问。`);
  });
  $('read-local').addEventListener('click', readCurrentPhoto);
  $('read-current').addEventListener('click', readCurrentPhoto);
  $('ask-current').addEventListener('click', askCurrentPhoto);
  $('ocr-stop').addEventListener('click', () => {
    stopOcrRequest(); if (ocrSpeaking) stopSpeech();
    renderOcr();
  });
  $('ocr-replay').addEventListener('click', () => { cancelAll({ keepPhotos: true }); playOcr(); });
  $('ocr-continue').addEventListener('click', askCurrentPhoto);
  $('apply-suggestion').addEventListener('click', () => {
    if ($('question').value !== voicePrefix + voiceOriginal) return;
    const { suggestion } = reviewTranscript(voiceOriginal, voiceEvidence());
    if (!suggestion) return;
    $('question').value = voicePrefix + suggestion; edited(); focusQuestion();
    status('已采用建议，原始转写仍保留。请确认后点击发送。');
  });
  $('restore-transcript').addEventListener('click', () => {
    if (!voiceOriginal) return;
    $('question').value = voicePrefix + voiceOriginal; edited(); focusQuestion(); status('已恢复原始转写。');
  });
  $('open-settings').addEventListener('click', () => { closeCamera(); stopSpeech(); showDialog($('settings-dialog')); checkHealth(); });
  $('close-settings').addEventListener('click', () => $('settings-dialog').close());
  for (const id of ['font-size', 'speech-rate', 'auto-speak']) $(id).addEventListener('change', updatePreferences);
  $('clear-storage').addEventListener('click', () => {
    try { storage?.removeItem(PREFERENCES_KEY); } catch (_) { /* Storage can be disabled. */ }
    stopSpeech(); prefs = loadPreferences(null); applyPreferences(); $('settings-status').textContent = '本地偏好已清除。当前任务仍在此页面中。';
  });
  $('check-health').addEventListener('click', () => checkHealth());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { maybeAutoCamera(); return; }
    if (document.visibilityState !== 'hidden') return;
    if (realtime.active) { cancelAll({ keepPhotos: true }); status('页面离开前台，实时互动已结束，麦克风和相机已关闭。'); return; }
    if (recordingTurn) { heldPointer = null; cancelAll({ keepPhotos: true }); status('页面离开前台，已停止本次语音。可以重新录音。'); }
    else if (cameraStream || cameraPending) { closeCamera(); cameraMessage('页面离开前台，相机已关闭。'); }
    else cancelQuick();
  });
  window.addEventListener('pagehide', () => { cancelAll(); cloudSpeech?.dispose(); });
  window.addEventListener('resize', syncInputViewport);
  window.visualViewport?.addEventListener('resize', syncInputViewport);
  window.visualViewport?.addEventListener('scroll', syncInputViewport);
  if (typeof ResizeObserver !== 'undefined') {
    const layoutObserver = new ResizeObserver(syncInputViewport);
    for (const id of ['scene-nav', 'header-tools', 'interaction-dock']) layoutObserver.observe($(id));
  }
  window.addEventListener('offline', () => {
    if (realtime.active) { realtime.stop(); status('网络已断开，实时互动已结束。联网后可以重新连接。', true); }
    if (observer.state === 'idle') return;
    observer.stop(); stopSpeech();
    status('网络已断开，自动观察已停止。可以手动读字或稍后再试。', true);
  });
  phoneLayout.addEventListener('change', () => { syncCameraLayout(); maybeAutoCamera(); });
  applyPreferences(); syncCameraLayout(); render(client.snapshot()); renderPhotos(); checkHealth(true); maybeAutoCamera();
})();
