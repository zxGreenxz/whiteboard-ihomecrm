"""Private pairing mount for Hermes 1.1.1. No listener, plugin discovery or login routes.

The host must supply Hermes native login/refresh/logout in this same process and
dedicated home, with a verified Nous provider. Pin the owner out of band. Mount
this ASGI object at the root with the original HTTPS scope, without access/body
logging or CORS. The connector is a separate read-only, bytecode-free mount.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
from types import SimpleNamespace
from uuid import uuid4

PAIR = "/api/plugins/hermes-mobile-app-connector/pair"
_CONFIG = {"security": {"allow_lazy_installs": False}, "plugins": {"enabled": []}}
_DATA = Path("plugin-data") / "hermes-mobile-push"
# NousResearch/hermes-official-plugins 104633dfa7e0f3a8e9fe20462ddc7dd3f16c0060.
_FILES = {
    "plugin.yaml": "b09d8f3e3580fc771122c1fee697a0f2be0078ddbb74a52611da3ba5ec01e381",
    "dashboard/pair_api.py": "1a81cec4b8df0f2ea54eeedce43fd808dec5963063220f46d6009a609ca46276",
    "push/pairing.py": "b9082ca0eef731387f5f92b7c85dda63ede1fd2063b1884f668f44565cef9575",
    "push/privacy.py": "081ebda6479464025e39a772d79dc4c80d884db3f5a0278cd5b801d31094839b",
}


def _require(ok):
    if not ok:
        raise ValueError("invalid_companion")


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _https(value, *, origin=False):
    _require(isinstance(value, str) and len(value) <= 1024)
    match = re.fullmatch(r"https://([a-z0-9.-]+)((?:/[A-Za-z0-9._~-]+)*)", value)
    _require(match and len(match[1]) <= 253 and (not origin or not match[2]))
    labels = match[1].split(".")
    _require(len(labels) > 1 and re.fullmatch("[a-z]{2,63}", labels[-1]))
    _require(all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", s) for s in labels))
    _require(not {".", ".."}.intersection(match[2].split("/")))
    return match[1]


def principal_pin(session):
    """Digest an already verified Session at enrollment, never from client input."""
    fields = [session.provider, session.issuer, session.user_id, session.org_id]
    _require(all(isinstance(v, str) and v.isprintable() and v.strip() == v for v in fields))
    _require(fields[0] == "nous" and fields[1] and fields[2])
    raw = json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha256(raw).hexdigest()


def _private(path, *, directory=False):
    info = path.lstat()
    _require(path.resolve(strict=True) == path and info.st_uid == os.geteuid())
    if directory:
        _require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700)
    else:
        _require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600
                 and info.st_nlink == 1 and info.st_size <= 4096)


def _check_home(home):
    from hermes_constants import get_default_hermes_root, get_hermes_home, profile_name_for_home

    root = home.parent.parent
    _require(root == Path.home() / ".hermes" == get_default_hermes_root())
    _require(home == root / "profiles" / "owner" == get_hermes_home()
             and os.environ.get("HERMES_HOME") == str(home) and profile_name_for_home(home) == "owner")
    _require(os.environ.get("HERMES_DISABLE_LAZY_INSTALLS") == "1")
    _require(not any(k in os.environ for k in (
        "HERMES_MANAGED_DIR", "HERMES_CONFIG_PATH", "HERMES_ENV_PATH", "HERMES_DASHBOARD_SESSION_TOKEN",
        "HERMES_MOBILE_PUSH_INSTALL_KEY", "HERMES_MOBILE_PUSH_RELAY_URL")))
    _private(home.parent, directory=True)
    for base, filename in ((home, "pairing.json"), (root, "preview_key")):
        _private(base, directory=True)
        for name in ("plugins", ".env", "gateway.json"):
            _require(not os.path.lexists(base / name))
        for folder in (base / "plugin-data", base / _DATA):
            if os.path.lexists(folder):
                _private(folder, directory=True)
        for name in (filename, filename + ".lock"):
            path = base / _DATA / name
            if os.path.lexists(path):
                _private(path)
    config = home / "config.yaml"
    _private(config)
    # Deliberately a tiny JSON subset of YAML in a single-purpose, isolated process.
    obj = json.loads(config.read_bytes(), object_pairs_hook=_unique)
    _require(obj == _CONFIG and obj["security"]["allow_lazy_installs"] is False)
    _require(not os.path.lexists(root / "config.yaml") and not os.path.lexists("/etc/hermes/config.yaml"))


def _load(connector, home):
    # pair_api imports its two siblings by filename. Refuse a mutable mount or
    # cached bytecode so those imports can only execute the source pinned here.
    _require(connector.is_absolute() and sys.pycache_prefix is None and sys.dont_write_bytecode)
    for name, expected in _FILES.items():
        path = connector / name
        _require(path.resolve(strict=True) == path and path.is_file() and path.stat().st_size < 131072)
        _require(os.statvfs(path).f_flag & os.ST_RDONLY)
        _require(not os.path.lexists(path.parent / "__pycache__"))
        _require(hashlib.sha256(path.read_bytes()).hexdigest() == expected)
    name = "_owner_pair_" + uuid4().hex
    spec = importlib.util.spec_from_file_location(name, connector / "dashboard/pair_api.py")
    api = importlib.util.module_from_spec(spec)
    sys.modules[name] = api
    try:
        spec.loader.exec_module(api)
    finally:
        for suffix in ("", "_pairing", "_privacy"):
            sys.modules.pop(name + suffix, None)
    # These modules belong exclusively to this mount. No access to gateway
    # config, secret overlays or live gateway reconciliation on POST/DELETE.
    api.home = lambda requested=None: home
    api.reconcile_running_gateway = lambda target_home: None
    api._pairing.configured_extra = lambda home=None: {}
    api._pairing.read_secret = lambda name, default="": default
    return api


class _Reject(Exception):
    def __init__(self, status):
        self.status = status


def _headers(scope, origin):
    if (scope["path"] != PAIR or scope.get("raw_path", PAIR.encode()) != PAIR.encode()
            or scope.get("root_path")):
        raise _Reject(404)
    if scope["method"] not in ("GET", "POST", "DELETE"):
        raise _Reject(405)
    if scope.get("query_string", b"") not in (b"", b"profile=owner"):
        raise _Reject(403)
    headers = {}
    for k, v in scope["headers"]:
        name = k.decode("ascii").lower()
        if name in headers:
            raise _Reject(400)
        headers[name] = v.decode("latin1")
    if (scope.get("scheme") != "https" or headers.get("host") != origin[8:]
            or headers.get("origin", origin) != origin
            or headers.get("sec-fetch-site", "none") not in ("same-origin", "none")
            or {"cookie", "x-hermes-session-token", "content-encoding"} & headers.keys()):
        raise _Reject(403)
    bearer = re.fullmatch(r"Bearer ([A-Za-z0-9._~+/-]{1,8192}=*)", headers.get("authorization", ""))
    if not bearer:
        raise _Reject(401)
    if scope["method"] == "POST" and not re.fullmatch(
            r"application/json(?:\s*;\s*charset=utf-8)?", headers.get("content-type", "").lower()):
        raise _Reject(415)
    return bearer[1]


async def _body(request, relay_url):
    raw = bytearray()
    async for part in request.stream():
        if len(raw) + len(part) > 4096:
            raise _Reject(413)
        raw.extend(part)
    if request.method != "POST":
        if raw:
            raise _Reject(400)
        return
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
        _require(type(data) is dict and set(data) <= {"relay_url", "install_key"})
        _require(data.get("relay_url") == relay_url)
        key = data.get("install_key")
        _require(key is None or (isinstance(key, str) and re.fullmatch("[A-Za-z0-9_-]{32,256}", key)))
    except (ValueError, RecursionError):
        raise _Reject(400) from None
    return bytes(raw)


def _authorize(request, token, pin):
    from hermes_cli import webapp_sign_in
    from hermes_cli.dashboard_auth.base import Session
    from hermes_cli.dashboard_auth.middleware import verify_bearer

    # Require this listener's revocable native login too. A deployment token or
    # a stand-alone IdP machine pass must not open pairing on its own.
    if not webapp_sign_in.applies(request) or not webapp_sign_in.token_works_alone(request, token):
        raise _Reject(401)
    session = verify_bearer(request, token)
    if (not isinstance(session, Session) or not hmac.compare_digest(session.access_token, token)
            or not session.expires_at > time.time() or not webapp_sign_in.token_works_alone(request, token)):
        raise _Reject(401)
    if session.provider != "nous" or not hmac.compare_digest(principal_pin(session), pin):
        raise _Reject(403)


class _Pairing:
    def __init__(self, api, home, origin, relay_url, owner_pin, enabled):
        self.state = SimpleNamespace(auth_required=True, ui_surface="webapp", webapp_home=home)
        self.api, self.home, self.origin = api, home, origin
        self.relay_url, self.pin, self.enabled = relay_url, owner_pin, enabled

    async def _dispatch(self, scope, receive):
        from starlette.requests import Request

        token = _headers(scope, self.origin)
        # No inherited session, route exemptions or proxy-supplied identity.
        scope = dict(scope, app=self, state={})
        request = Request(scope, receive)
        raw = await _body(request, self.relay_url)
        _check_home(self.home)
        await asyncio.to_thread(_authorize, request, token, self.pin)
        _check_home(self.home)
        if request.method == "DELETE":
            # Allow authenticated revocation even when new pairing is disabled.
            result = await asyncio.to_thread(self.api.delete_pair)
            _require(not result["paired"] and not os.path.lexists(self.home / _DATA / "pairing.json"))
        else:
            if self.enabled() is not True:
                raise _Reject(403)
            result = await asyncio.to_thread(self.api.get_pair)
            _require(result["relay_url"] in (None, self.relay_url))
            if request.method == "POST":
                for base in (self.home, self.home.parent.parent):
                    for path in (base / "plugin-data", base / _DATA):
                        path.mkdir(mode=0o700, exist_ok=True)
                        _private(path, directory=True)

                async def buffered():
                    return {"type": "http.request", "body": raw}

                result = await self.api.post_pair(Request(scope, buffered))
                _check_home(self.home)
                _require(result["relay_url"] == self.relay_url and result["source"] == "plugin")
                return result
        return {k: result[k] for k in ("paired", "install_id", "relay_url", "source", "notifications_ready")}

    async def __call__(self, scope, receive, send):
        if scope["type"] == "websocket":
            return await send({"type": "websocket.close", "code": 1008, "reason": "Chỉ thông báo"})
        if scope["type"] == "lifespan":
            while True:
                event = await receive()
                if event["type"] == "lifespan.shutdown":
                    return await send({"type": "lifespan.shutdown.complete"})
                await send({"type": "lifespan.startup.complete"})
        if scope["type"] != "http":
            raise RuntimeError("invalid_scope")
        from starlette.exceptions import HTTPException
        from starlette.responses import JSONResponse

        try:
            data = await self._dispatch(scope, receive)
            status = 200
        except _Reject as exc:
            status = exc.status
        except HTTPException as exc:
            status = exc.status_code if exc.status_code in (400, 409, 415) else 503
        except Exception:
            status = 503
        if status != 200:
            data = {"detail": "Chỉ thông báo" if status in (404, 405) else "Không thể ghép máy."}
            if status == 401:
                data["error"] = "session_expired"
        response = JSONResponse(data, status_code=status, headers={
            "cache-control": "no-store", "x-content-type-options": "nosniff",
        })
        await response(scope, receive, send)


def create_app(*, home, connector, origin, relay_url, owner_pin, enabled=lambda: False):
    """Construct once in an isolated Linux process. Never starts a service."""
    from hermes_cli.version_info import get_version_info

    build = get_version_info()
    _require(sys.platform == "linux" and os.geteuid() != 0 and build.base_version == "1.1.1"
             and build.commit == "4f19896848cf7d09d934ec99c12f1c2e6c7de6ec")
    _require(_https(origin, origin=True) != _https(relay_url))
    _require(callable(enabled) and re.fullmatch("[0-9a-f]{64}", owner_pin))
    home = Path(home)
    _check_home(home)
    return _Pairing(_load(Path(connector), home), home, origin, relay_url, owner_pin, enabled)
