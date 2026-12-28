"""One refresh exchange under the broker's already-persisted intent.

The SDK never receives a refresh credential. In particular, no SDK failure
cache, alternate client authentication, or automatic replay participates here.
"""
import asyncio
import inspect
import socket
import time

from .coros import HTTP_LIMIT, Stop, body_data, check_tokens, endpoint_client, http, need, settle


def _candidate(previous, data, issued_at):
    # Copy the pinned client, issuer and resource only from the validated record.
    # Do not retain id_token or arbitrary fields from the provider. Project before
    # checking semantics so that a replacement credential can be saved at once.
    access = data.get("access_token")
    refresh = data.get("refresh_token", previous.refresh_token)
    lifetime = data.get("expires_in")
    if type(lifetime) is str and lifetime.isascii() and lifetime.isdigit() and len(lifetime) <= 10:
        lifetime = int(lifetime)
    expires = issued_at + lifetime if type(lifetime) is int and abs(lifetime) < 2**32 else None
    kind = data.get("token_type")
    scopes = data.get("scope", " ".join(previous.scopes))
    return previous.model_copy(update={
        "access_token": access if type(access) is str and access else previous.access_token,
        "refresh_token": refresh if type(refresh) is str and refresh else previous.refresh_token,
        "token_type": kind if type(kind) is str else "",
        "issued_at": issued_at, "expires_at": expires,
        "scopes": tuple(scopes.split()) if type(scopes) is str else (),
        "extra": {},
    })


def _acceptable(candidate, previous, data):
    # Never raise before the broker can journal a replacement. A crash just after
    # save must not make a normalized, otherwise well-formed grant recoverable
    # when the original response claimed a different issuer or resource.
    try:
        origin = previous.authorization_server.issuer
        check_tokens(candidate, origin, renewable=True)
        expected = {
            "resource": previous.resource, "issuer": origin, "iss": origin,
            "token_endpoint": origin + "/oauth2/token", "revocation_endpoint": origin + "/oauth2/revoke",
            "client_id": previous.client.client_id,
        }
        return (data.get("access_token") == candidate.access_token and
                data.get("refresh_token", previous.refresh_token) == candidate.refresh_token and
                set(candidate.scopes) <= set(previous.scopes) and
                not candidate.expired and "error" not in data and
                all(data.get(k, v) == v for k, v in expected.items()) and
                not {"client", "client_secret", "authorization_server"}.intersection(data))
    except Exception:
        return False


def _persist(candidate, previous, data, save):
    # No await, cleanup callback or subsequent network operation before the write.
    valid = _acceptable(candidate, previous, data)
    staged = candidate if valid else candidate.model_copy(update={
        "extra": {"blocked": True}, "scopes": previous.scopes, "token_type": previous.token_type})
    result = save(staged.model_dump_json())
    if inspect.iscoroutine(result):
        result.close()
    need(result is not False and not inspect.isawaitable(result), "storage")
    need(valid and _acceptable(candidate, previous, data), "invalid_rotation")


async def exchange(owner, previous, save):
    url = owner.origin + "/oauth2/token"
    form = {"grant_type": "refresh_token", "refresh_token": previous.refresh_token,
            "resource": owner.endpoint, "client_id": previous.client.client_id}
    attempted = False
    received = False
    candidate = None
    committed = False

    async def once(request):
        nonlocal attempted
        owner.active()
        need(not attempted and request.method == "POST" and str(request.url) == url and
             "authorization" not in request.headers and "cookie" not in request.headers, "origin")
        attempted = True

    async def observe(response):
        nonlocal received
        received = True

    try:
        async with asyncio.timeout(HTTP_LIMIT):
            async with endpoint_client(owner.transport, once, observe=observe) as client:
                issued_at = time.time()
                # Leave time for TCP and TLS to fail as ConnectTimeout before
                # the overall deadline. A timeout after sending stays ambiguous.
                timeout = http.Timeout(HTTP_LIMIT, connect=4.0)
                async with client.stream("POST", url, data=form, timeout=timeout) as response:
                    if response.status_code != 200:
                        return "uncertain"
                    data = await body_data(response)
                    if not (data.get("access_token") or data.get("refresh_token")):
                        return "uncertain"
                    candidate = _candidate(previous, data, issued_at)
                    _persist(candidate, previous, data, save)
                    committed = True
    except (http.ConnectError, http.ConnectTimeout, socket.gaierror, ConnectionRefusedError):
        # No response and the connection itself failed. A partial write, timeout
        # reading headers, or an HTTP denial cannot establish that nothing ran.
        if not received:
            return "not_sent"
    except asyncio.CancelledError:
        if candidate is None:
            raise
    except Exception:
        pass
    if committed:
        return "ok"
    if candidate is None:
        return "uncertain"
    # A successful issuer exchange may already have invalidated the old pair.
    # Use the new credentials, never a URL or client supplied in the response.
    owner.stop()
    owner._stage(candidate)
    await settle(asyncio.create_task(owner.discard()))
    raise Stop("invalid_rotation")
