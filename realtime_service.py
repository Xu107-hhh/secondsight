"""Server-side configuration and SDP negotiation for the optional realtime mode."""
import asyncio
import os
import re
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from starlette.requests import ClientDisconnect


MODEL = "qwen3.8-omni-flash-realtime"
API_KEY = os.environ.get("DASHSCOPE_API_KEY", "").strip()
WORKSPACE_ID = os.environ.get("REALTIME_WORKSPACE_ID", "").strip()
REGION = os.environ.get("REALTIME_REGION", "cn-beijing").strip()
PUBLIC_ORIGIN = os.environ.get("REALTIME_PUBLIC_ORIGIN", "").strip()
SDP_LIMIT = 64 * 1024
BODY_TIMEOUT = 10
HANDSHAKE_TIMEOUT = 20


def configuration_error():
    if not WORKSPACE_ID:
        return "实时对话尚未配置业务空间，请先使用基础描述或阅读。"
    if not API_KEY:
        return "实时对话尚未配置连接凭据，请先使用基础描述或阅读。"
    if REGION not in {"cn-beijing", "ap-southeast-1"} or not re.fullmatch(
        r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", WORKSPACE_ID
    ):
        return "实时对话配置需要管理员检查，请先使用基础描述或阅读。"
    if PUBLIC_ORIGIN:
        try:
            public = urlsplit(PUBLIC_ORIGIN)
            valid = (re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?", PUBLIC_ORIGIN)
                     and public.hostname and len(public.hostname) <= 253
                     and all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
                             for label in public.hostname.split("."))
                     and (public.port is None or 1 <= public.port <= 65535))
        except ValueError:
            valid = False
        if not valid:
            return "实时对话的公开地址配置需要管理员检查，请先使用基础描述或阅读。"
    return None


def health():
    configured = configuration_error() is None
    return {"ok": configured, "configured": configured, "model": MODEL}


async def read_offer(request):
    error = configuration_error()
    if error:
        raise HTTPException(503, error)
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/sdp":
        raise HTTPException(415, "实时连接需要 SDP 格式，请重新开始连接。")
    origin = request.headers.get("origin")
    if PUBLIC_ORIGIN:
        # Hosting proxies can rewrite Host. Only an explicit trusted HTTPS origin
        # can override the local comparison; never use forwarded request headers.
        if origin != PUBLIC_ORIGIN:
            raise HTTPException(403, "请从当前页面发起实时连接。")
    elif origin:
        try:
            parsed = urlsplit(origin)
            # TLS is commonly terminated by the hosting proxy. Compare the full
            # authority; forwarded hosts and arbitrary client URLs are not used.
            valid_origin = (parsed.scheme in {"http", "https"} and
                            parsed.netloc.lower() == request.url.netloc.lower() and
                            not parsed.path and not parsed.query and not parsed.fragment)
        except ValueError:
            valid_origin = False
        if not valid_origin:
            raise HTTPException(403, "请从当前页面发起实时连接。")
    if request.headers.get("sec-fetch-site", "same-origin") not in {"same-origin", "none"}:
        raise HTTPException(403, "请从当前页面发起实时连接。")
    length = request.headers.get("content-length")
    if length is not None:
        try:
            length = int(length)
            if length < 0:
                raise ValueError()
        except ValueError:
            raise HTTPException(400, "连接请求格式不正确，请重新开始。") from None
        if length > SDP_LIMIT:
            raise HTTPException(413, "连接请求过大，请重新开始。")

    async def read_body():
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > SDP_LIMIT:
                raise HTTPException(413, "连接请求过大，请重新开始。")
            body.extend(chunk)
        return bytes(body)

    try:
        body = await asyncio.wait_for(read_body(), timeout=BODY_TIMEOUT)
    except TimeoutError:
        raise HTTPException(408, "连接请求上传超时，请重试。") from None
    except ClientDisconnect:
        raise HTTPException(499, "连接已取消。") from None
    try:
        return normalize_sdp(body)
    except ValueError:
        raise HTTPException(400, "连接请求格式不正确，请重新开始。") from None


def normalize_sdp(body):
    text = body.decode("utf-8").replace("\r\n", "\n").strip("\n")
    lines = text.split("\n")
    if (lines[0] != "v=0" or "\r" in text or "\x00" in text or
            any(not re.fullmatch(r"[a-z]=[^\x00-\x08\x0b-\x1f]*", line) for line in lines) or
            any(not any(line.startswith(prefix) for line in lines) for prefix in ("o=", "s=", "t=", "m=audio "))):
        raise ValueError("Invalid SDP")
    return ("\r\n".join(lines) + "\r\n").encode("utf-8")


async def exchange_offer(offer, client):
    endpoint = f"https://{WORKSPACE_ID}.{REGION}.maas.aliyuncs.com/api/v1/webrtc/realtime"
    async with client.stream(
        "POST", endpoint, params={"model": MODEL}, content=offer,
        headers={"Authorization": "Bearer " + API_KEY, "Content-Type": "application/sdp"},
        timeout=httpx.Timeout(HANDSHAKE_TIMEOUT, connect=5), follow_redirects=False,
    ) as response:
        if response.status_code in {401, 403}:
            raise HTTPException(503, "实时服务连接需要管理员检查配置，请先使用基础描述或阅读。")
        if response.status_code == 429:
            raise HTTPException(429, "实时服务暂时繁忙，请稍后重试。")
        if response.status_code != 200:
            raise HTTPException(502, "实时连接协商失败，请重试或使用基础描述与阅读。")
        content_type = response.headers.get("content-type", "").partition(";")[0].strip().lower()
        if content_type not in {"application/sdp", "text/plain"}:
            raise HTTPException(502, "实时服务返回的连接信息无效，请重试。")
        body = bytearray()
        async for chunk in response.aiter_bytes():
            if len(body) + len(chunk) > SDP_LIMIT:
                raise HTTPException(502, "实时服务返回的连接信息过大，请重试。")
            body.extend(chunk)
        try:
            return normalize_sdp(bytes(body))
        except ValueError:
            raise HTTPException(502, "实时服务返回的连接信息无效，请重试。") from None


async def negotiate(offer, client, request):
    async def disconnected():
        while not await request.is_disconnected():
            await asyncio.sleep(0.1)

    exchange = asyncio.create_task(exchange_offer(offer, client))
    disconnect = asyncio.create_task(disconnected())
    try:
        done, _ = await asyncio.wait({exchange, disconnect}, timeout=HANDSHAKE_TIMEOUT,
                                     return_when=asyncio.FIRST_COMPLETED)
        if disconnect in done:
            raise HTTPException(499, "连接已取消。")
        if exchange not in done:
            raise HTTPException(504, "实时连接超时，请检查网络后重试。")
        return await exchange
    except httpx.TimeoutException:
        raise HTTPException(504, "实时连接超时，请检查网络后重试。") from None
    except httpx.HTTPError:
        raise HTTPException(502, "实时服务连接暂时不可用，请重试。") from None
    finally:
        for task in (exchange, disconnect):
            if not task.done():
                task.cancel()
        await asyncio.gather(exchange, disconnect, return_exceptions=True)
