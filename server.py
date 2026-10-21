# 看见 SecondSight · 创空间后端
# 作用：1) 托管零构建前端静态页  2) /llm 代理 DashScope 对话（Key 存环境变量，不下发浏览器）
#       3) /asr 语音转文字（qwen3-asr-flash）——浏览器原生语音识别在大陆 Chrome/WebView2 不可用，
#          服务端转写让评委"点麦克风说话"在任何浏览器都真实可用
#       4) /tts 语音合成（cosyvoice-v2）——同理 speechSynthesis 在大陆环境常无声，
#          服务端合成让"回答自动读出来"在任何浏览器都真实可用（语音闭环的输出侧）
# 评委打开创空间链接即可直接体验，无需配置任何 Key。
import base64
import os
import tempfile
import time
import collections

import httpx
import uvicorn
from dashscope import MultiModalConversation
from dashscope.audio.tts_v2 import AudioFormat, SpeechSynthesizer
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

# 双后端：默认 DashScope（生产）；设 MS_TOKEN 时走魔搭 api-inference（免费过渡方案，无 ASR）
# UPSTREAM_PROVIDER=ms 时按 MODEL_OVERRIDE 重写模型名（如 Qwen/Qwen3.5-27B，原生多模态）
PROVIDER = os.environ.get("UPSTREAM_PROVIDER", "dashscope").strip().lower()
if PROVIDER == "ms":
    API_KEY = os.environ.get("MS_TOKEN", "")
    UPSTREAM = "https://api-inference.modelscope.cn/v1/chat/completions"
    MODEL_OVERRIDE = os.environ.get("MODEL_OVERRIDE", "Qwen/Qwen3.5-27B")
else:
    API_KEY = os.environ.get("DASHSCOPE_API_KEY", "")
    UPSTREAM = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
    MODEL_OVERRIDE = ""

ASR_MODEL = os.environ.get("ASR_MODEL", "qwen3-asr-flash")
ASR_ENABLED = PROVIDER != "ms" and bool(API_KEY)
TTS_MODEL = os.environ.get("TTS_MODEL", "cosyvoice-v2")
TTS_VOICE = os.environ.get("TTS_VOICE", "longxiaochun_v2")  # 温暖女声，适合"读给你听"
TTS_ENABLED = PROVIDER != "ms" and bool(API_KEY)
TTS_TEXT_LIMIT = 300  # 单条播报字符上限：控制合成时延与网关体积（mp3 约 16KB/秒）
TTS_CACHE_LIMIT = 48  # LRU 缓存条数：重听/预置场景第二次播报秒回（~48×300KB≈14MB 内存，可承受）
_TTS_CACHE: "collections.OrderedDict[str, bytes]" = collections.OrderedDict()
RATE_LIMIT_PER_HOUR = int(os.environ.get("RATE_LIMIT_PER_HOUR", "40"))
MAX_TOKENS_CAP = 1024
ASR_BODY_LIMIT = 8 * 1024 * 1024  # base64 后 ~6MB 原始音频上限（前端录音上限 20 秒，远小于此）

# TTS SDK 从环境变量读 Key（构造器不收 key 参数）；平台已注入 DASHSCOPE_API_KEY，此处兜底
if PROVIDER != "ms" and API_KEY:
    os.environ.setdefault("DASHSCOPE_API_KEY", API_KEY)

app = FastAPI()


