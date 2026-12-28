"""Authenticated COROS session with explicit pairing and fixed health queries only.

The official Python MCP SDK handles pairing and resource access. An explicit
one-shot refresh stays outside its token manager. The phone handoff mirrors
COROS-MCP/skill/coros_mcp_login_gateway/scripts/coros_mcp_login.py.
No HTTP or public callback listener is needed.
"""
from __future__ import annotations
import asyncio
import datetime as dt
import logging
import math
import re
import secrets
import time
from contextlib import asynccontextmanager
from urllib.parse import urlsplit, parse_qs, urlencode

import httpx2 as http
import mcp
from mcp import types
from mcp.client.oauth import (
    InMemoryOAuthStore, OAuthApp, OAuthSteps, ServerSettings, StepContext, Tokens, issuer_hash
)
from mcp.client.streamable_http import streamable_http_client
from .common import MAX_OUTPUT, ORIGINS, Stop, need, strict_json, today, calendar_day
from .catalog import METRICS, build, supports
from .projection import project

BASE = "https://mcp.coros.com"
PRM = "/.well-known/oauth-protected-resource/mcp"
AS = "/.well-known/oauth-authorization-server"
SESSION = "/api/v1/cli/login-sessions"
CALLBACK = "http://127.0.0.1:43123/{issuer_hash}/callback"
IDENTITY = "local-owner"
NAME = "Hermes Owner Health"
CONNECTION_TTL = 300
HTTP_LIMIT = 12
BODY_LIMIT = 1024*1024

def silence():
    # The dedicated service process does not share a logger or telemetry with Hermes/CRM.
    logging.disable(1000)
    asyncio.get_running_loop().set_exception_handler(lambda loop, context: None)

def host_only(url):
    need(type(url) is str and url in ORIGINS, "origin")
    return url

def scalar(v, upper=4096):
    need(type(v) is str and bool(v) and len(v) <= upper and v.isascii() and
         not re.search(r"[\x00-\x20\x7f]", v), "malformed")
    return v

def only(q, key):
    need(type(q.get(key)) is list and len(q[key]) == 1, "malformed")
    return scalar(q[key][0])

def url_parts(url, issuer):
    parts=urlsplit(scalar(url, 8192))
    need(parts.scheme=="https" and parts.netloc==host_only(issuer)[8:] and not parts.fragment,
         "origin")
    return parts

def validate_resource(meta, origin):
    need(meta.get("resource") == host_only(origin)+"/mcp" and
         meta.get("authorization_servers")==[origin] and
         "mcp.tools" in meta.get("scopes_supported",[]), "origin")

def check_endpoints(meta, origin):
    host_only(origin)
    need(meta.issuer==origin and meta.token_endpoint==origin+"/oauth2/token" and
         meta.revocation_endpoint==origin+"/oauth2/revoke","origin")

SCOPES = ("openid", "mcp.tools")
RENEWABLE_SCOPES = SCOPES + ("offline_access",)
REFRESH_TTL = 180 * 86400

def check_tokens(token, origin, *, renewable=False):
    need(token and token.resource == origin+"/mcp", "origin")
    check_endpoints(token.authorization_server, origin)
    need(token.token_type.lower()=="bearer" and token.client and token.client.issuer == origin and
         token.client.token_endpoint_auth_method == "none" and not token.client.client_secret, "token")
    scalar(token.client.client_id)
    allowed = RENEWABLE_SCOPES if renewable else SCOPES
    need("mcp.tools" in token.scopes and set(token.scopes)<=set(allowed)
         and len(token.scopes)==len(set(token.scopes)), "scope")
    if token.refresh_token is not None:
        # The issuer can grant a narrower access scope. An explicit renewal
        # request and an actual refresh credential are both still required.
        need(renewable and set(token.requested_scopes)==set(RENEWABLE_SCOPES)
             and token.refresh_token != token.access_token, "scope")
        scalar(token.refresh_token, 24576)
    scalar(token.access_token, 24576)
    need(math.isfinite(token.issued_at) and token.issued_at>0 and
         token.expires_at is not None and token.expires_at > token.issued_at and
         token.expires_at-token.issued_at <= 31*86400, "expiry")

