"""In-memory COROS double. Synthetic tool examples, not verified live formats."""

import base64
import hashlib
import json
import re
import time
from datetime import datetime, timedelta, timezone
from itertools import count
from urllib.parse import parse_qsl, urlencode, urlsplit

import anyio
import httpx2 as httpx


_US = "https://mcpus.coros.com"
_MCP = _US + "/mcp"
_LOCAL_ZONE = timezone(timedelta(hours=7))
_SESSIONS = "/api/v1/cli/login-sessions"
_CLIENT = "fake-client-0000000000000001"
_SLEEP = "querySleepOverview"
_SPORTS = "querySportRecords"
_STEPS = "queryDailyHealthData"
_LAB = "queryEvoLab"
_METRICS = {
    "steps": "Steps: 4200\nCalories: 120 kcal\nExercise Time: 30 min",
    "heartRate": "Average Heart Rate: 70 bpm",
    "stress": "Average Stress: 40",
    "weight": "Weight: 69.5 kg",
    "sleep": "Daily Sleep: 420 min",
}
_DAILY = {
    "querySleepStages": "Deep Sleep: 80 min\nLight Sleep: 240 min\nREM Sleep: 100 min\nAwake Time: 5 min",
    "querySleepHrv": "Average HRV: 40 ms",
    "queryStressTimeSeries": _METRICS["stress"],
    "queryHeartRateTimeSeries": _METRICS["heartRate"],
    "queryHealthCheckTimeSeries": "SpO2: 98%",
    "queryTrainingSchedule": "Scheduled Workouts: 2",
}
_SECTIONS = {
    "overview": "VO2 Max: 43 ml/kg/min",
    "recovery": "Recovery: 75%",
    "trainingLoad": "Training Load: 30",
}


def _require(condition):
    if not condition:
        raise ValueError("invalid_fake_request")


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _object(req):
    obj = json.loads(req.content, object_pairs_hook=_unique)
    _require(type(obj) is dict)
    return obj


def _form(req):
    return _unique(parse_qsl(req.content.decode("utf-8"), keep_blank_values=True, strict_parsing=True))


def _tools(bad_schema, nullable):
    def tool(name, **extra):
        read = name != "saveWeight"
        props = {"startDate": "string", "endDate": "string"} if read else {}
        props.update(extra)
        fields = {key: {"type": kind} for key, kind in props.items()}
        if "days" in fields:
            fields["days"]["default"] = 7
        if nullable and "startDate" in fields:
            fields["startDate"]["type"] = [props["startDate"], "null"]
        return {
            "name": name, "description": "Offline test tool",
            "inputSchema": {"type": "object", "properties": fields},
            "annotations": {"readOnlyHint": read, "destructiveHint": not read},
        }

    return [
        tool(_SLEEP, startDate="integer" if bad_schema else "string", days="integer"),
        tool(_SPORTS, limit="integer"),
        tool(_STEPS, metrics="string", days="integer"),
        *(tool(name, days="integer") for name in _DAILY),
        tool(_LAB, section="string", days="integer"),
        tool("saveWeight", happenDay="string", weightKg="number"),
    ]