# 静态资源一律 no-cache：浏览器每次导航都带条件请求回源校验（未变更则 304 秒回）。
# 根因修复：此前未设缓存头，浏览器对 JS/图片走启发式缓存，重新部署后访问端
# 仍长时间停留在旧资源上（2026-10-21 反馈的"图片没替换/还提示填Key"即此问题）。
@app.middleware("http")
async def cache_control(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("Cache-Control", "no-cache")
    return resp


_hits: dict = collections.defaultdict(list)


def rate_ok(key: str) -> bool:
    now = time.time()
    window = _hits[key]
    window[:] = [t for t in window if now - t < 3600]
    if len(window) >= RATE_LIMIT_PER_HOUR:
        return False
    window.append(now)
    return True


def client_key(request: Request, prefix: str) -> str:
    ip = request.headers.get("x-forwarded-for", request.client.host if request.client else "?")
    return prefix + ip.split(",")[0].strip()


@app.get("/llm")
async def llm_health():
    return {"ok": bool(API_KEY)}


@app.post("/llm")
async def llm(request: Request):
    if not API_KEY:
        raise HTTPException(500, "DASHSCOPE_API_KEY 未配置")
    if not rate_ok(client_key(request, "llm:")):
        raise HTTPException(429, "体验次数已达本小时上限，稍后再试")
    body = await request.json()
    try:
        body["max_tokens"] = min(int(body.get("max_tokens", MAX_TOKENS_CAP)), MAX_TOKENS_CAP)
    except (TypeError, ValueError):
        body["max_tokens"] = MAX_TOKENS_CAP
    if MODEL_OVERRIDE:
        body["model"] = MODEL_OVERRIDE
    async with httpx.AsyncClient(timeout=120) as client:
        upstream = await client.post(
            UPSTREAM,
            json=body,
            headers={"Authorization": "Bearer " + API_KEY},
        )
    return Response(
        content=upstream.text,
        status_code=upstream.status_code,
        media_type="application/json",
    )


@app.get("/asr")
async def asr_health():
    return {"ok": ASR_ENABLED}


def _asr_result(rsp):
    """dashscope ASR 返回 → 文本；上游错误转 HTTPException。"""
    if rsp.status_code != 200:
        raise HTTPException(502, f"ASR 上游错误 {rsp.status_code}：{getattr(rsp, 'code', '')} {getattr(rsp, 'message', '')}"[:280])
    try:
        text = rsp.output.choices[0].message.content[0]["text"]
        if not isinstance(text, str):
            raise ValueError("text 非字符串")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(502, "ASR 返回格式异常")
    return {"text": text}


@app.post("/asr")
async def asr(request: Request):
    if not ASR_ENABLED:
        raise HTTPException(500, "语音转写未配置（需要 DASHSCOPE_API_KEY）")
    if not rate_ok(client_key(request, "asr:")):
        raise HTTPException(429, "体验次数已达本小时上限，稍后再试")
    ctype = (request.headers.get("content-type") or "").lower()

    if ctype.startswith("audio/"):
        # 裸音频字节直传（前端主路径）：请求体不含 base64 字符串。
        # 实测 ms.show 网关对含 data:*;base64 的大 JSON 报文做深度扫描（+10~15s），
        # 二进制体与图片 GET 同路径，不受影响——语音输入全链路提速的关键。
        raw = await request.body()
        if not raw:
            raise HTTPException(400, "音频体为空")
        if len(raw) > ASR_BODY_LIMIT:
            raise HTTPException(413, "音频过大")

        def call_asr_file():
            fd, path = tempfile.mkstemp(suffix=".wav")
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(raw)
                # audio 传本地文件路径（固定后缀临时文件，内容为音频数据，无用户可控目标）
                return MultiModalConversation.call(
                    api_key=API_KEY,
                    model=ASR_MODEL,
                    messages=[{"role": "user", "content": [{"audio": path}]}],
                    asr_options={"language": "zh", "enable_itn": True},
                    result_format="message",
                )
            finally:
                os.unlink(path)

        rsp = await run_in_threadpool(call_asr_file)
        return _asr_result(rsp)

    # 兼容路径：JSON {audio: data:audio/wav;base64,...}
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(400, "请求体不是合法 JSON")
    audio = payload.get("audio") if isinstance(payload, dict) else None
    if not isinstance(audio, str) or not audio.startswith("data:audio/") or "base64" not in audio[:64]:
        raise HTTPException(400, "audio 必须是 data:audio/*;base64,... 形式（或直接以 audio/* 内容类型发送音频字节）")
    if len(audio) > ASR_BODY_LIMIT:
        raise HTTPException(413, "音频过大")

    def call_asr():
        # 固定调用 dashscope.aliyuncs.com（SDK 内置），audio 为数据而非 URL，无用户可控目标
        return MultiModalConversation.call(
            api_key=API_KEY,
            model=ASR_MODEL,
            messages=[{"role": "user", "content": [{"audio": audio}]}],
            asr_options={"language": "zh", "enable_itn": True},
            result_format="message",
        )

    rsp = await run_in_threadpool(call_asr)
    return _asr_result(rsp)


@app.get("/tts")
async def tts_health():
    return {"ok": TTS_ENABLED}


@app.post("/tts")
async def tts(request: Request):
    if not TTS_ENABLED:
        raise HTTPException(500, "语音合成未配置（需要 DASHSCOPE_API_KEY）")
    if not rate_ok(client_key(request, "tts:")):
        raise HTTPException(429, "体验次数已达本小时上限，稍后再试")
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(400, "请求体不是合法 JSON")
    text = payload.get("text") if isinstance(payload, dict) else None
    if not isinstance(text, str):
        raise HTTPException(400, "text 必须是字符串")
    text = text.strip()
    if not text or len(text) > TTS_TEXT_LIMIT:
        raise HTTPException(400, f"text 需为 1-{TTS_TEXT_LIMIT} 字")
    rate = 1.0
    try:
        rate = min(2.0, max(0.5, float(payload.get("rate", 1.0))))
    except (TypeError, ValueError):
        pass

    # 缓存命中：重听按钮、预置场景第二次播放直接返回（上游拥堵时体验差别巨大）
    cache_key = f"{round(rate, 2)}|{text}"
    cached = _TTS_CACHE.get(cache_key)
    want_binary = "audio/mpeg" in (request.headers.get("accept") or "") or request.query_params.get("fmt") == "bin"
    if cached:
        _TTS_CACHE.move_to_end(cache_key)
        if want_binary:
            return Response(content=cached, media_type="audio/mpeg", headers={"X-Cached": "1"})
        return {"audio": "data:audio/mpeg;base64," + base64.b64encode(cached).decode("ascii"), "cached": True}

    def call_tts():
        # 固定调用 dashscope 内置端点；模型/音色/格式均为服务端常量，请求里无用户可控目标
        synth = SpeechSynthesizer(
            model=TTS_MODEL,
            voice=TTS_VOICE,
            format=AudioFormat.MP3_16000HZ_MONO_128KBPS,
            speech_rate=rate,
        )
        audio = synth.call(text)
        return bytes(audio or b"")

    try:
        audio = await run_in_threadpool(call_tts)
    except Exception:
        raise HTTPException(502, "语音合成上游错误")
    if len(audio) < 200:
        raise HTTPException(502, "语音合成返回空音频")
    _TTS_CACHE[cache_key] = audio
    if len(_TTS_CACHE) > TTS_CACHE_LIMIT:
        _TTS_CACHE.popitem(last=False)
    if want_binary:
        # 二进制直返（前端主路径）：JSON+base64 会被 ms.show 网关深扫（+10~15s），
        # 裸 mp3 与静态图片同路径，实测秒级——自动朗读延迟的治本点
        return Response(content=audio, media_type="audio/mpeg", headers={"X-Cached": "0"})
    return {"audio": "data:audio/mpeg;base64," + base64.b64encode(audio).decode("ascii"), "bytes": len(audio), "cached": False}


# 静态前端挂根路径（web/ 目录内容 = demo/ 全部文件）；API 路由需先注册再 mount
app.mount("/", StaticFiles(directory="web", html=True), name="web")


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "7860")))
