"""One private account. The admin pipe never serves reports.

The client UID is a trust boundary, not an identity provider. An accepted UID
can emulate a request. Require the operator's opt-in even if the socket exists.
"""
import asyncio
from copy import deepcopy
import re
import time

from .budget import CHANNELS
from .common import Stop, need, today, calendar_day
from .coros import Owner, resolve, settle
from .intent import parse_question, parse_followup, select_fields, is_date_followup
from .catalog import METRICS
from .journal import Journal
from . import renewal


REGION = {s: "https://mcp" + s + ".coros.com" for s in ("us", "eu", "cn")}
_HASH = re.compile(r"[a-f0-9]{64}")
_FRESH = 180
_CONTINUE = 600
_CACHE = 300
_ZONE = "Asia/Ho_Chi_Minh"
_PUBLIC = {"not_linked", "not_supported", "mi_not_linked", "malformed", "consent", "busy", "stopped",
           "already_linked", "rate_limit", "replay", "stale", "clarify", "storage", "expired", "date",
           "sign_in", "disabled", "revoke_pending", "approval", "unknown"}


def failure(exc):
    # No provider messages, identifiers, question, health data or exception strings.
    code = exc.args[0] if type(exc) is Stop and len(exc.args) == 1 else None
    return {"ok": False, "error": code if code in _PUBLIC else "unavailable"}


def _shape(request, *names):
    need(set(request) == {"op", *names}, "malformed")


def _valid_event(value):
    return type(value) is str and _HASH.fullmatch(value) is not None


