"""Owner push consumer. Standalone process, no Hermes gateway or chat hooks."""
from __future__ import annotations

import asyncio
import hashlib
import logging
import signal
import threading
import time

from plugin import runtime
from plugin.receipts import settle
from .relay import Relay

_LOG = logging.getLogger(__name__)
_POLL = 12
_POST_LIMIT = 25
_RESULTS = ("relay_accepted", "no_device", "relay_refused", "suppressed", "unknown", "unavailable", "not_attempted")


def _now():
    return int(time.time())


def _request_id(claim):
    # Separate namespace from Zalo. No text or recipient in the notification.
    return hashlib.sha256(("owner/push/v1\0" + claim.binding + "\0" + claim.anchor).encode()).hexdigest()


def _current(home):
    return runtime.current(home, channel="push")


def _same_grant(home, store):
    fresh, enabled = _current(home)
    if (enabled is True and fresh.guard_channel == store.guard_channel == "push"
            and fresh.base == store.base and fresh.bindings == store.bindings
            and fresh.enabled_since == store.enabled_since and fresh.grant_id == store.grant_id
            and fresh.grant_id and fresh.guard_before_send is not None):
        return fresh
    return None


def _refresh(home, relay):
    store, enabled = _current(home)
    if enabled:
        try:
            enabled = bool(store.bindings["push"]) and store.bindings["push"] == relay.binding()
        except ValueError:
            enabled = False
    store.pulse("push", _now(), enabled=enabled, enabled_since=store.enabled_since)
    return store if enabled else None


def _prepare(home, relay, store, claim):
    if claim.channel != "push" or claim.binding != store.bindings["push"]:
        return "stale_binding"
    if _now() >= claim.expires_at or not _same_grant(home, store):
        return "disabled"
    try:
        return "" if relay.binding() == claim.binding else "stale_binding"
    except (OSError, ValueError):
        return "not_ready"


async def dispatch(home, relay, store):
    """One lease, one attempt for an entire install, even with several phones."""
    claim = await asyncio.to_thread(store.claim, "push", _now())
    if claim is None:
        return None
    reason = await asyncio.to_thread(_prepare, home, relay, store, claim)
    if reason:
        await asyncio.to_thread(store.release, claim, _now(), reason)
        return None

    request = _request_id(claim)
    begin = asyncio.create_task(asyncio.to_thread(store.begin_send, claim, _now(), claim.binding, request))
    try:
        if not await asyncio.shield(begin):
            return None
    except asyncio.CancelledError:
        if await begin:
            await settle(store, claim, "not_attempted", "", _now)
        raise

    stop = threading.Event()

    def allowed():
        # Invoked synchronously under the connector pairing lock just before
        # opening the network. A cancelled to_thread call can outlive its await.
        fresh = None if stop.is_set() else _same_grant(home, store)
        return bool(fresh and fresh.authorized(claim, _now(), request) and not stop.is_set())

    result = "unknown"
    try:
        async with asyncio.timeout(_POST_LIMIT):
            answer = await asyncio.to_thread(relay.send, request, claim.binding, allowed)
            if answer in _RESULTS:
                result = answer
    except Exception:
        # A timeout or cancellation never releases the durable send fence.
        _LOG.warning("Chưa rõ kết quả yêu cầu thông báo.")
    finally:
        stop.set()
        saved = await settle(store, claim, result, "", _now)
    return result if saved else "unknown"


async def _batch(home, relay, store):
    for _ in range(3):
        if await dispatch(home, relay, store) != "relay_accepted":
            break


async def serve(stop):
    home = runtime.checked_home()
    relay = Relay(home)
    pending = None
    failed = False
    try:
        while not stop.is_set():
            try:
                if pending is not None and pending.done():
                    prior, pending = pending, None
                    if not prior.cancelled():
                        prior.result()
                store = await asyncio.to_thread(_refresh, home, relay)
                if store is not None and pending is None and not stop.is_set():
                    pending = asyncio.create_task(_batch(home, relay, store))
                failed = False
            except Exception:
                if not failed:
                    _LOG.error("Chưa kiểm tra được kênh nhắc qua ứng dụng.")
                failed = True
            try:
                await asyncio.wait_for(stop.wait(), timeout=_POLL)
            except TimeoutError:
                pass
    finally:
        if pending:
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)


async def main():
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    await serve(stop)


if __name__ == "__main__":
    asyncio.run(main())