def _access_only(token):
    """Keep the renewal credential out of the SDK, including its in-memory vault."""
    return token.model_copy(update={"refresh_token": None, "extra": {},
        "scopes": tuple(s for s in token.scopes if s != "offline_access")})

def _stored_token(origin, record):
    host_only(origin)
    need(type(record) is str and 0 < len(record) < 48 * 1024, "invalid")
    data = strict_json(record)  # Reject duplicate keys before parsing the SDK's typed record.
    need(type(data.get("issued_at")) in (int,float) and type(data.get("expires_at")) in (int,float),
         "invalid")
    try:
        token = Tokens.model_validate_json(record)
    except ValueError:
        raise Stop("invalid") from None
    check_tokens(token, origin, renewable=token.refresh_token is not None)
    need(not token.extra and not token.model_extra and not token.client.model_extra and
         not token.authorization_server.model_extra and token.client.metadata is None and
         not token.client.client_secret and token.client.kind=="dynamic" and
         set(token.requested_scopes)<=set(RENEWABLE_SCOPES), "invalid")
    return token

def grant_info(origin, record) -> tuple[int, int | None]:
    """Unix seconds. No network, discovery or SDK token installation."""
    token = _stored_token(origin, record)
    until = int(token.issued_at) + REFRESH_TTL if token.refresh_token is not None else None
    return int(token.expires_at), until

class PinnedSteps(OAuthSteps):
    def __init__(self, owner):
        self.owner=owner

    async def discover(self, ctx):
        self.owner.active()
        d=await super().discover(ctx)
        o=self.owner.origin
        meta=d.authorization_server
        check_endpoints(meta,o)
        need(d.resource==o+"/mcp" and meta.authorization_endpoint==o+"/oauth2/authorize"
             and meta.registration_endpoint==o+"/connect/register" and
             "S256" in meta.code_challenge_methods_supported and
             "none" in meta.token_endpoint_auth_methods_supported and
             set(self.owner.scopes)<=set(meta.scopes_supported), "metadata")
        return d

    async def get_client(self, ctx, discovery, requested):
        self.owner.active()
        need(self.owner.linking and set(requested)==set(self.owner.scopes), "consent")
        result=await super().get_client(ctx,discovery,requested)
        need(result.token_endpoint_auth_method=="none" and not result.client_secret and
             result.issuer==self.owner.origin,"client")
        return result

    async def select_scopes(self, ctx, discovery):
        return list(self.owner.scopes)

    async def finish_authorization(self, ctx, pending, callback_url, **params):
        self.owner.active()
        need(self.owner.linking and time.monotonic()<self.owner.deadline, "expired")
        t=await super().finish_authorization(ctx,pending,callback_url,**params)
        # Retain the pair for independent revocation, even if the grant is invalid.
        clean=t.model_copy(update={"extra":{}})
        self.owner.issued=(ctx,clean)
        check_tokens(t,self.owner.origin,renewable=self.owner.scopes==RENEWABLE_SCOPES)
        if clean.refresh_token is None:
            # No refresh grant. Export an ordinary access-only record even if the
            # issuer echoed the requested scope in its response.
            clean=_access_only(clean)
            self.owner.issued=(ctx,clean)
        self.owner.active()
        need(time.monotonic()<self.owner.deadline, "expired")
        # Don't retain the ID token, profile attributes or arbitrary server metadata.
        return _access_only(clean)

    async def refresh(self, ctx, tokens, **params):
        raise Stop("reauth")

    async def revoke(self, ctx, tokens):
        # An unusable credential still needs to be revoked.
        check_endpoints(tokens.authorization_server,self.owner.origin)
        return await super().revoke(ctx,tokens)

def new_transport():
    return http.AsyncHTTPTransport(trust_env=False,retries=0)

