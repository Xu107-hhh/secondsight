# 看见 SecondSight · 创空间后端
# 作用：1) 托管零构建前端静态页  2) /llm 代理 DashScope 对话（Key 存环境变量，不下发浏览器）
#       3) /asr 语音转文字（qwen3-asr-flash）——浏览器原生语音识别在大陆 Chrome/WebView2 不可用，
#          服务端转写让评委"点麦克风说话"在任何浏览器都真实可用
# 评委打开创空间链接即可直接体验，无需配置任何 Key。
import os
import time
import collections

import httpx
import uvicorn
from dashscope import MultiModalConversation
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
RATE_LIMIT_PER_HOUR = int(os.environ.get("RATE_LIMIT_PER_HOUR", "40"))
MAX_TOKENS_CAP = 1024
ASR_BODY_LIMIT = 8 * 1024 * 1024  # base64 后 ~6MB 原始音频上限（前端录音上限 20 秒，远小于此）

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


@app.post("/asr")
async def asr(request: Request):
    if not ASR_ENABLED:
        raise HTTPException(500, "语音转写未配置（需要 DASHSCOPE_API_KEY）")
    if not rate_ok(client_key(request, "asr:")):
        raise HTTPException(429, "体验次数已达本小时上限，稍后再试")
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(400, "请求体不是合法 JSON")
    audio = payload.get("audio") if isinstance(payload, dict) else None
    if not isinstance(audio, str) or not audio.startswith("data:audio/") or "base64" not in audio[:64]:
        raise HTTPException(400, "audio 必须是 data:audio/*;base64,... 形式")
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
    try:
        if rsp.status_code != 200:
            raise HTTPException(502, f"ASR 上游错误 {rsp.status_code}：{getattr(rsp, 'code', '')} {getattr(rsp, 'message', '')}"[:280])
        text = rsp.output.choices[0].message.content[0]["text"]
        if not isinstance(text, str):
            raise ValueError("text 非字符串")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(502, "ASR 返回格式异常")
    return {"text": text}


# 静态前端挂根路径（web/ 目录内容 = demo/ 全部文件）；API 路由需先注册再 mount
app.mount("/", StaticFiles(directory="web", html=True), name="web")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "7860")))
