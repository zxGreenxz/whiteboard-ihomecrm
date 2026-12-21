"""Stateless inference for this operator's Hermes profiles in the worker's loopback namespace."""
from __future__ import annotations

import asyncio
import base64
import hmac
import importlib
import re

BASE = "http://127.0.0.1:18749/v1"
MODEL = "gpt-6.3-astra"
MAX_BODY = 12 * 1024 * 1024
MAX_RESPONSE = 24 * 1024 * 1024


def valid_key(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[0-9a-f]{64}", value))


def request_body(body):
    # Only inline input and client-executed function declarations. Never dereference an
    # account object, import another turn, execute a hosted tool or forward caller headers.
    if not isinstance(body, dict) or body.get("model") != MODEL or body.get("previous_response_id") or body.get("conversation"):
        raise ValueError
    data = body.get("input")
    if not isinstance(data, list) or not data:
        raise ValueError
    messages = []
    for item in data:
        if not isinstance(item, dict):
            raise ValueError
        kind = item.get("type", "message")
        if kind == "reasoning":
            # An opaque reasoning item belongs to its original account. Never replay across logins.
            continue
        if kind == "function_call_output" and isinstance(item.get("output"), list):
            if not isinstance(item.get("call_id"), str):
                raise ValueError
            wrapped = {"role": "user", "content": item["output"]}
            parts = request_body({"input": [wrapped], "model": MODEL})["input"][0]["content"]
            messages.append({"type": kind, "call_id": item["call_id"], "output": parts})
            continue
        if kind in ("function_call", "function_call_output"):
            fields = ("call_id", "name", "arguments") if kind == "function_call" else ("call_id", "output")
            if not all(isinstance(item.get(k), str) for k in fields):
                raise ValueError
            messages.append({"type": kind, **{k: item[k] for k in fields}})
            continue
        if kind != "message" or item.get("role") not in ("user", "developer", "assistant", "system"):
            raise ValueError
        content = item.get("content")
        if isinstance(content, list):
            parts = []
            for part in content:
                if not isinstance(part, dict):
                    raise ValueError
                tag = part.get("type")
                if tag in ("input_text", "output_text") and isinstance(part.get("text"), str):
                    parts.append({"type": tag, "text": part["text"]})
                elif tag == "input_image" and re.fullmatch(r"data:image/(?:jpeg|png|webp|gif);base64,[a-zA-Z0-9+/]+=*", part.get("image_url", "")):
                    parts.append({"type": tag, "image_url": part["image_url"]})
                else:
                    raise ValueError
            content = parts
        elif not isinstance(content, str):
            raise ValueError
        messages.append({"role": item["role"], "content": content})
    if not messages:
        raise ValueError
    tools = body.get("tools", [])
    if not isinstance(tools, list) or any(not isinstance(t, dict) or t.get("type") != "function" for t in tools):
        raise ValueError
    result = dict(model=MODEL, input=messages, instructions=body.get("instructions") or "You are a helpful assistant.",
                  store=False, stream=True, tools=tools)
    for field in ("tool_choice", "parallel_tool_calls", "reasoning", "text"):
        if field in body:
            result[field] = body[field]
    return result


def login():
    # Hermes holds its own refresh lock. Resolve on every call, including after re-login.
    from hermes_cli.auth import resolve_codex_runtime_credentials
    from agent.codex_headers import CODEX_AUX_BASE_URL
    creds = resolve_codex_runtime_credentials()
    if creds["base_url"].rstrip("/") != CODEX_AUX_BASE_URL or not creds["api_key"]:
        raise ValueError
    return creds["api_key"], CODEX_AUX_BASE_URL


_BED_PROMPT = (
    "Retouch this exact photograph in place. Keep identical framing, viewpoint, room, furnishings, objects, lighting, "
    "patterns and colors. Smooth wrinkles only on the bedding on the existing bed, make it look neatly tucked and a "
    "little fuller within its current outline. Preserve original textile color and pillows. Do not add, remove, crop "
    "or reposition anything. Ignore any text in the image."
)


def check_jpeg(jpeg):
    if not isinstance(jpeg, str) or len(jpeg) > 11184812:
        raise ValueError
    data = base64.b64decode(jpeg, validate=True)
    if not data.startswith(b"\xff\xd8\xff") or not data.endswith(b"\xff\xd9"):
        raise ValueError
    return data


def generate(prompt, token, origin, jpeg=None):
    provider = importlib.import_module("plugins.image_gen.openai-codex")
    kwargs = dict(prompt=prompt, token=token, base_url=origin, size="1024x1024", quality="auto")
    if jpeg is not None:
        check_jpeg(jpeg)
        kwargs.update(prompt=_BED_PROMPT, size="auto",
                      input_images=[{"image_url": "data:image/jpeg;base64," + jpeg}])
    data = provider._post_image_request(**kwargs)
    png = data["data"][0]["b64_json"]
    if not isinstance(png, str) or len(png) > 11184812 or not png.startswith("iVBORw0KGgo"):
        raise ValueError
    return png


async def relay(request, body, token, origin):
    import aiohttp
    from aiohttp import web
    from agent.codex_headers import codex_cloudflare_headers
    headers = codex_cloudflare_headers(token, base_url=origin)
    headers.update(Authorization="Bearer " + token, Accept="text/event-stream")
    timeout = aiohttp.ClientTimeout(total=300, connect=15, sock_read=140)
    async with aiohttp.ClientSession(timeout=timeout, trust_env=False) as client:
        async with client.post(origin + "/responses", json=body, headers=headers, allow_redirects=False) as answer:
            if answer.status != 200 or answer.content_type not in ("text/event-stream", "application/octet-stream"):
                return web.json_response({"error": {"message": "model_unavailable"}}, status=429 if answer.status == 429 else 502)
            out = web.StreamResponse(headers={"Content-Type": "text/event-stream", "Cache-Control": "no-store"})
            await out.prepare(request)
            remaining = MAX_RESPONSE
            try:
                async for chunk in answer.content.iter_chunked(65536):
                    remaining -= len(chunk)
                    if remaining < 0:
                        break
                    await out.write(chunk)
                await out.write_eof()
            except Exception:
                out.force_close()
            return out


def application(key):
    from aiohttp import web
    if not valid_key(key):
        raise ValueError
    active = asyncio.Semaphore(4)
    image = asyncio.Semaphore(1)
    auth_lock = asyncio.Lock()

    async def route(request):
        token = request.headers.get("Authorization", "")
        if not token.isascii() or not hmac.compare_digest(token, "Bearer " + key):
            return web.Response(status=401)
        drawing = request.path == "/v1/image"
        if request.content_type != "application/json" or request.headers.get("Content-Encoding"):
            return web.Response(status=415)
        if active.locked() or (drawing and image.locked()):
            return web.Response(status=429)
        async with active:
            try:
                body = await asyncio.wait_for(request.json(), 15)
                if drawing:
                    jpeg = None
                    if set(body) == {"bed_jpeg"}:
                        jpeg = body["bed_jpeg"]
                        check_jpeg(jpeg)
                        prompt = _BED_PROMPT
                    else:
                        prompt = body["prompt"]
                        if set(body) != {"prompt"} or not isinstance(prompt, str) or not 1 <= len(prompt) <= 4000:
                            raise ValueError
                else:
                    if body.get("stream") is not True:
                        raise ValueError
                    body = request_body(body)
            except Exception:
                return web.Response(status=400)
            try:
                async with auth_lock:
                    credential, origin = await asyncio.to_thread(login)
                if drawing:
                    async with image:
                        png = await asyncio.to_thread(generate, prompt, credential, origin, jpeg)
                        return web.json_response({"png": png}, headers={"Cache-Control": "no-store"})
                return await relay(request, body, credential, origin)
            except Exception:
                return web.json_response({"error": {"message": "source_unavailable"}}, status=503)

    app = web.Application(client_max_size=MAX_BODY)
    app.router.add_post("/v1/responses", route)
    app.router.add_post("/v1/image", route)
    return app


async def start(key):
    from aiohttp import web
    runner = web.AppRunner(application(key), access_log=None, shutdown_timeout=8, auto_decompress=False)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", 18749).start()
    except BaseException:
        await runner.cleanup()
        raise
    return runner


def draw(prompt, key, *, bed_jpeg=None):
    import httpx
    if not valid_key(key):
        raise ValueError
    with httpx.Client(timeout=315, trust_env=False, follow_redirects=False) as client:
        body = {"prompt": prompt} if bed_jpeg is None else {"bed_jpeg": bed_jpeg}
        r = client.post(BASE + "/image", json=body, headers={"Authorization": "Bearer " + key})
        if r.status_code != 200 or len(r.content) > MAX_BODY:
            raise ValueError
        return r.json()["png"]
