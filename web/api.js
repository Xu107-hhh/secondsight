// 模型调用层：每次回答 = 一次真实的 HTTP 模型调用。
// 演示要点：打开浏览器开发者工具的"网络"面板，每次提问都能看到一条发往
// dashscope.aliyuncs.com（或代理地址）的请求——这是"AI 应用能力"的直接证据。
// 两种连接方式：
//   1) 直连：浏览器直接请求 DashScope 兼容端点，API Key 存在本机 localStorage（仅限本地演示）
//   2) 代理：设置里填代理地址（见 proxy.js），公开部署时用，Key 不下发到前端

const API = (() => {
  const DEFAULT_BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  const STORE_KEY = 'ss_cfg';

  let cfg = {
    apiKey: '',
    proxy: '',
    baseUrl: DEFAULT_BASE,
    vlModel: 'qwen3.8-flash',   // 百炼工作空间可用（qwen-vl-max 不在该空间模型列表）
    textModel: 'qwen3.8-flash', // 任务级评测通过（不编造+诚实失败），比旗舰快2-3s；备选 qwen3.8-max-0902
    rate: 1,
    fs: '1',
    autoTts: true,  // 回答自动朗读：默认开（语音优先产品）。注意 speak() 用 === false 判关闭，
                    // 历史版本此处缺省导致新访客 cfg.autoTts 为 undefined、播报被静默关闭（2026-10-21 实测抓到）
  };
  try { Object.assign(cfg, JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); } catch (e) { /* 首次使用无配置 */ }

  function getCfg() { return { ...cfg }; }

  // 部署网关（ms.show）会拒绝请求体含原始 UTF-8 字节的 POST：非 ASCII 一律转 \uXXXX（JSON 语义不变）
  function asciiSafeJSON(obj) {
    return JSON.stringify(obj).replace(/[\u0080-\uFFFF]/g,
      c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  }

  function saveCfg(patch) {
    Object.assign(cfg, patch);
    localStorage.setItem(STORE_KEY, JSON.stringify(cfg));
    return getCfg();
  }

  function ready() { return Boolean(cfg.proxy || cfg.apiKey); }

  // 部署在创空间（同源 /llm 代理）时自动接入，评委打开链接即可直接体验
  async function autodetectProxy() {
    if (cfg.proxy || cfg.apiKey) return false;
    try {
      const res = await fetch('/llm', { method: 'GET' });
      if (!res.ok) return false;
      const data = await res.json();
      if (data && data.ok) { saveCfg({ proxy: '/llm' }); return true; }
    } catch (e) { /* 本地纯静态环境无代理，保持原状 */ }
    return false;
  }

  // 服务端 ASR（qwen3-asr-flash）：浏览器原生语音识别在大陆 Chrome（Google 后端不通）、
  // WebView2（无后端）等环境不可用，录音转写全部走服务端真实模型调用
  function asrUrl() {
    return cfg.proxy ? cfg.proxy.replace(/\/llm\/?$/, '/asr') : '/asr';
  }

  async function autodetectAsr() {
    try {
      const res = await fetch(asrUrl(), { method: 'GET' });
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data && data.ok);
    } catch (e) { return false; }
  }

  async function transcribeAudio(dataUrlWav) {
    const res = await fetch(asrUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: asciiSafeJSON({ audio: dataUrlWav }),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 120);
      throw new Error(`HTTP ${res.status}：${detail}`);
    }
    const data = await res.json();
    if (!data || typeof data.text !== 'string') throw new Error('转写返回格式异常');
    return data.text;
  }

  // 主路径：WAV 字节直接作为请求体（Content-Type: audio/wav）。
  // 实测 ms.show 网关深扫含 data:*;base64 的大 JSON（+10~15s），裸二进制不受影响；
  // 失败时回退 JSON base64（兼容旧服务端）。
  async function transcribeAudioWav(wavBlob) {
    try {
      const res = await fetch(asrUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: wavBlob,
      });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.text === 'string') return data.text;
      }
      throw new Error(`raw HTTP ${res.status}`);
    } catch (e) {
      const dataUrl = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = () => reject(new Error('音频读取失败'));
        fr.readAsDataURL(wavBlob);
      });
      return transcribeAudio(dataUrl);
    }
  }

  // 服务端 TTS（cosyvoice-v2）：speechSynthesis 在大陆 Chrome/安卓常无声（连不上/无声卡后端），
  // 播报走服务端真实模型调用，本地合成只作兜底
  function ttsUrl() {
    return cfg.proxy ? cfg.proxy.replace(/\/llm\/?$/, '/tts') : '/tts';
  }

  async function autodetectTts() {
    try {
      const res = await fetch(ttsUrl(), { method: 'GET' });
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data && data.ok);
    } catch (e) { return false; }
  }

  async function synthesizeSpeech(text, rate) {
    const res = await fetch(ttsUrl() + '?fmt=bin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
      body: asciiSafeJSON({ text, rate: rate || 1 }),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 120);
      throw new Error(`HTTP ${res.status}：${detail}`);
    }
    const ctype = res.headers.get('content-type') || '';
    // 服务端二进制直返（主路径，避开网关对 base64 JSON 的深扫）；旧服务端兜底 JSON dataURL
    if (ctype.startsWith('audio/')) {
      const blob = await res.blob();
      if (!blob.size) throw new Error('合成返回空音频');
      return URL.createObjectURL(blob);
    }
    const data = await res.json();
    if (!data || typeof data.audio !== 'string' || !data.audio.startsWith('data:audio/')) {
      throw new Error('合成返回格式异常');
    }
    return data.audio;
  }

  /**
   * 通用对话调用（OpenAI 兼容格式）。
   * @returns {Promise<{text:string, latencyMs:number, model:string}>}
   */
  async function chat({ model, messages, temperature = 0.3, maxTokens = 1024 }) {
    const url = cfg.proxy ? cfg.proxy : `${cfg.baseUrl}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (!cfg.proxy) headers['Authorization'] = 'Bearer ' + cfg.apiKey;

    const body = asciiSafeJSON({ model, messages, temperature, max_tokens: maxTokens });
    const started = performance.now();

    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetch(url, { method: 'POST', headers, body });
      } catch (err) {
        throw new Error('网络请求失败（断网、跨域或代理不可达）：' + err.message);
      }
      // 免费档突发限流：等 12 秒自动重试一次（演示现场最常见的抖动）
      if (res.status === 429 && attempt === 0) {
        await new Promise(r => setTimeout(r, 12000));
        continue;
      }
      break;
    }
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Key 无效或过期（HTTP ${res.status}）：请检查设置里的 API Key/代理；${detail.slice(0, 120)}`);
      }
      if (res.status === 429) {
        throw new Error('服务限流（429）：刚回答得太密集，请稍等十几秒再试。' + detail.slice(0, 120));
      }
      throw new Error(`模型返回 HTTP ${res.status}：${detail}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error('模型返回格式异常：' + JSON.stringify(data).slice(0, 200));
    return { text, latencyMs: Math.round(performance.now() - started), model };
  }

  // 输出格式修复重试：首次解析不出 JSON 时，追加一次"只输出JSON"的修正调用
  async function chatWithRepair(args) {
    const first = await chat(args);
    const looksJson = /\{[\s\S]*\}/.test(first.text);
    if (looksJson) return first;
    const repaired = await chat({
      ...args,
      messages: [...args.messages, { role: 'user', content: '你上次的输出不是合法 JSON。请严格只输出一个 JSON 对象（{"answer":...,"evidence":...}），不要任何多余文字。' }],
    });
    return /\{[\s\S]*\}/.test(repaired.text) ? repaired : first;
  }

  return { chat, chatWithRepair, getCfg, saveCfg, ready, autodetectProxy, autodetectAsr, transcribeAudio, transcribeAudioWav, autodetectTts, synthesizeSpeech };
})();
