"""Deliver frozen owner reminders through the live Hermes 0.22.2 Zalo adapter."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import sys
import time
from pathlib import Path

_LOG = logging.getLogger(__name__)
_PLUGIN = "ihome-owner-reminders"
_WATCHER = "_ihome_owner_zalo_reminders"
_POLL_SECONDS = 12
_MAX_PER_POLL = 3
_PREFLIGHT_SECONDS = 5
_FINISH_TIMEOUT = 60
_UUID = re.compile("[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
_UID = re.compile("[1-9][0-9]{0,39}")
_RECEIPT = re.compile("[1-9][0-9]{0,24}")
_IDENTITY = ("accountId", "ownUid", "pairedUid", "mainUid", "profile", "generation")


def binding_digest(channel: dict) -> str:
    """Canonical publicChannel identity, matching worker/lib/hermes-native-config.js."""
    if not isinstance(channel, dict) or not all(isinstance(channel.get(k), str) for k in _IDENTITY):
        raise ValueError("invalid_owner_channel")
    account, own, peer, main, profile, generation = values = [channel[k] for k in _IDENTITY]
    if (profile != "owner" or peer != main or peer == own or not _UID.fullmatch(peer)
            or not _UID.fullmatch(own) or not _UUID.fullmatch(account) or not _UUID.fullmatch(generation)):
        raise ValueError("invalid_owner_channel")
    return hashlib.sha256(json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _now():
    return int(time.time())


def _current(home):
    from .runtime import current
    return current(home)


def _watch_state(runner, home):
    """A transient loss of context is not an instruction to retire the watcher."""
    from gateway.run import _gateway_runner_ref
    from gateway.session_context import get_session_env
    from hermes_cli.plugins import get_plugin_manager
    from hermes_constants import get_hermes_home, profile_name_for_home

    live = _gateway_runner_ref()
    owner = getattr(runner, "_primary_profile_name", None)
    running, draining = getattr(runner, "_running", None), getattr(runner, "_draining", None)
    if (runner is None or running is False or draining is True
            or (live is not None and live is not runner) or (owner and owner != "owner")):
        return "retired"
    # External maintenance is reversible. Pause polling and also veto the
    # last pre-send check without retiring this gateway's watcher.
    if (live is not runner or running is not True or draining is not False or owner != "owner"
            or getattr(runner, "_external_drain_active", False) is not False
            or get_hermes_home() != home or profile_name_for_home(home) != "owner"
            or get_session_env("HERMES_CRON_SESSION", "")):
        return "paused"
    # A disabled/replaced package must not continue sending on its old watcher.
    loaded = get_plugin_manager()._plugins.get(_PLUGIN)
    if loaded is None or loaded.enabled is False:
        return "retired"
    if loaded.enabled is not True or loaded.module is None:
        return "paused"
    if (loaded.module is not sys.modules.get(__package__)
            or getattr(getattr(loaded.module, "zalo", None), "start", None) is not start):
        return "retired"
    return "active"


def _active(runner, home):
    return _watch_state(runner, home) == "active"


def _target(runner, claim):
    """Get the current adapter for the specified owner. Never use a default bot."""
    from gateway.config import Platform

    try:
        platform = Platform("zalo_personal")
    except ValueError:
        return None, "offline"
    adapter = runner._authorization_adapter(platform, "owner")
    if adapter is None or adapter.is_connected is not True or adapter._client is None:
        return None, "offline"
    try:
        if (adapter.platform != platform or adapter._profile != "owner"
                or adapter._channel["generation"] != adapter._generation
                or adapter._channel["pairedUid"] != adapter._paired_uid
                or binding_digest(adapter._channel) != claim.binding):
            return None, "stale_binding"
    except (AttributeError, KeyError, TypeError, ValueError):
        return None, "stale_binding"
    return adapter, ""


async def _permit(runner, home, store, binding):
    fresh, enabled = await asyncio.to_thread(_current, home)
    if (enabled is not True or not _active(runner, home)
            or getattr(fresh, "enabled_since", 0) != getattr(store, "enabled_since", 0)
            or getattr(fresh, "grant_id", "") != getattr(store, "grant_id", "")):
        return "disabled"
    if fresh.base != store.base or fresh.bindings["zalo"] != binding or fresh.bindings != store.bindings:
        return "stale_binding"
    return ""


async def _recheck(runner, home, store, claim, adapter, client):
    # Re-read the operator switch, then check all mutable gateway state *after*
    # the await. The caller must not yield again before acting on this result.
    reason = await _permit(runner, home, store, claim.binding)
    if reason:
        return reason
    live, reason = _target(runner, claim)
    if reason:
        return reason
    if live is not adapter or live._client is not client:
        return "offline"
    return "not_ready" if _now() >= claim.expires_at else ""


async def _preflight(adapter, binding):
    # This read cannot prove absence of a quarantined previous send.
    try:
        channel = await asyncio.wait_for(adapter._request("/v1/channel", {}), _PREFLIGHT_SECONDS)
    except Exception:
        return "offline"
    try:
        if binding_digest(channel) != binding:
            return "stale_binding"
    except ValueError:
        return "stale_binding"
    return "" if channel.get("connected") is True else "offline"


def _outcome(adapter, result):
    """Only the exact negative replies known to precede journal admission may retry."""
    receipt = getattr(result, "message_id", None)
    error = getattr(result, "error", None)
    if result.success is True and isinstance(receipt, str) and _RECEIPT.fullmatch(receipt) and not error:
        return "accepted", receipt
    if result.success is False and receipt is None:
        if error == "Zalo delivery unavailable":
            return "unavailable", ""
        if error == "Zalo delivery busy":
            return "busy", ""
        if error == "Personal destination or text rejected" and adapter._client is None:
            return "unavailable", ""
    return "unknown", ""


async def _finish(store, claim, outcome, receipt):
    from .receipts import settle
    return await settle(store, claim, outcome, receipt, _now, _FINISH_TIMEOUT, logger=_LOG)


async def _dispatch(runner, home, store):
    claim = await asyncio.to_thread(store.claim, "zalo", _now())
    if claim is None:
        return
    if not _active(runner, home):
        reason = "disabled"
    elif claim.channel != "zalo" or claim.binding != store.bindings["zalo"]:
        reason = "stale_binding"
    elif (not isinstance(claim.anchor, str) or not claim.anchor.strip()
          or not isinstance(claim.body, str) or not claim.body.strip() or "\0" in claim.body
          or len(claim.body.encode()) > 32768 or _now() >= claim.expires_at):
        reason = "not_ready"
    else:
        adapter, reason = _target(runner, claim)
        if not reason:
            client = adapter._client
            reason = await _preflight(adapter, claim.binding)
            if not reason:
                reason = await _recheck(runner, home, store, claim, adapter, client)
    if reason:
        if reason == "offline":
            # A preflight failure can route to the standby, so recheck the
            # original grant even if the network probe never succeeded.
            reason = await _permit(runner, home, store, claim.binding) or reason
        await asyncio.to_thread(store.release, claim, _now(), reason)
        return

    # Byte-identical to ZaloNativeAdapter.send: default JSON separators, BEFORE
    # Markdown conversion. Losing the anchor there would generate a new UUID.
    raw = json.dumps([adapter._generation, str(claim.anchor), claim.body], ensure_ascii=False)
    request_id = hashlib.sha256(raw.encode()).hexdigest()
    begin = asyncio.create_task(asyncio.to_thread(store.begin_send, claim, _now(), claim.binding, request_id))
    try:
        if not await asyncio.shield(begin):
            return
    except asyncio.CancelledError:
        # A cancelled to_thread await does not stop SQLite's worker. Resolve
        # whether it committed before abandoning this definitely unsent item.
        if await begin:
            await _finish(store, claim, "not_attempted", "")
        raise

    # The durable sending fence is now in force. Never release the claim, even
    # on cancellation. A crash before finish leaves a sending row for recovery.
    called = False
    outcome, receipt = "unknown", ""
    try:
        if not await _recheck(runner, home, store, claim, adapter, client):
            send, recipient = adapter.send, adapter._paired_uid
            called = True
            result = await send(recipient, claim.body, reply_to=claim.anchor)
            outcome, receipt = _outcome(adapter, result)
            if outcome in ("unavailable", "busy"):
                # Revoking the original grant must not start the standby.
                original, outcome = outcome, "not_attempted"
                if not await _permit(runner, home, store, claim.binding):
                    outcome = original
    except Exception:
        # No transport exception text or raw identifiers in the gateway log.
        if called:
            _LOG.warning("Chưa xác định được kết quả giao nhắc việc Zalo.")
        else:
            _LOG.warning("Không kiểm tra được quyền giao nhắc việc Zalo.")
    finally:
        if not called:
            outcome = "not_attempted"
        recorded = await _finish(store, claim, outcome, receipt)
    return outcome == "accepted" and recorded is True


async def _batch(runner, home, store):
    # Only a recorded receipt allows another item in this poll. Each item
    # requires a new claim, live adapter lookup and worker preflight.
    for index in range(_MAX_PER_POLL):
        if index and await _permit(runner, home, store, store.bindings["zalo"]):
            break
        if not await _dispatch(runner, home, store):
            break


async def _watch(runner, home):
    # Keep a heartbeat even if a send is waiting for the worker or sending is off.
    pending = None
    failed = False
    try:
        while True:
            try:
                state = _watch_state(runner, home)
                if state == "retired":
                    return
                if pending is not None and pending.done():
                    completed, pending = pending, None
                    if not completed.cancelled():
                        completed.result()
                if state == "active":
                    store, enabled = await asyncio.to_thread(_current, home)
                    # A missing context is not a disabled permit. A disabled
                    # pulse expires jobs, so wait for positive owner proof.
                    if type(enabled) is bool and _active(runner, home):
                        await asyncio.to_thread(store.pulse, "zalo", _now(), enabled=enabled,
                                                enabled_since=getattr(store, "enabled_since", 0))
                        if enabled and pending is None and _active(runner, home):
                            pending = asyncio.create_task(_batch(runner, home, store))
                failed = False
            except Exception:
                if not failed:
                    _LOG.error("Không kiểm tra được hàng chờ nhắc việc Zalo.")
                failed = True
            await asyncio.sleep(_POLL_SECONDS)
    finally:
        if pending is not None:
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)


def start(runner, home: Path):
    """Called on the gateway event loop by the owner's gateway:startup hook."""
    if not _active(runner, home):
        return None
    existing = getattr(runner, _WATCHER, None)
    if existing is not None and not existing.done():
        return existing
    return runner._spawn_supervised(
        lambda: _watch(runner, home), "ihome_owner_zalo_reminders",
        on_spawn=lambda task: setattr(runner, _WATCHER, task))