def _reading(name, args, today):
    if name == _LAB:
        section = args.get("section")
        _require(type(section) is str and section in _SECTIONS)
        if section == "trainingLoad":
            _require(set(args) == {"section", "days"} and type(args["days"]) is int and args["days"] == 7)
            return f"{today}\n{_SECTIONS[section]}"
        if set(args) == {"section"}:
            return f"{today}\n{_SECTIONS[section]}"
    day = args.get("startDate")
    _require(isinstance(day, str) and re.fullmatch(r"[0-9]{8}", day))
    when = datetime.strptime(day, "%Y%m%d").date()
    _require(args.get("endDate") == day)
    fields = set(args) - {"startDate", "endDate"}
    if name == _SPORTS:
        _require(fields == {"limit"} and type(args["limit"]) is int and args["limit"] == 20)
    elif name == _STEPS:
        _require(fields == {"metrics"} and type(args["metrics"]) is str and args["metrics"] in _METRICS)
        return f"{when}\n{_METRICS[args['metrics']]}"
    elif name == _LAB:
        _require(fields == {"section"})
        return f"{when}\n{_SECTIONS[section]}"
    else:
        _require(not fields and (name == _SLEEP or name in _DAILY))
    if name == _SLEEP:
        return (
            f"Sleep Overview\n\n{when}\nSleep Score: 84\n"
            "Daily Sleep: 7h 40min (incl. naps)\nMain Sleep (asleep): 7h 20min\n"
            "Deep Sleep Ratio: 24%\nLight Sleep Ratio: 57%\nREM Ratio: 18%\nAwake Time: 10 min\n"
            f"Main Sleep Window: {when - timedelta(days=1)} 23:15 - {when} 06:45\nNaps Total: 20 min"
        )
    if name == _SPORTS:
        return (
            f"Sport Records — {when} to {when} (1 records)\n\n1. Sport(8001) — {when}\n"
            "   Duration: 1:03:30 | Distance: 10.00 km\n   Average Pace: 6:21 /km"
        )
    return f"{when}\n{_DAILY[name]}"


class _Transport(httpx.MockTransport):
    """MockTransport does not implement HTTP read timeouts on its own."""

    def __init__(self, fake):
        super().__init__(fake._reply)
        self.fake = fake

    def _wait(self, request):
        path = request.url.path
        if path.startswith(_SESSIONS + "/"):
            path = _SESSIONS + "/:session/claim"
        self.fake.requests.append(request.method + " " + path)
        delay = self.fake.delay
        limit = (request.extensions.get("timeout") or {}).get("read")
        if limit is not None and delay > limit:
            raise httpx.ReadTimeout("simulated_timeout", request=request)
        return delay

    def handle_request(self, request):
        if delay := self._wait(request):
            time.sleep(delay)
        return super().handle_request(request)

    async def handle_async_request(self, request):
        if delay := self._wait(request):
            await anyio.sleep(delay)
        return await super().handle_async_request(request)