class Service:
    def __init__(self, budget, *, store=None, journal=None, clients=False, factory=Owner, resolver=resolve,
                 clock=time.time, monotonic=time.monotonic):
        self.factory, self.resolver = factory, resolver
        self.budget, self.store = budget, store
        self.clients = clients is True
        self.clock, self.mono = clock, monotonic
        self.account = None
        self.saved = self.store is not None and self.store.load() is not None
        self.enabled = self.linking = self.closing = False
        self.journal = journal or Journal(budget.directory)
        n = self.journal.notice
        if self.saved:
            # A persisted token without a matching notice is never restored as usable.
            origin = self.store.load()[0]
            if not n:
                self.journal.start(next(k for k, v in REGION.items() if v == origin))
                n = self.journal.notice
            if REGION[n["region"]] == origin and n["phase"] == "access":
                renewal.recover(self.journal, self.store)
                n = self.journal.notice
            self.pending = self.store.blocked() or n["phase"] != "access" or REGION[n["region"]] != origin
        else:
            self.pending = n is not None
        self.generation = 0
        self.serial = asyncio.Lock()
        self.seen, self.context, self.cache = {}, {}, {}
        self.expiry = None

    def status(self):
        o = self.account
        n = self.journal.notice
        if self.journal.expired or self._needs_scan():
            self._pause()
        return {
            "ok": True, "linked": self._linked(), "pairing": self.linking,
            "stored": self.saved, "allow_store": self.store is not None, "clients": self.clients,
            "enabled": self.enabled, "revoke_pending": self.pending,
            "account": {"region": n["region"], "since": n["started"]} if n else None,
            "expires": self.journal.expiry_date(), "expired": self.journal.expired,
            "can_forget": self.journal.can_forget,
            "sign_in": self.journal.expired or self._needs_scan() or bool(n and n["phase"] == "sign_in"),
            **renewal.summary(self.journal, self.pending),
            "metrics": sorted(o.exposed) if o and self._linked() else [], "today": self.budget.counts(),
        }

    def _pause(self):
        self.enabled = False
        self.generation += 1
        self.context.clear()
        self.cache.clear()
        if self.expiry:
            self.expiry.cancel()
            self.expiry = None

    def _expire(self):
        if self.expiry:
            self.expiry.cancel()
            self.expiry = None
        now = self.mono()
        for store in (self.seen, self.context, self.cache):
            for key in list(store):
                if store[key][0] <= now:
                    del store[key]
        timers = [v[0] for store in (self.seen, self.context, self.cache) for v in store.values()]
        if timers:
            self.expiry = asyncio.get_running_loop().call_later(max(0.01, min(timers) - now), self._expire)

    def _linked(self):
        return (not self.pending and not self.journal.expired and not self._needs_scan()
                and (self.saved or bool(self.account and self.account.ready())))

    async def admin(self, request, emit):
        try:
            need(type(request) is dict and type(request.get("op")) is str, "malformed")
            op = request["op"]
            if op == "link":
                return await self._link(request, emit)
            if op == "forget":
                return self._forget(request)
            if op == "shape":
                return await self._inspect_shape(request)
            if op == "history":
                _shape(request)
                return {"ok": True, "history": self.journal.history()}
            if op == "resume":
                _shape(request, "accept_shared_uid")
                need(self.clients and request["accept_shared_uid"] is True, "consent")
                need(not self.closing and not self.linking and not self.pending, "busy")
                need(self._linked(), "not_linked")
                self.enabled = True
                return self.status()
            _shape(request)
            if op == "status":
                return self.status()
            if op == "region":
                origin = await self.resolver()
                return {"ok": True, "region": next(k for k, v in REGION.items() if v == origin)}
            if op == "pause":
                self._pause()
                return self.status()
            if op in ("disconnect", "retry"):
                need(not self.closing and (op != "retry" or self.pending), "busy")
                self.closing = True
                job = asyncio.create_task(self._disconnect(op == "retry"))
                try:
                    await settle(job)
                    return job.result()
                finally:
                    self.closing = False
            raise Stop("malformed")
        except Exception as exc:
            return failure(exc)

    async def _link(self, request, emit):
        _shape(request, "region", "zone", "keep", "accepted")
        region, keep = request["region"], request["keep"]
        need(type(region) is str and region in REGION and keep in ("session", "access", "renew"), "malformed")
        need(request["accepted"] is True and request["zone"] == _ZONE, "consent")
        need(keep == "session" or self.store is not None, "consent")
        need(not self.serial.locked() and not self.closing and not self.linking, "busy")
        need(not self.pending and not self.saved and self.account is None and not self.journal.notice,
             "already_linked")
        async with self.serial:
            self._pause()
            o = self.factory(REGION[region])
            # A crash after the callback must not be mistaken for a clean revocation.
            self.journal.start(region)
            self.account = o
            self.linking = True

            async def show(url):
                await emit({"event": "qr", "url": url})
                o.active()  # A simultaneous administrative stop forbids even the first claim.

            try:
                if keep == "renew":
                    await o.link(show, accepted=True, renewable=True)
                else:
                    await o.link(show, accepted=True)
                # A crash before the durable grant is published must never
                # turn the shorter access lifetime into permission to forget.
                self.journal.mark("pairing", expires=(o.issued[1].issued_at + renewal.LIFETIME
                                  if o.issued[1].refresh_token else o.issued[1].expires_at))
                await o.catalog()
                o.active()
                if keep == "renew":
                    renewal.initial(self.journal, self.store, o.origin, o.export())
                    self.saved = True
                else:
                    if keep == "access":
                        self.store.save(o.origin, o.export())
                        self.saved = True
                    self.journal.mark(keep)
                self.linking = False
                return self.status() | {"protocol": o.issued_protocol}
            except BaseException:
                o.stop()
                await settle(asyncio.create_task(o.disconnect()))
                self.pending = True
                if keep != "session":
                    # fsync may have failed after the atomic rename.
                    self.saved = self.store.load() is not None
                    if self.saved:
                        self.store.block()
                # Displaying the QR is not itself a grant. may_be_authorized is
                # latched immediately BEFORE issuing POST /oauth2/token.
                never_requested = not o.may_be_authorized and o.issued is None
                if o.last_revocation is True or never_requested:
                    self._clear()
                else:
                    self.journal.mark("blocked")
                if self.pending and not asyncio.current_task().cancelling():
                    raise Stop("revoke_pending") from None
                raise
            finally:
                self.linking = False

    def _record(self):
        need(self.store is not None and self.saved, "not_linked")
        data = self.store.load()
        need(data is not None, "storage")
        return renewal.account(data)

    def _clear(self):
        self._pause()
        self.pending = True
        if self.saved:
            try:
                self.store.clear()
            except Exception:
                raise Stop("storage") from None
            self.saved = False
        self.journal.clear()
        if self.account:
            self.account.forget()
        self.account = None
        self.pending = False

    def _forget(self, request):
        _shape(request, "accepted", "statement")
        need(not self.closing and not self.linking and not self.serial.locked(), "busy")
        need(request["accepted"] is True and self.journal.can_forget, "consent")
        expired = self.journal.expired
        need(request["statement"] == ("đã hết hạn" if expired else "đã tự rút trong ứng dụng COROS"),
             "consent")
        need(expired or self.pending, "consent")
        self._pause()
        if self.saved:
            self.store.block()
        self._clear()
        return self.status() | {"local_only": True}

    async def _disconnect(self, retry):
        self._pause()
        if self.account:
            self.account.stop()
        async with self.serial:
            if not self.account and not self.saved and not self.journal.notice:
                return self.status()
            self.pending = True
            if not self.journal.can_forget:
                self.journal.mark("blocked")
            if self.saved:
                self.store.block()
            if not self.account and self.saved:
                try:
                    origin, record = self._record()
                    staged = self.factory(origin)
                    staged.stage_revoke(record)
                    self.account = staged
                except Exception:
                    # A malformed replacement must not strand the operator
                    # without the vendor-side revocation and removal path.
                    if retry:
                        self.journal.mark("retry_failed")
                    return failure(Stop("revoke_pending"))
            if (self.account and await self.account.disconnect(retry=retry)
                    and not renewal.ambiguous(self.journal)):
                self._clear()
                return self.status()
            # An in-memory token lost during a crash cannot be recovered or
            # remotely revoked from here. Require explicit vendor-side action.
            if retry:
                self.journal.mark("retry_failed")
            return failure(Stop("revoke_pending"))

    async def close(self):
        self.closing = True
        self._pause()
        self.seen.clear()
        if self.saved:
            if self.account:
                self.account.forget()
            self.account = None
        elif self.account:
            await settle(asyncio.create_task(self._disconnect(False)))

    def _invalid(self):
        self._pause()
        self.pending = True
        if self.account:
            self.account.stop()
        self.journal.mark("sign_in")
        if self.saved:
            self.store.block()

    def _needs_scan(self):
        n = self.journal.notice
        return bool(n and renewal.ambiguous(self.journal)
                    and n["renewal"]["access"] <= self.journal.clock())

    async def _rotate_locked(self):
        # This coroutine is shielded. Complete the volatile exchange and
        # persistence once before relinquishing the serial lock on cancellation.
        try:
            changed = await renewal.rotate(self.journal, self.store, self.factory)
        except Exception:
            n = self.journal.notice
            if n and (n["phase"] != "access" or renewal.ambiguous(self.journal)):
                self.pending = True
                self._pause()
                if self.account:
                    self.account.forget()
                    self.account = None
            raise Stop("storage") from None
        if not changed:
            # No credential was replaced. Only a proven pre-send failure
            # restores the original ready state. A still-valid refresh grant
            # is retryable on a later owner request, even after access expiry.
            current = self.journal.notice["renewal"]
            if (current["state"] == "ready" and not self.journal.expired
                    and current["access"] <= self.journal.clock()):
                raise Stop("unavailable")
        else:
            if self.account:
                self.account.forget()
                self.account = None
            self.cache.clear()

    async def _renew(self):
        n = self.journal.notice
        r = n.get("renewal") if n else None
        if r and r["state"] == "ready" and r["access"] - self.journal.clock() <= renewal.EARLY:
            need(self.saved and not self.pending and not self.closing and self.enabled, "stopped")
            exchange = asyncio.create_task(self._rotate_locked())
            try:
                await asyncio.shield(exchange)
            except asyncio.CancelledError:
                await settle(exchange)
                raise
        if self._needs_scan():
            raise Stop("sign_in")

    def _usable(self):
        need(not self.journal.expired, "expired")
        need(not self._needs_scan(), "sign_in")
        if self.pending:
            raise Stop("sign_in" if self.journal.notice and
                       self.journal.notice["phase"] == "sign_in" else "revoke_pending")
        need(self._linked(), "not_linked")

    def _scope(self, request):
        fields = {"channel", "line", "session", "event", "previous", "at"}
        need(type(request) is dict and set(request) == fields, "malformed")
        channel, session = request["channel"], request["session"]
        event, previous, at = request["event"], request["previous"], request["at"]
        need(channel in CHANNELS and type(at) is int and _valid_event(session) and _valid_event(event)
             and (previous is None or _valid_event(previous)) and type(request["line"]) is str, "malformed")
        need(-5 <= self.clock() - at < _FRESH, "stale")
        self._expire()
        key = (channel, session)
        need(event not in self.seen, "replay")
        need(len(self.seen) < 256, "rate_limit")
        self.seen[event] = (self.mono() + _FRESH + 10,)
        self._expire()
        context = self.context.pop(key, None)
        stamp = today()
        scope = parse_question(request["line"], stamp)
        if not scope and context and context[1] == previous and context[2] <= at:
            scope = parse_followup(request["line"], stamp, context[3])
        need(scope is not None, "clarify")
        calendar_day(scope["day"], stamp)
        if context and is_date_followup(request["line"]):
            fields = context[4]
        else:
            fields = select_fields(request["line"], scope)
        return key, stamp, scope, fields

    async def _restore(self):
        origin, record = self._record()
        o = self.account = self.factory(origin)
        try:
            await o.restore(record)
        except BaseException:
            if o.unauthorized:
                self._invalid()
                raise Stop("sign_in") from None
            o.forget()
            self.account = None
            raise

    async def _inspect_shape(self, request):
        _shape(request, "accepted", "metric", "day")
        need(request["accepted"] is True, "consent")
        need(not self.closing and not self.linking and not self.serial.locked(), "busy")
        need(type(request["metric"]) is str and request["metric"] in METRICS, "not_supported")
        stamp = today()
        calendar_day(request["day"], stamp)
        async with self.serial:
            self._usable()
            scope = {"source": "coros", "metrics": [request["metric"]], "day": request["day"]}
            result = await self._query(("admin", ""), stamp, scope, {})
            if not result["results"]:
                return {"ok": False, "error": result["missing"][request["metric"]]}
            return {"ok": True, "mask": result["results"][request["metric"]]}

    async def _query(self, key, stamp, scope, fields):
        self.budget.claim(key[0])
        self.journal.begin(key[0], scope["metrics"])
        code = "error"
        try:
            result = await self._fetch(key, stamp, scope, fields)
            if not result["results"]:
                codes = set(result["missing"].values())
                code = codes.pop() if len(codes) == 1 else "partial"
            elif result["missing"]:
                code = "partial"
            elif key[0] == "admin":
                code = "shape"
            elif result["cached"]:
                code = "cached"
            elif not all(p["verified"] for p in result["results"].values()):
                code = "unconfirmed"
            else:
                code = "ok"
            return result
        except Exception as exc:
            if self.account and self.account.unauthorized:
                code = "sign_in"
                self._invalid()
                raise Stop("sign_in") from None
            error = failure(exc)["error"]
            if error in ("expired", "sign_in", "stopped", "unavailable"):
                code = error
            raise
        finally:
            self.journal.finish(code)

    async def _fetch(self, key, stamp, scope, fields):
        epoch = self.generation
        inspecting = key[0] == "admin"

        def live():
            return ((inspecting or self.enabled) and not self.closing and not self.pending
                    and epoch == self.generation and today() == stamp)

        if not inspecting:
            await self._renew()
        need(live(), "stopped")
        if self.account is None:
            await self._restore()
        o = self.account
        need(live(), "stopped")
        need(o.ready(), "expired")
        chosen, day = scope["metrics"], scope["day"]
        available = [m for m in chosen if m in o.exposed]
        reasons = {m: "unsupported" for m in chosen if m not in available}
        names = {m: (*key, day, m, fields.get(m)) for m in available}
        self._expire()
        needed = [m for m in available if inspecting or names[m] not in self.cache]
        fresh = {}
        if needed:
            errors = {}
            fresh = await o.read(needed, day, zone_confirmed=True, approved=True, live=live,
                                 reasons=errors, masked=inspecting)
            reasons.update(errors)
        need(live(), "stopped")
        need(o.ready(), "expired")
        now = self.mono()
        self._expire()
        reports = {}
        for m in available:
            if m in needed:
                value = fresh.get(m)
                if value and m in fields:
                    from .projection import focus
                    value = focus(value, fields[m])
                if value:
                    reports[m] = value
                    if not inspecting:
                        self.cache[names[m]] = (now + _CACHE, deepcopy(value))
            elif names[m] in self.cache:
                reports[m] = deepcopy(self.cache[names[m]][1])
            if m not in reports and m not in reasons:
                reasons[m] = "format" if m in needed else "error"
        self._expire()
        return {"ok": True, "source": "COROS", "day": day, "results": reports,
                "missing": reasons, "cached": [m for m in reports if m not in needed]}

    async def ask(self, request):
        try:
            # A permanently rejected grant cannot keep consuming the read budget.
            if self.pending and self.journal.notice and self.journal.notice["phase"] == "sign_in":
                raise Stop("sign_in")
            need(self.clients and self.enabled, "disabled")
            need(not self.closing and not self.linking and not self.serial.locked(), "busy")
            async with self.serial:
                key, stamp, scope, fields = self._scope(request)
                need(scope["source"] == "coros", "mi_not_linked")
                self._usable()
                result = await self._query(key, stamp, scope, fields)
                if renewal.ambiguous(self.journal):
                    result["renew_before"] = renewal.summary(self.journal, self.pending)["renewal"]["access_expires"]
                if result["results"]:
                    self.context[key] = (self.mono() + _CONTINUE, request["event"], request["at"], scope, fields)
                    self._expire()
                return result
        except Exception as exc:
            return failure(exc)