def endpoint_client(transport,hook,auth=None,observe=None):
    return http.AsyncClient(transport=transport(),auth=auth,timeout=HTTP_LIMIT,
           headers={"Accept-Encoding":"identity"},trust_env=False,follow_redirects=False,
           event_hooks={"request":[hook],"response":([observe] if observe else []) + [reject_redirect]})

async def reject_redirect(response):
    need(response.status_code!=429, "rate")
    need(not response.is_redirect, "redirect")
    size=response.headers.get("content-length","0")
    need(size.isdigit() and int(size)<=BODY_LIMIT, "size")

async def body_data(response,limit=65536):
    need(response.status_code in (200,201) and
         response.headers.get("content-type","").partition(";")[0].strip().lower()=="application/json",
         "network")
    data=bytearray()
    async for chunk in response.aiter_bytes():
        need(len(data)+len(chunk)<=limit,"size")
        data.extend(chunk)
    return strict_json(bytes(data))

async def resolve(transport=new_transport):
    async def global_only(request):
        need(request.method=="GET" and str(request.url)==BASE+PRM and
             "authorization" not in request.headers, "origin")
    async with endpoint_client(transport,global_only) as client:
        async with client.stream("GET",BASE+PRM) as resp:
            meta=await body_data(resp)
    origins=meta.get("authorization_servers")
    need(type(origins) is list and len(origins)==1,"origin")
    validate_resource(meta,origins[0])
    return origins[0]

async def settle(job):
    """Finish a sent exchange or cleanup, even if timeout and Cancel arrive together."""
    while not job.done():
        try:
            await asyncio.shield(job)
        except asyncio.CancelledError:
            continue
        except Exception:
            break
    try:job.result()
    except (Exception,asyncio.CancelledError):pass