class FakeCoros:
    """Use one test instance per owner. Each transport shares its state."""

    _serials = count(1)

    def __init__(self, *, offline_access=True, separate_revoke=False, today=None):
        self.calls = []
        self.requests = []
        self.methods = []
        self.modern = self.nullable = False
        self.today = today
        self.offline_access = offline_access
        # Simulate an issuer that omits a grant, or leaves its refresh token unchanged.
        self.issue_refresh = self.rotate_refresh = True
        self.separate_revoke = separate_revoke
        self.deny_refresh_revoke = self.deny_access_revoke = False
        self.refresh_revokes = self.access_revokes = 0
        self.refreshes = 0
        self.revokes = 0
        self.reject_once = self.reject_all = self.bad_state = False
        self.bad_schema = self.deny_revoke = self.bad_host = False
        self.delay = 0.0
        self._registration = None
        self._session = self._ticket = self._code = None
        self._access = self._refresh = None

    def transport(self):
        return _Transport(self)

    @property
    def alive(self):
        return self.access_alive or self.refresh_alive

    @property
    def access_alive(self):
        return self._access is not None

    @property
    def refresh_alive(self):
        return self._refresh is not None

    def _id(self, kind):
        return f"fake-{kind}-{next(self._serials):032d}"

    def _reply(self, req):
        try:
            return self._dispatch(req)
        except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
            return httpx.Response(400, json={"error": "invalid_request"})

    def _dispatch(self, req):
        url, method = req.url, req.method
        _require(url.scheme == "https" and url.host in {"mcp.coros.com", "mcpus.coros.com"})
        _require(url.port in (443, None) and not url.userinfo)
        path = url.path
        scopes = ["openid", "mcp.tools"]
        grants = ["authorization_code"]
        if self.offline_access:
            scopes.append("offline_access")
            grants.append("refresh_token")
        resource = "/.well-known/oauth-protected-resource"
        if method == "GET" and path in (resource, resource + "/mcp"):
            return httpx.Response(200, json={
                "resource": _MCP if path.endswith("/mcp") else _US, "authorization_servers": [_US],
                "scopes_supported": scopes, "bearer_methods_supported": ["header"],
            })
        if method == "GET" and path == "/.well-known/oauth-authorization-server":
            return httpx.Response(200, json={
                "issuer": "https://wrong.invalid" if self.bad_host else _US,
                "registration_endpoint": _US + "/connect/register",
                "authorization_endpoint": _US + "/oauth2/authorize",
                "token_endpoint": _US + "/oauth2/token",
                "revocation_endpoint": _US + "/oauth2/revoke",
                "code_challenge_methods_supported": ["S256"],
                "token_endpoint_auth_methods_supported": ["none", "client_secret_basic", "client_secret_post"],
                "response_types_supported": ["code"],
                "grant_types_supported": grants,
                "scopes_supported": scopes,
            })
        if path == "/mcp":
            return self._mcp(req)
        if method == "POST" and path == "/connect/register":
            data = _object(req)
            _require(data.get("token_endpoint_auth_method") == "none")
            _require(type(data["redirect_uris"]) is list and len(data["redirect_uris"]) == 1)
            uri = urlsplit(data["redirect_uris"][0])
            _require(uri.scheme == "https" or (uri.scheme == "http" and uri.hostname in ("127.0.0.1", "localhost", "::1")))
            _require(uri.hostname and not (uri.fragment or uri.username or uri.password))
            scope = data.get("scope", " ".join(scopes))
            _require(type(scope) is str and "mcp.tools" in scope.split() and set(scope.split()) <= set(scopes))
            self._registration = dict(data, client_id=_CLIENT, scope=scope)
            return httpx.Response(201, json=self._registration)
        if method == "POST" and path == _SESSIONS:
            _require(self._registration and _object(req)["clientId"] == _CLIENT)
            sid, poll = self._id("session"), self._id("poll")
            self._session = (sid, poll)
            expires = datetime.now(timezone.utc) + timedelta(minutes=5)
            return httpx.Response(200, json={
                "sessionId": sid, "pollToken": poll, "loginUrl": _US + "/cli/login?sessionId=" + sid,
                "expiresAt": expires.isoformat(timespec="seconds").replace("+00:00", "Z"),
                "intervalSeconds": 1,
            })
        if method == "POST" and self._session and path == f"{_SESSIONS}/{self._session[0]}/claim":
            _require(not req.content and req.headers["X-Poll-Token"] == self._session[1])
            self._session = None
            self._ticket = self._id("ticket")
            return httpx.Response(200, json={"status": "authorized", "loginTicket": self._ticket})
        if method == "GET" and path == "/oauth2/authorize":
            return self._authorize(_unique(url.params.multi_items()))
        if method == "POST" and path == "/oauth2/token":
            return self._token(_form(req))
        if method == "POST" and path == "/oauth2/revoke":
            return self._revoke(_form(req))
        return httpx.Response(404, json={"error": "not_found"})

    def _revoke(self, args):
        _require(args.get("client_id", _CLIENT) == _CLIENT and args.get("token"))
        self.revokes += 1
        access = args["token"] == self._access
        refresh = args["token"] == self._refresh
        # Count attempted revocations of live tokens, including simulated failures.
        self.access_revokes += int(access)
        self.refresh_revokes += int(refresh)
        if self.deny_revoke or (access and self.deny_access_revoke) or (refresh and self.deny_refresh_revoke):
            return httpx.Response(503, json={"error": "unavailable"})
        if access or (refresh and not self.separate_revoke):
            self._access = None
        if refresh or (access and not self.separate_revoke):
            self._refresh = None
        return httpx.Response(200)

    def _authorize(self, params):
        _require(self._ticket and params["login_ticket"] == self._ticket)
        _require(params["client_id"] == _CLIENT and params["response_type"] == "code")
        uri = params["redirect_uri"]
        _require(uri in self._registration["redirect_uris"])
        _require(params["state"] and params["code_challenge_method"] == "S256")
        _require(re.fullmatch(r"[0-9a-zA-Z_-]{43}", params["code_challenge"]))
        _require(params["resource"] == _MCP)
        scope = params.get("scope", self._registration["scope"])
        _require("mcp.tools" in scope.split() and set(scope.split()) <= set(self._registration["scope"].split()))
        self._ticket = None
        code = self._id("code")
        self._code = (code, params["code_challenge"], uri)
        self._scope = scope
        answer = urlencode({"code": code, "state": "wrong-state" if self.bad_state else params["state"]})
        return httpx.Response(302, headers={"Location": uri + ("&" if "?" in uri else "?") + answer})

    def _token(self, params):
        _require(params["client_id"] == _CLIENT and params["resource"] == _MCP)
        if params["grant_type"] == "authorization_code":
            _require(self._code and params["code"] == self._code[0])
            _require(params["redirect_uri"] == self._code[2])
            verifier = params["code_verifier"]
            _require(re.fullmatch(r"[0-9A-Za-z._~-]{43,128}", verifier))
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).decode().rstrip("=")
            _require(challenge == self._code[1])
            self._code = None
        else:
            _require(self.offline_access and params["grant_type"] == "refresh_token")
            if not self._refresh or params["refresh_token"] != self._refresh:
                return httpx.Response(400, json={"error": "invalid_grant"})
            self.refreshes += 1
        self._access = self._id("access")
        result = {"access_token": self._access, "token_type": "Bearer", "expires_in": 2592000, "scope": self._scope}
        if params["grant_type"] == "authorization_code" or self.rotate_refresh:
            eligible = self.offline_access and self.issue_refresh and "offline_access" in self._scope.split()
            self._refresh = self._id("refresh") if eligible else None
            if self._refresh:
                result["refresh_token"] = self._refresh
        return httpx.Response(200, json=result, headers={"Cache-Control": "no-store"})

    def _mcp(self, req):
        auth = req.headers.get("authorization", "")
        reject = auth.startswith("Bearer ") and self.reject_once
        if reject:
            self.reject_once = False
        if reject or self.reject_all or not self._access or auth != "Bearer " + self._access:
            metadata = f"https://{req.url.host}/.well-known/oauth-protected-resource/mcp"
            return httpx.Response(401, headers={"WWW-Authenticate": f'Bearer resource_metadata="{metadata}"'})
        if req.method != "POST":
            return httpx.Response(405, headers={"Allow": "POST"})
        body = _object(req)
        _require(body["jsonrpc"] == "2.0")
        method = body["method"]
        _require(type(method) is str)
        self.methods.append(method)
        if method == "notifications/initialized" and not self.modern:
            return httpx.Response(202)
        reply = {"jsonrpc": "2.0", "id": body["id"]}
        if method == "server/discover" and self.modern:
            result = {"supportedVersions": ["2026-07-28"], "capabilities": {"tools": {"listChanged": False}},
                      "resultType": "complete", "ttlMs": 0, "cacheScope": "private",
                      "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "fake-coros", "version": "1.0.0"}}}
        elif method == "initialize" and not self.modern:
            result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {"listChanged": False}},
                      "serverInfo": {"name": "fake-coros", "version": "1.0.0"}}
        elif method == "tools/list":
            result = {"tools": _tools(self.bad_schema, self.nullable)}
            if self.modern:
                result.update(resultType="complete", ttlMs=0, cacheScope="private")
        elif method == "tools/call":
            params = body["params"]
            name = params["name"]
            args = params.get("arguments", {})
            _require(type(name) is str and type(args) is dict)
            self.calls.append((name, args))
            try:
                today = self.today or datetime.now(_LOCAL_ZONE).date()
                result = {"isError": False, "content": [{"type": "text", "text": _reading(name, args, today)}]}
            except (ValueError, OverflowError):
                result = {"isError": True, "content": [{"type": "text", "text": "test_request_denied"}]}
            if self.modern:
                result["resultType"] = "complete"
        else:
            return httpx.Response(200, json={**reply, "error": {"code": -32601, "message": "unknown_method"}})
        return httpx.Response(200, json={**reply, "result": result})