class Owner:
    def __init__(self, origin, *, transport=new_transport):
        self.origin=host_only(origin)
        self.transport=transport
        self.vault=InMemoryOAuthStore()
        self.lock=asyncio.Lock()
        self.stopped=False
        self.unauthorized=False
        self.linking=False
        self.deadline=0
        self.allow=None
        self.exposed=frozenset()
        self.issued_protocol=None
        self.issued=None
        self.discarding=False
        self.last_revocation=None
        self.pending_tokens=None
        self.may_be_authorized=False
        self.endpoint=origin+"/mcp"
        self._rotation_started=False
        self._configure(False)

    def _configure(self, renewable):
        self.scopes=RENEWABLE_SCOPES if renewable else SCOPES
        self.grants=["authorization_code","refresh_token"] if renewable else ["authorization_code"]
        self._settings=ServerSettings(scopes=self.scopes,client_registration="dynamic",
            issuer=self.origin,redirect_uri=CALLBACK,token_timeout=HTTP_LIMIT,
            registration_params={"token_endpoint_auth_method":"none","grant_types":list(self.grants)})
        self.sdk=OAuthApp(NAME,store=self.vault,steps=PinnedSteps(self),
                server_settings={self.endpoint:self._settings},
                http_client_factory=lambda: endpoint_client(self.transport,self.auth_guard))
        self.auth=self.sdk.auth(self.endpoint,user_id=IDENTITY)

    def active(self):
        need(not self.stopped,"stopped")

    async def auth_guard(self, request):
        uri=str(request.url)
        method=request.method
        o=self.origin
        need("authorization" not in request.headers and "cookie" not in request.headers, "auth")
        if uri==o+"/oauth2/revoke":
            need(method=="POST" and (self.stopped or self.discarding),"revoke")
            return
        self.active()
        if uri==o+"/mcp":
            need(method=="POST" and strict_json(await request.aread()).get("method")=="server/discover",
                 "discover")
            return
        if uri in (o+PRM,o+"/.well-known/oauth-protected-resource",o+AS,o+"/.well-known/openid-configuration"):
            need(method=="GET","metadata")
            return
        if uri==o+"/connect/register":
            need(method=="POST" and self.linking,"consent")
            data=strict_json(await request.aread())
            need(data.get("redirect_uris")==[CALLBACK.format(issuer_hash=issuer_hash(o))]
                 and data.get("token_endpoint_auth_method")=="none" and data.get("grant_types")==self.grants
                 and set(data.get("scope","").split())==set(self.scopes), "client")
            return
        if uri==o+"/oauth2/token":
            need(method=="POST" and self.linking and not self.may_be_authorized,"consent")
            form=parse_qs((await request.aread()).decode("ascii"),strict_parsing=True)
            need(only(form,"resource")==self.endpoint and only(form,"grant_type")==
                 "authorization_code", "scope")
            self.may_be_authorized=True
            return
        raise Stop("origin")

    async def probe(self):
        self.active()
        await self.auth.discover()
        return self.origin

    async def _cli(self, path, *, payload=None, headers=None):
        self.active()
        need(self.linking and time.monotonic()<self.deadline and
             re.fullmatch(r"/api/v1/cli/login-sessions(?:/[A-Za-z0-9_-]{1,160}/claim)?",path), "session")
        async def guard(request):
            need(str(request.url)==self.origin+path and request.method=="POST","origin")
        async with endpoint_client(self.transport,guard) as cli:
            async with cli.stream("POST",self.origin+path,json=payload,headers=headers) as r:
                return await body_data(r)

    async def _ticket(self, authorize, ticket):
        self.active()
        need(self.linking and time.monotonic()<self.deadline, "expired")
        parts=url_parts(authorize,self.origin)
        need(parts.path=="/oauth2/authorize","origin")
        url=authorize+"&"+urlencode({"login_ticket":scalar(ticket)})
        async with http.AsyncClient(transport=self.transport(),timeout=HTTP_LIMIT,trust_env=False,
                                    follow_redirects=False) as cli:
            async with cli.stream("GET",url) as response:
                need(response.status_code in (302,303) and len(response.headers.get_list("location"))==1,
                     "approval")
                callback=scalar(response.headers["location"],8192)
        need(callback.split("?",1)[0]==CALLBACK.format(issuer_hash=issuer_hash(self.origin))
             and "#" not in callback, "callback")
        return callback

    async def discard(self):
        """Revoke directly from RAM before dropping the authorization context, even on errors."""
        if self.issued is None:
            return
        ctx,t=self.issued
        self.discarding=True
        self.last_revocation=False
        try:
            check_endpoints(t.authorization_server,self.origin)
            need(t.client and t.client.issuer==self.origin and t.client.token_endpoint_auth_method=="none",
                 "client")
            # SDK prefers a refresh token. Revoke each distinct credential once,
            # remembering which ACKs have already arrived if only one succeeds.
            if self.pending_tokens is None:
                self.pending_tokens=[t]
                if t.refresh_token and t.refresh_token!=t.access_token:
                    self.pending_tokens.append(t.model_copy(update={"refresh_token":None}))
            for token in list(self.pending_tokens):
                try:
                    async with asyncio.timeout(16):
                        if await PinnedSteps(self).revoke(ctx,token):
                            self.pending_tokens.remove(token)
                except Exception:
                    continue
            self.last_revocation=not self.pending_tokens
            if self.last_revocation:
                self.issued=None
                self.pending_tokens=None
        except Exception:
            self.last_revocation=False
        finally:
            self.discarding=False
            self.may_be_authorized=not self.last_revocation

    async def _finish(self,cb,session_id):
        # A cancellation after POST /token must not throw away a just-issued credential.
        # Finish the in-flight exchange once, then discard it if cancellation won.
        exchange=asyncio.create_task(self.auth.finish_authorization(cb,session_id=session_id))
        try:
            result=await asyncio.shield(exchange)
            need(not result.repeated and result.server_url==self.endpoint,"callback")
            self.active()
            need(time.monotonic()<self.deadline,"expired")
        except BaseException:
            self.stop()
            await settle(exchange)
            if self.issued is not None:
                await settle(asyncio.create_task(self.discard()))
            try:
                await self.auth.delete_tokens(revoke=False)
            except Exception:
                pass
            raise

    async def link(self, show, *, accepted=False, duration=CONNECTION_TTL, renewable=False):
        """Vendor phone pairing uses its documented CLI ticket. No port or callback service.
        show(url) is a private, local, transient window. Never send the URL to chat.
        """
        self.active()
        need(accepted is True and type(renewable) is bool and not self.linking
             and not self.lock.locked() and not self._rotation_started, "consent")
        async with self.lock:
            need(await self.auth.get_tokens() is None,"already_linked")
            self.linking=True
            self.deadline=time.monotonic()+min(duration,CONNECTION_TTL)
            try:
                async with asyncio.timeout(min(duration,CONNECTION_TTL)):
                    if self.scopes!=SCOPES:
                        self._configure(False)
                    if renewable:
                        # If this region does not offer renewal, use a single normal
                        # pairing. Never replay a registration or token exchange.
                        meta=(await self.auth.discover()).authorization_server
                        if "offline_access" in meta.scopes_supported:
                            self._configure(True)
                    session_id=secrets.token_urlsafe(32)
                    auth=await self.auth.start_authorization(session_id=session_id)
                    redirect=url_parts(auth.url,self.origin)
                    need(redirect.path=="/oauth2/authorize","origin")
                    params=parse_qs(redirect.query,strict_parsing=True)
                    need(only(params,"code_challenge_method")=="S256" and
                         len(params.get("scope",[]))==1 and set(params["scope"][0].split())==set(self.scopes) and
                         only(params,"resource")==self.endpoint and only(params,"state")==auth.state,
                         "authorization")
                    info=await self._cli(SESSION,payload={"clientId":only(params,"client_id")})
                    sid=scalar(info.get("sessionId"),160)
                    poll=scalar(info.get("pollToken"))
                    need(re.fullmatch("[A-Za-z0-9_-]+",sid), "session")
                    link=scalar(info.get("loginUrl"))
                    u=url_parts(link,self.origin)
                    need(u.path.startswith("/") and not u.path.startswith("//") and
                         "\\" not in link and not u.username,"origin")
                    raw_exp=scalar(info.get("expiresAt"),72)
                    expires=None
                    if raw_exp.isdigit() and len(raw_exp) in (10,13):
                        expires=int(raw_exp)/(1000 if len(raw_exp)==13 else 1)
                    else:
                        try:
                            ends=dt.datetime.fromisoformat(raw_exp)
                            if ends.tzinfo is not None:expires=ends.timestamp()
                        except (ValueError,OverflowError,OSError):
                            pass
                    # The vendor CLI only promises a nonempty string. Never infer a timezone.
                    # Unrecognised expiry strings cannot extend our independent five-minute limit.
                    if expires is not None:self.deadline=min(self.deadline,time.monotonic()+expires-time.time())
                    need(time.monotonic()<self.deadline,"expired")
                    interval=info.get("intervalSeconds",3)
                    if type(interval) is str and re.fullmatch("[0-9]{1,2}",interval):
                        interval=int(interval)
                    need(type(interval) is int and 1<=interval<=30,"session")
                    await show(link)
                    while True:
                        self.active()
                        await asyncio.sleep(interval)
                        check=await self._cli(SESSION+"/"+sid+"/claim",headers={"X-Poll-Token":poll})
                        status=scalar(check.get("status"),18).lower()
                        if status=="pending":
                            continue
                        need(status=="authorized","approval")
                        cb=await self._ticket(auth.url,check.get("loginTicket"))
                        await self._finish(cb,session_id)
                        return
            finally:
                self.linking=False
                self.deadline=0

    async def _check_grant(self, response):
        # Only the authenticated resource client uses this hook. An OAuth
        # discovery challenge on a different client is not a revoked grant.
        if response.status_code == 401:
            self.unauthorized = True
            self.stop()
            raise Stop("sign_in")

    async def mcp_guard(self,request):
        self.active()
        need(str(request.url)==self.endpoint and
             request.headers.get("authorization","").startswith("Bearer ") and
             "cookie" not in request.headers, "origin")
        need(request.method in ("GET","POST"),"method")
        if request.method=="GET":
            need(bool(request.headers.get("mcp-session-id")),"session")
            return
        raw=await request.aread()
        need(len(raw)<24576,"size")
        data=strict_json(raw)
        method=data.get("method")
        need(method in ("server/discover","initialize","notifications/initialized","tools/list","tools/call"), "method")
        if method in ("server/discover","initialize"):
            self.issued_protocol=method
        if method=="tools/call":
            need(self.allow is not None and self.allow[4]() is True, "consent")
            obj=data.get("params",{})
            need(type(obj) is dict and set(obj)<={"name","arguments","_meta"} and
                 obj.get("name")==self.allow[0] and obj.get("arguments")==self.allow[1] and
                 self.allow[0] in METRICS.values() and self.allow[2]==today()
                 and self.allow[3]>time.monotonic(), "allowlist")
            self.allow=None  # Consume the permit before the one outbound request.

    @asynccontextmanager
    async def _session(self):
        self.active()
        need(self.lock.locked(),"reauth")
        tok=await self.auth.get_tokens()
        need(tok is not None,"sign_in")
        check_tokens(tok,self.origin)
        need(not tok.expired,"expired")
        async with endpoint_client(self.transport,self.mcp_guard,auth=self.auth,observe=self._check_grant) as client:
            streams=streamable_http_client(self.endpoint,http_client=client,terminate_on_close=False,
                                           max_sse_event_size=BODY_LIMIT)
            async with mcp.Client(streams,mode="auto",cache=None,read_timeout_seconds=HTTP_LIMIT,
                validate_tool_results=False,client_info=types.Implementation(name="HermesOwnerHealth",
                                                                            version="1.0.0")) as sess:
                need(bool(sess.server_capabilities.tools),"catalog")
                yield sess

    async def _catalog(self, sess):
        # A single remote tool can support several read-only metrics (notably EvoLab).
        names=set()
        allowed=set()
        cursors=set()
        cursor=None
        for _ in range(8):
            page=await sess.list_tools(cursor=cursor)
            need(len(page.tools)<=256,"catalog")
            for tool in page.tools:
                if tool.name not in METRICS.values():
                    continue
                need(tool.name not in names, "catalog")
                names.add(tool.name)
                flags=tool.annotations.model_dump(by_alias=True,exclude_none=True) if tool.annotations else None
                for metric,name in METRICS.items():
                    if name==tool.name and supports(metric,tool.input_schema,flags):
                        allowed.add(metric)
            cursor=page.next_cursor
            if not cursor:
                break
            need(scalar(cursor,800) not in cursors,"catalog")
            cursors.add(cursor)
        else:
            raise Stop("catalog")
        self.active()
        need(bool(allowed),"catalog")
        self.exposed=frozenset(allowed)
        return self.exposed

    async def catalog(self):
        # The initial connection stops after discovery and listing. No health call here.
        try:
            async with self.lock:
                self.exposed=frozenset()
                async with asyncio.timeout(35):
                    async with self._session() as sess:
                        return await self._catalog(sess)
        except BaseException:
            if self.issued is not None:
                await self.disconnect()
            raise

    async def read(self,chosen,day,*,zone_confirmed=False,approved=False,live=lambda: True,
                   reasons=None,masked=False):
        need(approved is True and zone_confirmed is True and self.exposed,"consent")
        need(type(chosen) is list and 1<=len(chosen)<=3 and
             all(type(key) is str and key in self.exposed and key in METRICS for key in chosen)
             and len(set(chosen))==len(chosen),"catalog")
        need((reasons is None or type(reasons) is dict and not reasons) and type(masked) is bool
             and (not masked or len(chosen)==1),"consent")
        stamp=today()
        actual=calendar_day(day,stamp)
        plan=[(key,*build(key,actual,stamp)) for key in chosen]
        limit=time.monotonic()+60
        async with self.lock:
            self.active()
            results={}
            try:
                async with asyncio.timeout(60):
                    need(live() is True,"stopped")
                    async with self._session() as sess:
                        current=await self._catalog(sess)
                        need(all(k in current for k in chosen),"catalog")
                        for key,name,args in plan:
                            self.active()
                            need(today()==stamp and time.monotonic()<limit,"expired")
                            need(METRICS[key]==name,"allowlist")
                            need(live() is True,"stopped")
                            self.allow=(name,args.copy(),stamp,limit,live)
                            try:
                                answer=await sess.call_tool(name,args)
                            finally:
                                self.allow=None
                            self.active()
                            results[key], reason = classify(answer, key, actual, masked=masked)
                            if reason and reasons is not None:
                                reasons[key] = reason
            finally:
                self.allow=None
            need(today()==stamp and time.monotonic()<limit,"expired")
            return results

    def ready(self):
        return bool(not self.stopped and self.issued and self.exposed and not self.issued[1].expired)

    def export(self):
        """Only for the external credential store. No raw response or profile fields."""
        self.active()
        need(self.issued and self.exposed and not self.linking,"consent")
        token=self.issued[1]
        check_tokens(token,self.origin,renewable=token.refresh_token is not None)
        return token.model_copy(update={"extra":{}}).model_dump_json()

    def stage_revoke(self,record):
        need(not self.issued and not self.linking and type(record) is str,"invalid")
        self._stage(_stored_token(self.origin,record))

    def _stage(self,t):
        ctx=StepContext(user_id=IDENTITY,server_url=self.endpoint,settings=self._settings,
                        client_name=NAME,http_client_factory=lambda:endpoint_client(self.transport,self.auth_guard))
        self.issued=(ctx,t)
        self.may_be_authorized=True

    async def rotate_once(self,record,save):
        """The caller holds the durable rotation lock and prepares the journal."""
        from .rotate import exchange
        self.active()
        need(not self.issued and not self.linking and not self.lock.locked() and
             not self._rotation_started and callable(save), "invalid_rotation")
        token=_stored_token(self.origin,record)
        need(token.refresh_token and time.time() < int(token.issued_at) + REFRESH_TTL, "expired")
        async with self.lock:
            self._rotation_started=True
            return await exchange(self,token,save)

    async def restore(self,record):
        """Called on an owner request only. Revalidate issuer before first account read."""
        self.active()
        self.stage_revoke(record)
        token=self.issued[1]
        need(not token.expired,"expired")
        async with asyncio.timeout(35):
            need(await self.auth.set_tokens(_access_only(token),overwrite=False),"sign_in")
            async with self.lock:
                async with self._session() as sess:
                    return await self._catalog(sess)

    def stop(self):
        self.stopped=True
        self.exposed=frozenset()
        self.allow=None

    async def disconnect(self,*,retry=False):
        self.stop()
        async with self.lock:
            if self.issued is not None and (self.last_revocation is None or retry is True):
                await settle(asyncio.create_task(self.discard()))
            if self.issued is None:
                self.forget()
            return self.last_revocation is True

    def forget(self):
        """Final local shutdown after ACK, or after the owner sees the warning and closes."""
        self.stop()
        self.issued=None
        self.pending_tokens=None
        self.auth=None
        self.sdk=None
        self.vault=None


def classify(answer, metric, day, *, masked=False):
    # An empty or unreadable provider response is never evidence of zero activity.
    if not isinstance(answer, types.CallToolResult) or answer.is_error:
        return None, "error"
    if len(answer.content) != 1:
        return None, "format"
    block = answer.content[0]
    if not isinstance(block, types.TextContent) or type(block.text) is not str or len(block.text) > MAX_OUTPUT:
        return None, "format"
    if masked:
        from .shape import mask
        value = mask(metric, day, block.text)
    else:
        value = project(metric, day, block.text)
    if value:
        return value, None
    from .projection import no_data
    return None, "no_data" if no_data(metric, day, block.text) else "format"


def decode_answer(answer, metric, day):
    return classify(answer, metric, day)[0]
